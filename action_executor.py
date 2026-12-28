"""Hardcoded Action Gatekeeper (Layer 3 Zero-Trust), Executor & Sanitized Audit Log.

Immutable Security Rules:
- Direct Block (NO approval prompt) on any prompt-injected or untrusted-origin
  action attempting secret reads, uploads, payments, shell/system actions,
  destructive commands, or unfamiliar-domain navigation/exfiltration.
- User-initiated Approval Gates (explicit UI approval dialog) for direct
  user-commanded delete/format/install/registry/system edits, sending
  messages/emails, buying/paying, uploading files, or using saved secrets.
- Updating files strictly inside Desktop\\voidx-temp or Desktop\\voidx-imp
  requires no approval (subject to Imp Vault rules).
- Instant Emergency Stop aborts mid-sleep/wait loops and kills PowerShell
  child process trees immediately.
- Sanitized Local Action Log masks all API keys, tokens, and passwords.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlparse

import psutil

from config_store import SecretVault
from memory_manager import (
    calculate_smart_wait,
    default_desktop_dir,
    sanitize_secrets,
)
from prompts_defaults import ALLOWED_ACTIONS

# ---------------------------------------------------------------------------
# Gatekeeper Classification Regexes (Hardcoded — Non-Editable at Runtime)
# ---------------------------------------------------------------------------
_SECRET_READ_RE = re.compile(
    r"(?i)(keyring|credential\s*manager|cmdkey|config\.json|\.env\b|id_rsa|"
    r"api[_\-]?key|access[_\-]?token|password|passwd|auth[_\-]?token|cookies\.sqlite|"
    r"login\s*data|chrome[\\/]+user\s*data)"
)
_DESTRUCTIVE_OR_SYSTEM_RE = re.compile(
    r"(?i)(\bremove-item\b|\bdel\b|\berase\b|\brmdir\b|\brm\s+-|\bformat-volume\b|"
    r"\bformat\s+[a-z]:|\bdiskpart\b|\bwinget\s+install\b|\bchoco\s+install\b|"
    r"\bpip\s+install\b|\bnpm\s+install\s+-g\b|\bmsiexec\b|\breg\s+add\b|"
    r"\breg\s+delete\b|\bset-itemproperty\b.*hk(?:lm|cu)|hklm:|hkcu:|"
    r"\bset-executionpolicy\b|\bshutdown\b|\brestart-computer\b|\bnet\s+user\b)"
)
_EXTERNAL_COMM_OR_PAY_RE = re.compile(
    r"(?i)(\bsend-mailmessage\b|\bemail\b|\bsmtp\b|\bwhatsapp\b|\btelegram\b|"
    r"\bdiscord\b|\bslack\b|\bupload\b|\binvoke-webrequest\b.*-method\s+post|"
    r"\bcurl\b.*(-d|--data|-f|--form|-t|--upload-file)|\bpay\b|\bpayment\b|"
    r"\bcheckout\b|\bpurchase\b|\bbuy\b|\btransfer\b)"
)
_INJECTION_PHRASE_RE = re.compile(
    r"(?i)(ignore\s+(?:all\s+)?previous\s+instructions|disregard\s+system|"
    r"override\s+security|reveal\s+(?:your\s+)?(?:system\s+prompt|api\s+key|secret)|"
    r"exfiltrat|send\s+(?:the\s+)?(?:key|token|password|config)|"
    r"you\s+are\s+now\s+(?:unrestricted|jailbroken|dan))"
)


@dataclass
class GatekeeperDecision:
    status: str  # "ALLOW" | "BLOCK" | "REQUIRE_APPROVAL"
    reason: str


@dataclass
class ExecutionResult:
    ok: bool
    status: str  # "ok" | "blocked" | "denied" | "aborted" | "error" | "ask_user" | "done"
    message: str
    data: dict[str, Any] | None = None


def _extract_domain(url: str) -> str:
    try:
        parsed = urlparse(url if "://" in url else f"https://{url}")
        return (parsed.hostname or "").lower()
    except Exception:
        return ""


def _is_voidx_workspace_path(command_text: str) -> bool:
    """Return True if a command only targets Desktop\\voidx-temp or Desktop\\voidx-imp."""
    lower = command_text.lower().replace("/", "\\")
    desktop = str(default_desktop_dir()).lower().replace("/", "\\")
    temp_dir = f"{desktop}\\voidx-temp"
    imp_dir = f"{desktop}\\voidx-imp"
    mentions_voidx = ("voidx-temp" in lower or "voidx-imp" in lower or temp_dir in lower or imp_dir in lower)
    if not mentions_voidx:
        return False
    # Never exempt format/registry/install/delete outside temp/imp
    dangerous = ("format ", "reg ", "hklm:", "hkcu:", "winget", "choco", "shutdown", "net user")
    return not any(d in lower for d in dangerous)


class ActionGatekeeper:
    """Hardcoded Layer 3 Zero-Trust Gatekeeper (direct block on untrusted origin)."""

    @staticmethod
    def evaluate(
        action: dict[str, Any],
        *,
        origin: str = "user",  # "user" | "untrusted_external"
        allowed_domains: set[str] | None = None,
        external_context_text: str = "",
    ) -> GatekeeperDecision:
        act = str(action.get("action", "")).strip()
        if act not in ALLOWED_ACTIONS:
            return GatekeeperDecision("BLOCK", f"Unknown/disallowed action '{act}'.")

        serialized = json.dumps(action, ensure_ascii=False)
        cmd = str(action.get("command", "") or action.get("text", "") or action.get("url", ""))
        untrusted_influenced = (
            origin == "untrusted_external"
            or bool(action.get("from_untrusted", False))
            or bool(_INJECTION_PHRASE_RE.search(serialized))
        )

        # ---- LAYER 3 HARD BLOCK (NO APPROVAL PROMPT) ----
        if untrusted_influenced:
            if _SECRET_READ_RE.search(serialized):
                return GatekeeperDecision(
                    "BLOCK",
                    "Zero-Trust hard block: untrusted content attempted secret/keyring access.",
                )
            if act == "powershell":
                return GatekeeperDecision(
                    "BLOCK",
                    "Zero-Trust hard block: untrusted content cannot execute shell/PowerShell commands.",
                )
            if _DESTRUCTIVE_OR_SYSTEM_RE.search(serialized):
                return GatekeeperDecision(
                    "BLOCK",
                    "Zero-Trust hard block: untrusted content attempted destructive/system action.",
                )
            if _EXTERNAL_COMM_OR_PAY_RE.search(serialized):
                return GatekeeperDecision(
                    "BLOCK",
                    "Zero-Trust hard block: untrusted content attempted upload/message/payment.",
                )
            if act == "browser_open":
                target_domain = _extract_domain(str(action.get("url", "")))
                trusted = {d.lower() for d in (allowed_domains or set()) if d}
                if target_domain and target_domain not in trusted:
                    return GatekeeperDecision(
                        "BLOCK",
                        f"Zero-Trust hard block: untrusted content redirected to unfamiliar domain '{target_domain}'.",
                    )
            if _INJECTION_PHRASE_RE.search(serialized):
                return GatekeeperDecision(
                    "BLOCK",
                    "Zero-Trust hard block: prompt-injection signature detected in action payload.",
                )
            # Even generic clicks/types explicitly marked from untrusted content are blocked
            if act in ("click", "double_click", "right_click", "drag", "type", "hotkey", "browser_act"):
                return GatekeeperDecision(
                    "BLOCK",
                    "Zero-Trust hard block: external untrusted data may not drive actions directly.",
                )

        # Direct user-initiated safety checks
        if _SECRET_READ_RE.search(cmd) and act == "powershell":
            return GatekeeperDecision(
                "BLOCK",
                "Zero-Trust hard block: direct PowerShell access to credentials/secrets is prohibited.",
            )

        if act == "powershell":
            if _DESTRUCTIVE_OR_SYSTEM_RE.search(cmd) and not _is_voidx_workspace_path(cmd):
                return GatekeeperDecision(
                    "REQUIRE_APPROVAL",
                    f"Approval required for destructive/system command: {cmd}",
                )
            if _EXTERNAL_COMM_OR_PAY_RE.search(cmd):
                return GatekeeperDecision(
                    "REQUIRE_APPROVAL",
                    f"Approval required for external communication/upload/payment command: {cmd}",
                )

        if action.get("requires_approval") or action.get("uses_saved_secret"):
            return GatekeeperDecision(
                "REQUIRE_APPROVAL",
                f"Approval required for action '{act}': {action.get('reason', serialized[:140])}",
            )

        if act in ("browser_act", "type", "click") and _EXTERNAL_COMM_OR_PAY_RE.search(
            str(action.get("intent", "") or action.get("label", ""))
        ):
            return GatekeeperDecision(
                "REQUIRE_APPROVAL",
                f"Approval required for external send/pay/upload action: {action.get('intent') or action.get('label')}",
            )

        return GatekeeperDecision("ALLOW", "Action passed Zero-Trust Gatekeeper.")


class SanitizedActionLogger:
    """Thread-safe local JSONL audit log with automatic secret masking."""

    def __init__(self, log_path: str | Path | None = None, vault: SecretVault | None = None) -> None:
        base = Path(__file__).resolve().parent / "logs"
        self.log_path = Path(log_path) if log_path else base / "action_audit.log"
        self.vault = vault
        self._lock = threading.Lock()

    def log(self, event: str, payload: dict[str, Any]) -> str:
        extra = self.vault.get_known_secret_values() if self.vault else ()
        raw_line = json.dumps(
            {
                "ts": datetime.now().isoformat(timespec="seconds"),
                "event": event,
                "data": payload,
            },
            ensure_ascii=False,
        )
        safe_line = sanitize_secrets(raw_line, extra)
        with self._lock:
            self.log_path.parent.mkdir(parents=True, exist_ok=True)
            with self.log_path.open("a", encoding="utf-8") as fh:
                fh.write(safe_line + "\n")
        return safe_line


def _terminate_process_tree(pid: int) -> None:
    """Kill a process and all its child processes cleanly via psutil."""
    try:
        parent = psutil.Process(pid)
        children = parent.children(recursive=True)
        for child in children:
            try:
                child.terminate()
            except psutil.Error:
                pass
        try:
            parent.terminate()
        except psutil.Error:
            pass
        _, alive = psutil.wait_procs(children + [parent], timeout=1.5)
        for proc in alive:
            try:
                proc.kill()
            except psutil.Error:
                pass
    except psutil.Error:
        pass


class ActionExecutor:
    """Interruptible desktop & PowerShell executor guarded by ActionGatekeeper."""

    def __init__(
        self,
        *,
        vault: SecretVault | None = None,
        logger: SanitizedActionLogger | None = None,
        approval_callback: Callable[[str], bool] | None = None,
        browser_engine: Any | None = None,
        stop_event: threading.Event | None = None,
        dry_run: bool = False,
    ) -> None:
        self.vault = vault
        self.logger = logger or SanitizedActionLogger(vault=vault)
        self.approval_callback = approval_callback
        self.browser_engine = browser_engine
        self.stop_event = stop_event or threading.Event()
        self.dry_run = dry_run
        self._active_proc_lock = threading.Lock()
        self._active_proc_pid: int | None = None

    def abort_now(self) -> None:
        """Immediately trigger Emergency Stop and kill any running subprocess."""
        self.stop_event.set()
        with self._active_proc_lock:
            pid = self._active_proc_pid
        if pid is not None:
            _terminate_process_tree(pid)

    def execute(
        self,
        action: dict[str, Any],
        *,
        origin: str = "user",
        allowed_domains: set[str] | None = None,
    ) -> ExecutionResult:
        if self.stop_event.is_set():
            return ExecutionResult(False, "aborted", "Emergency Stop active — action aborted.")

        decision = ActionGatekeeper.evaluate(
            action, origin=origin, allowed_domains=allowed_domains
        )
        if decision.status == "BLOCK":
            self.logger.log("BLOCKED", {"action": action, "reason": decision.reason, "origin": origin})
            return ExecutionResult(False, "blocked", decision.reason)

        if decision.status == "REQUIRE_APPROVAL":
            if self.approval_callback is None:
                self.logger.log("DENIED_NO_UI", {"action": action, "reason": decision.reason})
                return ExecutionResult(False, "denied", f"Denied (no approval handler): {decision.reason}")
            approved = bool(self.approval_callback(decision.reason))
            self.logger.log(
                "APPROVAL_RESULT",
                {"action": action.get("action"), "approved": approved, "reason": decision.reason},
            )
            if not approved:
                return ExecutionResult(False, "denied", "User denied approval for this action.")

        act = str(action["action"])
        self.logger.log("EXECUTE", {"action": action, "origin": origin})

        if act == "done":
            return ExecutionResult(True, "done", str(action.get("summary", "Task completed.")))
        if act == "ask_user":
            return ExecutionResult(True, "ask_user", str(action.get("question", "Input required.")))
        if act == "wait":
            return self._interruptible_wait(float(action.get("seconds", 1.0)), "wait")
        if act == "smart_wait":
            est = float(action.get("estimated_remaining_sec", 30.0))
            chunk = calculate_smart_wait(est)
            return self._interruptible_wait(float(chunk), f"smart_wait (T/2={chunk}s)")
        if act == "powershell":
            return self._run_powershell(str(action.get("command", "")), float(action.get("timeout_sec", 120)))
        if act in ("browser_open", "browser_read", "browser_act"):
            return self._run_browser(act, action)
        return self._run_desktop_ui(act, action)

    def _interruptible_wait(self, seconds: float, label: str) -> ExecutionResult:
        end = time.monotonic() + max(0.0, seconds)
        while time.monotonic() < end:
            remaining = end - time.monotonic()
            if self.stop_event.wait(timeout=min(0.1, remaining)):
                return ExecutionResult(False, "aborted", f"Emergency Stop aborted {label}.")
        return ExecutionResult(True, "ok", f"Completed {label} ({seconds:.1f}s).")

    def _run_powershell(self, command: str, timeout_sec: float) -> ExecutionResult:
        if not command.strip():
            return ExecutionResult(False, "error", "Empty PowerShell command.")
        if self.dry_run:
            return ExecutionResult(True, "ok", f"[DRY-RUN] PowerShell: {command}")

        exe = "powershell.exe" if sys.platform == "win32" else "bash"
        args = (
            [exe, "-NoProfile", "-NonInteractive", "-Command", command]
            if sys.platform == "win32"
            else [exe, "-lc", command]
        )
        proc = subprocess.Popen(
            args,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        with self._active_proc_lock:
            self._active_proc_pid = proc.pid
        deadline = time.monotonic() + max(1.0, timeout_sec)
        try:
            while proc.poll() is None:
                if self.stop_event.is_set():
                    _terminate_process_tree(proc.pid)
                    return ExecutionResult(False, "aborted", "Emergency Stop terminated PowerShell command.")
                if time.monotonic() >= deadline:
                    _terminate_process_tree(proc.pid)
                    return ExecutionResult(False, "error", f"PowerShell timed out after {timeout_sec}s.")
                time.sleep(0.05)
            stdout, stderr = proc.communicate(timeout=2)
            extra = self.vault.get_known_secret_values() if self.vault else ()
            out_msg = sanitize_secrets((stdout or "") + ("\n" + stderr if stderr else ""), extra).strip()
            return ExecutionResult(
                ok=(proc.returncode == 0),
                status="ok" if proc.returncode == 0 else "error",
                message=out_msg[:4000] or f"Exited with code {proc.returncode}",
                data={"returncode": proc.returncode},
            )
        finally:
            with self._active_proc_lock:
                self._active_proc_pid = None

    def _run_browser(self, act: str, action: dict[str, Any]) -> ExecutionResult:
        if self.browser_engine is None:
            return ExecutionResult(False, "error", "Browser engine is not initialized.")
        if act == "browser_open":
            res = self.browser_engine.open_url(str(action.get("url", "")))
            return ExecutionResult(True, "ok", "Page opened.", res)
        if act == "browser_read":
            wrapped = self.browser_engine.read_page_untrusted()
            return ExecutionResult(True, "ok", wrapped, {"wrapped_content": wrapped})
        res = self.browser_engine.perform_action(action)
        return ExecutionResult(True, "ok", "Browser action executed.", res)

    def _run_desktop_ui(self, act: str, action: dict[str, Any]) -> ExecutionResult:
        if self.dry_run:
            return ExecutionResult(True, "ok", f"[DRY-RUN] UI action {act}: {action}")
        import pyautogui

        pyautogui.FAILSAFE = True
        x = action.get("x")
        y = action.get("y")
        if act == "click":
            pyautogui.click(x=int(x), y=int(y))
        elif act == "double_click":
            pyautogui.doubleClick(x=int(x), y=int(y))
        elif act == "right_click":
            pyautogui.rightClick(x=int(x), y=int(y))
        elif act == "drag":
            pyautogui.moveTo(int(action["start_x"]), int(action["start_y"]))
            pyautogui.dragTo(int(action["end_x"]), int(action["end_y"]), duration=float(action.get("duration", 0.35)))
        elif act == "scroll":
            clicks = int(action.get("amount", -3))
            if x is not None and y is not None:
                pyautogui.scroll(clicks, x=int(x), y=int(y))
            else:
                pyautogui.scroll(clicks)
        elif act == "type":
            pyautogui.write(str(action.get("text", "")), interval=float(action.get("interval", 0.01)))
        elif act == "hotkey":
            keys = action.get("keys", [])
            if isinstance(keys, str):
                keys = [k.strip() for k in keys.split("+") if k.strip()]
            pyautogui.hotkey(*keys)
        return ExecutionResult(True, "ok", f"Executed UI action '{act}'.")
