"""Memory, Imp Vault, Prompt-Injection Isolation, and Payload Builder for VOID-X.

Enforces:
- Layer 2 Zero-Trust isolation (<untrusted_external_data> + hidden-instruction strip).
- Explicit-trigger Desktop\\voidx-temp scratchpad with Call Counter (1st-3rd, 4th
  compacts & resets), smart download wait (min 15s, T/2, max 600s), user-triggered
  crash recovery, and 30-day startup cleanup.
- Independent smart Desktop\\voidx-imp vault (created ONLY when important info
  appears, no duplicate task files, keyring-only secrets with reference names,
  hard-rejects OTPs/banking details, approval before using saved secret, NEVER
  auto-deleted or auto-compacted).
- Hardcoded build_messages_payload() enforcing exact 5-level priority order.
- Secret sanitization for local action logs.
"""

from __future__ import annotations

import base64
import html
import os
import re
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Callable, Iterable

from config_store import SecretVault, make_secret_ref
from prompts_defaults import (
    TEMP_MODE_TRIGGERS,
    get_default_vl_prompt,
    get_immutable_security_prefix,
)

# ---------------------------------------------------------------------------
# Secret Redaction & Layer 2 Untrusted Data Isolation
# ---------------------------------------------------------------------------
_ZERO_WIDTH_RE = re.compile(r"[\u200b\u200c\u200d\u200e\u200f\u2060\ufeff]")
_HTML_COMMENT_RE = re.compile(r"<!--.*?-->", re.DOTALL)
_SCRIPT_STYLE_RE = re.compile(r"<(script|style|noscript)[^>]*>.*?</\1>", re.DOTALL | re.IGNORECASE)
_HIDDEN_TAG_RE = re.compile(
    r"<([a-z0-9]+)\b[^>]*style\s*=\s*['\"][^'\"]*(display\s*:\s*none|visibility\s*:\s*hidden|"
    r"opacity\s*:\s*0(?:\.0+)?(?:\s*;|\s*$|\s*['\"]))[^'\"]*['\"][^>]*>.*?</\1>",
    re.DOTALL | re.IGNORECASE,
)
_CLOSING_UNTRUSTED_RE = re.compile(r"</?\s*untrusted_external_data[^>]*>", re.IGNORECASE)

_SECRET_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\b(sk|gsk|nvapi|rk|pk)_[A-Za-z0-9_\-]{10,}\b"), r"\1_[REDACTED]"),
    (re.compile(r"\bsk-[A-Za-z0-9_\-]{12,}\b"), "sk-[REDACTED]"),
    (re.compile(r"\bAIza[A-Za-z0-9_\-]{20,}\b"), "AIza[REDACTED]"),
    (re.compile(r"(?i)(Bearer\s+)[A-Za-z0-9\-._~+/]+=*"), r"\1[REDACTED]"),
    (
        re.compile(
            r"(?i)((?:api[_\-\s]?key|password|passwd|secret|access[_\-\s]?token|"
            r"auth[_\-\s]?token|token)\s*[:=]\s*['\"]?)([^\s'\",;}]+)"
        ),
        r"\1[REDACTED]",
    ),
)


def sanitize_secrets(text: str, extra_secrets: Iterable[str] = ()) -> str:
    """Mask API keys, bearer tokens, passwords, and known keyring secret values."""
    out = str(text)
    for secret in sorted((s for s in extra_secrets if s and len(s) >= 4), key=len, reverse=True):
        out = out.replace(secret, "[REDACTED]")
    for pattern, repl in _SECRET_PATTERNS:
        out = pattern.sub(repl, out)
    return out


def strip_hidden_instructions(raw_text: str) -> str:
    """Remove HTML comments, scripts, hidden DOM nodes, and zero-width characters."""
    cleaned = _ZERO_WIDTH_RE.sub("", str(raw_text))
    cleaned = _HTML_COMMENT_RE.sub(" ", cleaned)
    cleaned = _SCRIPT_STYLE_RE.sub(" ", cleaned)
    cleaned = _HIDDEN_TAG_RE.sub(" ", cleaned)
    # Neutralize attempts to break out of the isolation tag
    cleaned = _CLOSING_UNTRUSTED_RE.sub("[STRIPPED_TAG]", cleaned)
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
    return cleaned.strip()


def wrap_untrusted_data(content: str, source: str = "external") -> str:
    """Layer 2: wrap external webpage/DOM/file/screenshot text as untrusted data."""
    safe_source = html.escape(re.sub(r"[^A-Za-z0-9_.:/\-]", "_", source)[:80], quote=True)
    cleaned = strip_hidden_instructions(content)
    return (
        f'<untrusted_external_data source="{safe_source}">\n'
        f"{cleaned}\n"
        f"</untrusted_external_data>"
    )


def default_desktop_dir() -> Path:
    """Return user's Desktop directory cleanly across Windows and Linux."""
    home = Path.home()
    desktop = home / "Desktop"
    return desktop if desktop.exists() else home / "Desktop"


def _slugify(text: str, max_len: int = 36) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return (slug[:max_len].strip("-")) or "task"


# ---------------------------------------------------------------------------
# OTP & Banking Rejection Patterns (for Imp Vault safety)
# ---------------------------------------------------------------------------
_OTP_OR_BANKING_RE = re.compile(
    r"(?i)\b("
    r"otp|one[\s\-]?time[\s\-]?pass(?:word|code)?|2fa[\s\-]?code|"
    r"verification[\s\-]?code|security[\s\-]?code|auth(?:entication)?[\s\-]?code|"
    r"cvv|cvc|card[\s\-]?number|credit[\s\-]?card|debit[\s\-]?card|expiry[\s\-]?date|"
    r"atm[\s\-]?pin|upi[\s\-]?pin|bank(?:ing)?[\s\-]?password|netbanking|"
    r"account[\s\-]?number|routing[\s\-]?number|ifsc|iban|swift[\s\-]?code"
    r")\b"
)
_CARD_DIGITS_RE = re.compile(r"\b(?:\d[ \-]?){13,19}\b")


def is_otp_or_banking_info(text: str) -> bool:
    """Return True if text appears to contain OTPs or banking/card details."""
    if _OTP_OR_BANKING_RE.search(text):
        return True
    # Reject 13-19 digit card-like sequences
    for m in _CARD_DIGITS_RE.finditer(text):
        digits = re.sub(r"\D", "", m.group(0))
        if 13 <= len(digits) <= 19:
            return True
    return False


# ---------------------------------------------------------------------------
# Smart Download Wait Calculator
# ---------------------------------------------------------------------------
def calculate_smart_wait(estimated_remaining_sec: float) -> int:
    """Return sleep chunk in seconds: T/2 clamped to [15, 600] seconds."""
    if estimated_remaining_sec <= 0:
        return 15
    chunk = int(estimated_remaining_sec // 2)
    return max(15, min(600, chunk))


def should_activate_temp_mode(user_command: str) -> bool:
    """Temp scratchpad activates ONLY on explicit user trigger phrases."""
    lower = user_command.lower()
    return any(trigger in lower for trigger in TEMP_MODE_TRIGGERS)


# ---------------------------------------------------------------------------
# Explicit-Trigger Scratchpad (Desktop\voidx-temp)
# ---------------------------------------------------------------------------
ORDINAL_MAP = {1: "1st", 2: "2nd", 3: "3rd", 4: "4th"}


@dataclass
class TempSessionState:
    slug: str
    file_path: Path
    call_count: int = 0
    goal_plan: str = ""
    done: list[str] = field(default_factory=list)
    doing: list[str] = field(default_factory=list)
    next_steps: list[str] = field(default_factory=list)
    problems_fixes: list[str] = field(default_factory=list)


class TempScratchpadManager:
    """Manages Desktop\\voidx-temp strictly on explicit user opt-in."""

    def __init__(self, temp_dir: str | Path | None = None) -> None:
        self.temp_dir = Path(temp_dir) if temp_dir else default_desktop_dir() / "voidx-temp"
        self.active_session: TempSessionState | None = None

    def start_session(self, task_name: str, goal_plan: str) -> TempSessionState:
        """Create a new YYYY-MM-DD_HH-MM_<slug>.md scratchpad file."""
        self.temp_dir.mkdir(parents=True, exist_ok=True)
        slug = _slugify(task_name)
        stamp = datetime.now().strftime("%Y-%m-%d_%H-%M")
        path = self.temp_dir / f"{stamp}_{slug}.md"
        counter = 1
        while path.exists():
            path = self.temp_dir / f"{stamp}_{slug}-{counter}.md"
            counter += 1
        state = TempSessionState(slug=slug, file_path=path, call_count=0, goal_plan=goal_plan)
        self.active_session = state
        self._write_state(state)
        return state

    def record_step(
        self,
        summary_line: str,
        done_item: str | None = None,
        doing_item: str | None = None,
        next_items: list[str] | None = None,
        problem_fix: str | None = None,
    ) -> tuple[int, bool]:
        """Increment Call Counter (1st-3rd; on 4th compact & reset to 1st).

        Returns (displayed_step_number, did_compact).
        """
        if self.active_session is None:
            raise RuntimeError("No active temp scratchpad session.")
        s = self.active_session
        s.call_count += 1
        if done_item:
            s.done.append(sanitize_secrets(done_item))
        if doing_item:
            s.doing = [sanitize_secrets(doing_item)]
        if next_items is not None:
            s.next_steps = [sanitize_secrets(x) for x in next_items]
        if problem_fix:
            s.problems_fixes.append(sanitize_secrets(problem_fix))

        did_compact = False
        displayed = s.call_count
        if s.call_count >= 4:
            # 4th call: 1-line summary in Doing + compact finished bullets + reset to 1st
            compact_summary = sanitize_secrets(summary_line).replace("\n", " ").strip()
            s.doing = [f"[Compacted @ 4/4] {compact_summary}"]
            if len(s.done) > 8:
                older_count = len(s.done) - 5
                s.done = [f"Completed {older_count} earlier steps (compacted)"] + s.done[-5:]
            s.call_count = 1
            displayed = 4
            did_compact = True

        self._write_state(s)
        return displayed, did_compact

    def log_problem_fix(self, problem: str, fix: str) -> None:
        if self.active_session is None:
            return
        entry = f"{sanitize_secrets(problem)} -> {sanitize_secrets(fix)}"
        self.active_session.problems_fixes.append(entry)
        self._write_state(self.active_session)

    def _write_state(self, s: TempSessionState) -> None:
        ordinal = ORDINAL_MAP.get(s.call_count, "1st")
        lines = [
            f"## [PROJECT: {s.slug}]",
            f"Call Counter: {ordinal} ({s.call_count}/4)",
            "",
            "### Goal & Plan",
            sanitize_secrets(s.goal_plan) or "- (pending)",
            "",
            "### Done",
            *([f"- {item}" for item in s.done] or ["- (none yet)"]),
            "",
            "### Doing",
            *([f"- {item}" for item in s.doing] or ["- (idle)"]),
            "",
            "### Next",
            *([f"- {item}" for item in s.next_steps] or ["- (none queued)"]),
            "",
            "### Problems & Fixes",
            *([f"- {item}" for item in s.problems_fixes] or ["- (none)"]),
            "",
        ]
        s.file_path.write_text("\n".join(lines), encoding="utf-8")

    def get_summary_text(self) -> str:
        if self.active_session is None or not self.active_session.file_path.exists():
            return ""
        return self.active_session.file_path.read_text(encoding="utf-8")

    def load_crash_recovery_file(self, file_path: str | Path) -> dict[str, Any]:
        """User-triggered crash recovery: parse latest incomplete ## [PROJECT: <slug>]."""
        target = Path(file_path)
        if not target.exists():
            raise FileNotFoundError(f"Temp recovery file not found: {target}")
        raw = target.read_text(encoding="utf-8")
        sections = re.split(r"(?=^## \[PROJECT:\s*[^\]]+\])", raw, flags=re.MULTILINE)
        project_sections = [sec for sec in sections if sec.strip().startswith("## [PROJECT:")]
        if not project_sections:
            raise ValueError("No '## [PROJECT: <slug>]' section found in temp file.")

        chosen = None
        for sec in reversed(project_sections):
            # Prefer latest incomplete section (still has Doing/Next content)
            if "STATUS: COMPLETE" not in sec.upper():
                chosen = sec
                break
        if chosen is None:
            chosen = project_sections[-1]

        slug_match = re.search(r"## \[PROJECT:\s*([^\]]+)\]", chosen)
        slug = slug_match.group(1).strip() if slug_match else "recovered-task"

        def _extract(header: str) -> str:
            m = re.search(
                rf"### {re.escape(header)}\s*\n(.*?)(?=\n### |\Z)",
                chosen,
                flags=re.DOTALL,
            )
            return m.group(1).strip() if m else ""

        return {
            "slug": slug,
            "file_path": str(target),
            "goal_plan": _extract("Goal & Plan"),
            "done": _extract("Done"),
            "doing": _extract("Doing"),
            "next": _extract("Next"),
            "problems_fixes": _extract("Problems & Fixes"),
        }

    def cleanup_expired_temp_files(self, max_age_days: int = 30) -> list[str]:
        """Delete voidx-temp markdown files older than max_age_days (NEVER touches Imp Vault)."""
        if not self.temp_dir.exists():
            return []
        cutoff = time.time() - timedelta(days=max_age_days).total_seconds()
        removed: list[str] = []
        for entry in self.temp_dir.glob("*.md"):
            try:
                if entry.stat().st_mtime < cutoff:
                    entry.unlink()
                    removed.append(entry.name)
            except OSError:
                continue
        return removed


# ---------------------------------------------------------------------------
# Smart Imp Vault (Desktop\voidx-imp)
# ---------------------------------------------------------------------------
class ImpVaultManager:
    """Independent smart Imp Vault with keyring-only secret references.

    Guarantees:
    - Does NOT create Desktop\\voidx-imp merely because temp mode is active.
    - Creates folder & YYYY-MM-DD_HH-MM_<slug>.md ONLY when important info exists.
    - Updates the existing file for the same task slug (no duplicate files).
    - Reads imp notes autonomously only when relevant to the current task.
    - Stores real secrets strictly in keyring; writes only reference names in .md.
    - Rejects OTPs and banking/card details.
    - Requires explicit user approval before using any saved secret.
    - Never auto-deletes or auto-compacts imp files.
    """

    IMPORTANT_KEYS = ("usernames", "urls", "settings", "ids", "decisions", "secret_refs")

    def __init__(
        self,
        vault_dir: str | Path | None = None,
        secret_vault: SecretVault | None = None,
    ) -> None:
        self.vault_dir = Path(vault_dir) if vault_dir else default_desktop_dir() / "voidx-imp"
        self.secret_vault = secret_vault if secret_vault is not None else SecretVault()

    @classmethod
    def _has_important_content(
        cls,
        usernames: list[str] | None = None,
        urls: list[str] | None = None,
        settings: dict[str, Any] | None = None,
        ids: dict[str, str] | None = None,
        decisions: list[str] | None = None,
        secrets_to_store: dict[str, str] | None = None,
        notes: str = "",
    ) -> bool:
        return any(
            [
                bool(usernames),
                bool(urls),
                bool(settings),
                bool(ids),
                bool(decisions),
                bool(secrets_to_store),
                bool(notes.strip()),
            ]
        )

    def _find_existing_for_slug(self, slug: str) -> Path | None:
        if not self.vault_dir.exists():
            return None
        matches = sorted(self.vault_dir.glob(f"*_{slug}.md"))
        return matches[-1] if matches else None

    def save_important_info(
        self,
        task_name: str,
        *,
        usernames: list[str] | None = None,
        urls: list[str] | None = None,
        settings: dict[str, Any] | None = None,
        ids: dict[str, str] | None = None,
        decisions: list[str] | None = None,
        secrets_to_store: dict[str, str] | None = None,
        notes: str = "",
    ) -> Path | None:
        """Save important task info to Imp Vault; returns None if nothing important."""
        if not self._has_important_content(
            usernames=usernames,
            urls=urls,
            settings=settings,
            ids=ids,
            decisions=decisions,
            secrets_to_store=secrets_to_store,
            notes=notes,
        ):
            # Do NOT create Desktop\voidx-imp when there is no important info!
            return None

        # Reject OTPs or banking/card details in any field or note
        all_texts: list[str] = [notes]
        if usernames:
            all_texts.extend(usernames)
        if urls:
            all_texts.extend(urls)
        if settings:
            all_texts.extend(f"{k}: {v}" for k, v in settings.items())
        if ids:
            all_texts.extend(f"{k}: {v}" for k, v in ids.items())
        if decisions:
            all_texts.extend(decisions)
        if secrets_to_store:
            all_texts.extend(secrets_to_store.keys())
            all_texts.extend(secrets_to_store.values())

        for text in all_texts:
            if is_otp_or_banking_info(str(text)):
                raise ValueError(
                    "Imp Vault blocked save: OTPs and banking/card details must NEVER be stored."
                )

        # Store actual secrets ONLY in keyring; keep only reference URI in .md
        secret_refs: list[str] = []
        if secrets_to_store:
            for ref_name, secret_val in secrets_to_store.items():
                uri = self.secret_vault.set_secret(ref_name, secret_val)
                secret_refs.append(uri)

        self.vault_dir.mkdir(parents=True, exist_ok=True)
        slug = _slugify(task_name)
        existing = self._find_existing_for_slug(slug)
        if existing is not None:
            target = existing
            previous = existing.read_text(encoding="utf-8")
        else:
            stamp = datetime.now().strftime("%Y-%m-%d_%H-%M")
            target = self.vault_dir / f"{stamp}_{slug}.md"
            previous = f"# Imp Vault: {task_name}\n\n"

        updated_stamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        block_lines = [f"## Update — {updated_stamp}"]
        if usernames:
            block_lines.append("### Usernames")
            block_lines.extend(f"- {u}" for u in usernames)
        if urls:
            block_lines.append("### URLs")
            block_lines.extend(f"- {u}" for u in urls)
        if settings:
            block_lines.append("### Settings")
            block_lines.extend(f"- {k}: {v}" for k, v in settings.items())
        if ids:
            block_lines.append("### IDs")
            block_lines.extend(f"- {k}: {v}" for k, v in ids.items())
        if decisions:
            block_lines.append("### Key Decisions")
            block_lines.extend(f"- {d}" for d in decisions)
        if secret_refs:
            block_lines.append("### Saved Secret References (Keyring Only)")
            block_lines.extend(f"- {ref}" for ref in secret_refs)
        if notes.strip():
            # Sanitize just in case raw secret was accidentally pasted inside prose
            safe_notes = sanitize_secrets(notes, self.secret_vault.get_known_secret_values())
            block_lines.append("### Notes")
            block_lines.append(safe_notes.strip())

        content = previous.rstrip() + "\n\n" + "\n".join(block_lines) + "\n"
        # Final defensive guarantee: never write raw stored secret values to .md
        content = sanitize_secrets(content, self.secret_vault.get_known_secret_values())
        target.write_text(content, encoding="utf-8")
        return target

    def use_saved_secret(
        self,
        ref_uri_or_name: str,
        approval_callback: Callable[[str], bool],
    ) -> str:
        """Retrieve a saved secret ONLY after explicit user approval."""
        ref_uri = make_secret_ref(ref_uri_or_name.replace("keyring://voidx/", ""))
        approved = approval_callback(f"Approve using saved secret '{ref_uri}' for the current task?")
        if not approved:
            raise PermissionError(f"User denied access to saved secret '{ref_uri}'.")
        secret = self.secret_vault.get_secret(ref_uri)
        if secret is None:
            raise KeyError(f"Secret reference '{ref_uri}' was not found in keyring.")
        return secret

    def find_relevant_notes(self, query: str, max_notes: int = 3) -> list[dict[str, str]]:
        """Autonomously read Imp Vault notes ONLY when relevant to the current task."""
        if not self.vault_dir.exists() or not query.strip():
            return []
        keywords = {
            tok for tok in re.findall(r"[a-z0-9]{3,}", query.lower())
            if tok not in {"the", "and", "for", "with", "this", "that", "from", "task", "file"}
        }
        if not keywords:
            return []
        scored: list[tuple[int, Path, str]] = []
        for path in sorted(self.vault_dir.glob("*.md")):
            text = path.read_text(encoding="utf-8")
            hay = (path.name + " " + text).lower()
            score = sum(1 for kw in keywords if kw in hay)
            if score > 0:
                scored.append((score, path, text))
        scored.sort(key=lambda item: (-item[0], item[1].name))
        return [{"name": p.name, "path": str(p), "content": txt} for _, p, txt in scored[:max_notes]]

    def list_notes(self) -> list[Path]:
        if not self.vault_dir.exists():
            return []
        return sorted(self.vault_dir.glob("*.md"))

    def read_note(self, name_or_path: str | Path) -> str:
        p = Path(name_or_path)
        if not p.is_absolute():
            p = self.vault_dir / p
        return p.read_text(encoding="utf-8")

    def update_note(self, name_or_path: str | Path, content: str) -> Path:
        if is_otp_or_banking_info(content):
            raise ValueError("Imp Vault blocked update: OTPs and banking details are forbidden.")
        p = Path(name_or_path)
        if not p.is_absolute():
            p = self.vault_dir / p
        safe = sanitize_secrets(content, self.secret_vault.get_known_secret_values())
        p.write_text(safe, encoding="utf-8")
        return p

    def delete_note(self, name_or_path: str | Path) -> bool:
        """Manual user-initiated deletion only (never called automatically)."""
        p = Path(name_or_path)
        if not p.is_absolute():
            p = self.vault_dir / p
        if p.exists():
            p.unlink()
            return True
        return False


# ---------------------------------------------------------------------------
# Hardcoded 5-Level Context Payload Assembler (Non-Editable System Logic)
# ---------------------------------------------------------------------------
def build_messages_payload(
    *,
    user_goal: str,
    master_prompt: str | None = None,
    screenshot_bytes: bytes | None = None,
    screenshot_mime: str = "image/jpeg",
    dpi_metadata: dict[str, Any] | None = None,
    uia_summary: str = "",
    temp_summary: str = "",
    imp_notes: list[dict[str, str]] | None = None,
    recent_steps: list[dict[str, Any]] | None = None,
    token_budget: int = 24000,
) -> list[dict[str, Any]]:
    """Build OpenAI-compatible VL messages array in immutable 5-level priority order:

    1. Immutable Zero-Trust Security Prefix + Active Master System Prompt
    2. Current single live RAM screenshot + DPI metadata + foreground UIA summary
    3. Original User Goal + active Desktop\\voidx-temp summary
    4. Relevant Desktop\\voidx-imp notes (only when needed for the current step)
    5. Sliding window of ONLY the last 2-3 recent steps at the very end
       (trimmed first when token budget is tight)
    """
    active_master = (master_prompt or "").strip() or get_default_vl_prompt()
    # Level 1 — Immutable Zero-Trust header ALWAYS first
    system_content = f"{get_immutable_security_prefix()}\n\n{active_master}"
    messages: list[dict[str, Any]] = [{"role": "system", "content": system_content}]

    # Level 2 — Current single live RAM screenshot + DPI metadata + UIA tree summary
    level2_parts: list[dict[str, Any]] = []
    meta_str = f"DPI Metadata: {dpi_metadata}" if dpi_metadata else "DPI Metadata: default"
    level2_text = f"[PRIORITY 2 — LIVE SCREENSHOT] {meta_str}"
    if uia_summary.strip():
        level2_text += "\n" + wrap_untrusted_data(uia_summary.strip(), source="uia_controls")
    level2_parts.append({"type": "text", "text": level2_text})
    if screenshot_bytes:
        b64 = base64.b64encode(screenshot_bytes).decode("ascii")
        level2_parts.append(
            {
                "type": "image_url",
                "image_url": {"url": f"data:{screenshot_mime};base64,{b64}"},
            }
        )
    messages.append({"role": "user", "content": level2_parts})

    # Level 3 — Original User Goal + active Desktop\voidx-temp summary
    goal_block = f"[PRIORITY 3 — USER GOAL]\n{user_goal.strip()}"
    if temp_summary.strip():
        goal_block += f"\n\n[ACTIVE SCRATCHPAD: voidx-temp]\n{temp_summary.strip()}"
    messages.append({"role": "user", "content": goal_block})

    # Level 4 — Relevant Imp Vault notes (only when provided for current step)
    if imp_notes:
        notes_joined = "\n\n".join(
            f"--- {n.get('name', 'note.md')} ---\n{n.get('content', '').strip()}"
            for n in imp_notes
        )
        messages.append(
            {
                "role": "user",
                "content": f"[PRIORITY 4 — RELEVANT IMP VAULT NOTES]\n{notes_joined}",
            }
        )

    # Level 5 — Sliding window of last 2-3 steps (trimmed first if tight)
    if recent_steps:
        window = list(recent_steps[-3:])
        approx_chars_used = sum(len(str(m.get("content", ""))) for m in messages)
        char_budget = max(4000, token_budget * 4)
        while window and (approx_chars_used + sum(len(str(s)) for s in window) > char_budget):
            window.pop(0)  # Drop oldest step from sliding window FIRST
        for step in window:
            role = str(step.get("role", "assistant"))
            if role not in ("user", "assistant"):
                role = "assistant"
            messages.append({"role": role, "content": str(step.get("content", ""))})

    return messages
