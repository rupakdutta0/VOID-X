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
            # Even generic clicks/types/workflows explicitly marked from untrusted content are blocked
            if act in (
                "click",
                "double_click",
                "right_click",
                "drag",
                "type",
                "hotkey",
                "browser_act",
                "uia_click",
                "run_workflow",
            ):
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

        if act in ("browser_act", "type", "click", "uia_click") and _EXTERNAL_COMM_OR_PAY_RE.search(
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
    """Interruptible desktop & PowerShell executor guarded by ActionGatekeeper + EpochManager."""

    def __init__(
        self,
        *,
        vault: SecretVault | None = None,
        logger: SanitizedActionLogger | None = None,
        approval_callback: Callable[[str], bool] | None = None,
        browser_engine: Any | None = None,
        stop_event: threading.Event | None = None,
        epoch_manager: Any | None = None,
        uia_inspector: Any | None = None,
        overlay_callback: Callable[[dict[str, Any]], None] | None = None,
        workflow_loader: Callable[[str], list[dict[str, Any]] | None] | None = None,
        dry_run: bool = False,
    ) -> None:
        self.vault = vault
        self.logger = logger or SanitizedActionLogger(vault=vault)
        self.approval_callback = approval_callback
        self.browser_engine = browser_engine
        self.stop_event = stop_event or threading.Event()
        self.epoch_manager = epoch_manager
        self.uia_inspector = uia_inspector
        self.overlay_callback = overlay_callback
        self.workflow_loader = workflow_loader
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
        if self.overlay_callback is not None:
            try:
                self.overlay_callback({"mode": "clear"})
            except Exception:
                pass

    def _is_cancelled(self, epoch_token: Any | None = None) -> bool:
        if self.stop_event.is_set():
            return True
        if self.epoch_manager is not None and self.epoch_manager.is_stale(epoch_token):
            return True
        return False

    def execute(
        self,
        action: dict[str, Any],
        *,
        origin: str = "user",
        allowed_domains: set[str] | None = None,
        epoch_token: Any | None = None,
    ) -> ExecutionResult:
        if self._is_cancelled(epoch_token):
            return ExecutionResult(False, "aborted", "Cancelled/stale epoch — action dropped before input.")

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
            # Recheck epoch immediately after approval wait before sending input
            if self._is_cancelled(epoch_token):
                return ExecutionResult(False, "aborted", "Epoch changed during approval wait — action aborted.")

        act = str(action["action"])
        self.logger.log("EXECUTE", {"action": action, "origin": origin})

        if act == "done":
            return ExecutionResult(True, "done", str(action.get("summary", "Task completed.")))
        if act == "ask_user":
            return ExecutionResult(True, "ask_user", str(action.get("question", "Input required.")))
        if act == "wait":
            return self._interruptible_wait(float(action.get("seconds", 1.0)), "wait", epoch_token=epoch_token)
        if act == "smart_wait":
            est = float(action.get("estimated_remaining_sec", 30.0))
            chunk = calculate_smart_wait(est)
            return self._interruptible_wait(float(chunk), f"smart_wait (T/2={chunk}s)", epoch_token=epoch_token)
        if act == "powershell":
            return self._run_powershell(
                str(action.get("command", "")),
                float(action.get("timeout_sec", 120)),
                epoch_token=epoch_token,
            )
        if act in ("browser_open", "browser_read", "browser_act"):
            return self._run_browser(act, action, epoch_token=epoch_token)
        if act == "uia_click":
            return self._run_uia_click(action, epoch_token=epoch_token)
        if act == "overlay_label":
            return self._run_overlay_label(action, epoch_token=epoch_token)
        if act == "run_workflow":
            return self._run_workflow(action, origin=origin, allowed_domains=allowed_domains, epoch_token=epoch_token)
        return self._run_desktop_ui(act, action, epoch_token=epoch_token)

    def _interruptible_wait(
        self,
        seconds: float,
        label: str,
        *,
        epoch_token: Any | None = None,
    ) -> ExecutionResult:
        if self.epoch_manager is not None:
            interrupted = self.epoch_manager.wait_interruptible(
                seconds, epoch_token, stop_event=self.stop_event, slice_sec=0.05
            )
            if interrupted:
                return ExecutionResult(False, "aborted", f"Emergency Stop/Epoch aborted {label}.")
            return ExecutionResult(True, "ok", f"Completed {label} ({seconds:.1f}s).")
        end = time.monotonic() + max(0.0, seconds)
        while time.monotonic() < end:
            remaining = end - time.monotonic()
            if self.stop_event.wait(timeout=min(0.05, remaining)):
                return ExecutionResult(False, "aborted", f"Emergency Stop aborted {label}.")
        return ExecutionResult(True, "ok", f"Completed {label} ({seconds:.1f}s).")

    def _run_powershell(
        self,
        command: str,
        timeout_sec: float,
        *,
        epoch_token: Any | None = None,
    ) -> ExecutionResult:
        if not command.strip():
            return ExecutionResult(False, "error", "Empty PowerShell command.")
        if self._is_cancelled(epoch_token):
            return ExecutionResult(False, "aborted", "Cancelled before PowerShell launch.")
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
                if self._is_cancelled(epoch_token):
                    _terminate_process_tree(proc.pid)
                    return ExecutionResult(False, "aborted", "Emergency Stop/Epoch terminated PowerShell command.")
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

    def _run_browser(
        self,
        act: str,
        action: dict[str, Any],
        *,
        epoch_token: Any | None = None,
    ) -> ExecutionResult:
        if self._is_cancelled(epoch_token):
            return ExecutionResult(False, "aborted", "Cancelled before browser action.")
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

    def _run_uia_click(
        self,
        action: dict[str, Any],
        *,
        epoch_token: Any | None = None,
    ) -> ExecutionResult:
        """Fast local Windows UI Automation click with fresh target & epoch verification."""
        if self._is_cancelled(epoch_token):
            return ExecutionResult(False, "aborted", "Cancelled before uia_click.")
        if self.uia_inspector is None:
            return ExecutionResult(False, "error", "UIA fast-path inspector is not available.")

        ref = action.get("ref")
        label = action.get("label") or action.get("name")
        role = action.get("role")
        target = self.uia_inspector.resolve_target(
            ref=str(ref) if ref else None,
            label=str(label) if label else None,
            role=str(role) if role else None,
            number=int(action["number"]) if "number" in action and action["number"] is not None else None,
        )
        if target is None:
            # Refresh snapshot once before failing
            self.uia_inspector.snapshot_controls()
            target = self.uia_inspector.resolve_target(
                ref=str(ref) if ref else None,
                label=str(label) if label else None,
                role=str(role) if role else None,
            )
        if target is None:
            return ExecutionResult(False, "error", f"No unambiguous UIA control matched {label or ref!r}.")

        if self._is_cancelled(epoch_token):
            return ExecutionResult(False, "aborted", "Cancelled before uia_click dispatch.")

        if self.dry_run:
            return ExecutionResult(
                True,
                "ok",
                f"[DRY-RUN] uia_click '{target.name}' ({target.role}) at ({target.center_x}, {target.center_y})",
                {"ref": target.ref, "role": target.role, "x": target.center_x, "y": target.center_y},
            )

        clicked = self.uia_inspector.click_control(
            target,
            verify_fresh=True,
            epoch_manager=self.epoch_manager,
            epoch_token=epoch_token,
        )
        if not clicked:
            return ExecutionResult(
                False,
                "error",
                f"UIA target '{target.name}' changed, became stale, or could not be invoked.",
            )
        return ExecutionResult(
            True,
            "ok",
            f"UIA fast-path clicked '{target.name}' ({target.role}).",
            {"ref": target.ref, "role": target.role, "x": target.center_x, "y": target.center_y},
        )

    def _run_overlay_label(
        self,
        action: dict[str, Any],
        *,
        epoch_token: Any | None = None,
    ) -> ExecutionResult:
        """Display temporary click-through QML callout labels or numbered UI markers."""
        if self._is_cancelled(epoch_token):
            return ExecutionResult(False, "aborted", "Cancelled before overlay_label.")
        mode = str(action.get("mode", "callout")).strip().lower()
        if mode == "clear":
            if self.overlay_callback:
                self.overlay_callback({"mode": "clear"})
            return ExecutionResult(True, "ok", "Overlay cleared.")

        extra = self.vault.get_known_secret_values() if self.vault else ()
        safe_text = sanitize_secrets(str(action.get("text") or action.get("label") or ""), extra)[:120]
        payload: dict[str, Any] = {
            "mode": mode,
            "x": action.get("x", 0),
            "y": action.get("y", 0),
            "w": action.get("w", 0),
            "h": action.get("h", 0),
            "text": safe_text,
            "kind": str(action.get("kind", "label")),
            "ttl_ms": int(max(1000, min(60000, int(action.get("ttl_ms", 20000))))),
        }
        if self.overlay_callback:
            self.overlay_callback(payload)
        return ExecutionResult(True, "ok", f"Overlay updated ({mode}): {safe_text or 'markers'}.", payload)

    def _run_workflow(
        self,
        action: dict[str, Any],
        *,
        origin: str = "user",
        allowed_domains: set[str] | None = None,
        epoch_token: Any | None = None,
    ) -> ExecutionResult:
        """Validate entire saved local workflow batch, then execute step-by-step."""
        from workflow_manager import bind_workflow_inputs

        if self._is_cancelled(epoch_token):
            return ExecutionResult(False, "aborted", "Cancelled before run_workflow.")

        raw_steps = action.get("steps")
        wf_name = str(action.get("name", "")).strip()
        if raw_steps is None:
            if not wf_name or self.workflow_loader is None:
                return ExecutionResult(False, "error", f"Workflow '{wf_name}' not found or loader unavailable.")
            raw_steps = self.workflow_loader(wf_name)
            if not raw_steps:
                return ExecutionResult(False, "error", f"Saved workflow '{wf_name}' not found.")

        inputs = action.get("inputs") if isinstance(action.get("inputs"), dict) else {}
        try:
            bound_steps = bind_workflow_inputs(raw_steps, inputs)
        except ValueError as exc:
            return ExecutionResult(False, "error", f"Workflow validation failed: {exc}")

        # OpenSky rule: validate the entire batch before executing step 1
        for idx, step in enumerate(bound_steps):
            decision = ActionGatekeeper.evaluate(step, origin=origin, allowed_domains=allowed_domains)
            if decision.status == "BLOCK":
                return ExecutionResult(
                    False,
                    "blocked",
                    f"Workflow step {idx + 1} blocked by Zero-Trust Gatekeeper: {decision.reason}",
                )

        executed = 0
        for idx, step in enumerate(bound_steps):
            if self._is_cancelled(epoch_token):
                return ExecutionResult(
                    False,
                    "aborted",
                    f"Workflow '{wf_name or 'inline'}' aborted before step {idx + 1}.",
                )
            res = self.execute(step, origin=origin, allowed_domains=allowed_domains, epoch_token=epoch_token)
            if not res.ok:
                return ExecutionResult(
                    False,
                    res.status,
                    f"Workflow step {idx + 1}/{len(bound_steps)} stopped: {res.message}",
                    {"executed_steps": executed, "total_steps": len(bound_steps)},
                )
            executed += 1

        return ExecutionResult(
            True,
            "ok",
            f"Workflow '{wf_name or 'inline'}' completed ({executed}/{len(bound_steps)} steps).",
            {"executed_steps": executed, "total_steps": len(bound_steps)},
        )

    def _run_desktop_ui(
        self,
        act: str,
        action: dict[str, Any],
        *,
        epoch_token: Any | None = None,
    ) -> ExecutionResult:
        if self._is_cancelled(epoch_token):
            return ExecutionResult(False, "aborted", f"Cancelled before UI action '{act}'.")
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
