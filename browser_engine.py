"""Independent Ephemeral Playwright + Chromium Engine with Built-In 5-Tab Relaunch.

Immutable Core Guarantees:
- Never accesses or touches the user's personal browser or profile.
- Wraps ALL extracted DOM/Markdown strictly in <untrusted_external_data> tags
  after stripping hidden instructions (Layer 2 Zero-Trust).
- After EVERY browsing task: closes the browser context and wipes cookies,
  cache, history, sessions, and temporary user-data directories.
- Hardcoded immutable 5-tab/task safeguard (RELAUNCH_EVERY_N_TASKS = 5):
  tracks opened tabs/tasks and performs a full browser process relaunch
  (browser.close() + playwright.stop() + orphan child Chromium cleanup via
  psutil + fresh Chromium launch) automatically after every 5 tabs/tasks.
  This safeguard CANNOT be disabled or modified in runtime settings.
"""

from __future__ import annotations

import shutil
import tempfile
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Final

import psutil

from memory_manager import wrap_untrusted_data

# Immutable safeguard — cannot be disabled via config.json or Settings UI
RELAUNCH_EVERY_N_TASKS: Final[int] = 5

from urllib.parse import urlparse

_LOGIN_CHALLENGE_KEYWORDS: Final[tuple[str, ...]] = (
    "verify you are human",
    "captcha",
    "recaptcha",
    "hcaptcha",
    "two-factor",
    "2fa",
    "one-time password",
    "enter otp",
    "sign in to continue",
)


def validate_browser_url(raw_url: str) -> str:
    """Validate and normalize a URL (OpenSky browserURL hardening).

    Allows only http/https without embedded username/password, whitespace,
    backslashes, or control characters. Rejects file://, javascript:, data:.
    """
    text = (raw_url or "").strip()
    if not text or len(text) > 4096:
        raise ValueError("URL cannot be empty or exceed 4096 characters.")
    if any(ch.isspace() or ord(ch) < 32 or ch == "\\" for ch in text):
        raise ValueError("URL contains disallowed whitespace or control characters.")
    lower = text.lower()
    if any(lower.startswith(s) for s in ("javascript:", "data:", "file:", "vbscript:", "about:", "chrome:", "edge:")):
        raise ValueError("Disallowed URL scheme. Only http/https allowed.")
    if "://" not in text:
        text = f"https://{text}"
    parsed = urlparse(text)
    if parsed.scheme.lower() not in ("http", "https"):
        raise ValueError(f"Disallowed URL scheme '{parsed.scheme}'. Only http/https allowed.")
    if not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("URL must have a valid hostname and must not embed credentials.")
    return text


def _cleanup_orphan_chromium_processes(target_pids: set[int] | None = None) -> int:
    """Terminate orphan child Chromium processes spawned by this Playwright instance."""
    killed = 0
    pid_filter = target_pids or set()
    try:
        current = psutil.Process()
        candidates = current.children(recursive=True)
    except psutil.Error:
        candidates = []

    for proc in candidates:
        try:
            name = (proc.name() or "").lower()
            is_chromium = any(tok in name for tok in ("chromium", "chrome", "headless_shell"))
            if is_chromium or proc.pid in pid_filter:
                proc.terminate()
                killed += 1
        except psutil.Error:
            continue

    if candidates:
        _, alive = psutil.wait_procs(candidates, timeout=1.5)
        for proc in alive:
            try:
                name = (proc.name() or "").lower()
                if any(tok in name for tok in ("chromium", "chrome", "headless_shell")) or proc.pid in pid_filter:
                    proc.kill()
            except psutil.Error:
                continue
    return killed


@dataclass
class BrowserStatusSnapshot:
    is_running: bool
    enabled: bool
    tasks_since_relaunch: int
    relaunch_limit: int
    total_tasks_completed: int
    total_relaunches: int
    current_url: str


class BrowserEngine:
    """Isolated ephemeral Playwright + Chromium controller (5-tab full relaunch)."""

    def __init__(
        self,
        *,
        headless: bool = True,
        stop_event: threading.Event | None = None,
        playwright_factory: Callable[[], Any] | None = None,
        orphan_cleanup_fn: Callable[[set[int] | None], int] | None = None,
    ) -> None:
        self.headless = headless
        self.stop_event = stop_event or threading.Event()
        self._playwright_factory = playwright_factory
        self._orphan_cleanup_fn = orphan_cleanup_fn or _cleanup_orphan_chromium_processes

        self._lock = threading.RLock()
        self.enabled: bool = False
        self._playwright: Any | None = None
        self._browser: Any | None = None
        self._context: Any | None = None
        self._page: Any | None = None
        self._temp_dirs: list[Path] = []
        self._current_url: str = ""

        # Immutable 5-tab/task counter
        self._tasks_since_relaunch: int = 0
        self._total_tasks_completed: int = 0
        self._total_relaunches: int = 0

    def get_status(self) -> BrowserStatusSnapshot:
        with self._lock:
            return BrowserStatusSnapshot(
                is_running=self._browser is not None,
                enabled=self.enabled,
                tasks_since_relaunch=self._tasks_since_relaunch,
                relaunch_limit=RELAUNCH_EVERY_N_TASKS,
                total_tasks_completed=self._total_tasks_completed,
                total_relaunches=self._total_relaunches,
                current_url=self._current_url,
            )

    def _start_browser_process(self) -> None:
        if self._browser is not None:
            return
        if self._playwright_factory is not None:
            self._playwright = self._playwright_factory()
        else:
            import os
            import sys

            # Use bundled ms-playwright folder beside VOID-X.exe when packaged
            if getattr(sys, "frozen", False):
                exe_dir = Path(sys.executable).resolve().parent
                bundled_browsers = exe_dir / "ms-playwright"
                if bundled_browsers.exists():
                    os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", str(bundled_browsers))
            from playwright.sync_api import sync_playwright

            self._playwright = sync_playwright().start()

        # Always launch an isolated Chromium instance (never user's personal profile)
        launch_args = [
            "--disable-background-networking",
            "--disable-default-apps",
            "--disable-sync",
            "--no-first-run",
            "--mute-audio",
        ]
        launch_kwargs: dict[str, Any] = {
            "headless": self.headless,
            "args": launch_args,
        }
        # If packaged without duplicate chromium_headless_shell, use full Chromium's --headless=new
        if self.headless and self._playwright_factory is None:
            launch_kwargs["channel"] = "chromium"
        try:
            self._browser = self._playwright.chromium.launch(**launch_kwargs)
        except Exception:
            launch_kwargs.pop("channel", None)
            self._browser = self._playwright.chromium.launch(**launch_kwargs)
        self.enabled = True

    def _create_ephemeral_context(self) -> None:
        self._close_ephemeral_context_and_wipe()
        self._start_browser_process()
        temp_dir = Path(tempfile.mkdtemp(prefix="voidx_ephemeral_browser_"))
        self._temp_dirs.append(temp_dir)
        self._context = self._browser.new_context(
            ignore_https_errors=False,
            accept_downloads=False,
            storage_state=None,
        )
        self._page = self._context.new_page()

    def _close_ephemeral_context_and_wipe(self) -> None:
        """Close context and wipe cookies, cache, history, sessions, and temp dirs."""
        if self._context is not None:
            try:
                self._context.clear_cookies()
            except Exception:
                pass
            try:
                self._context.close()
            except Exception:
                pass
        self._context = None
        self._page = None
        self._current_url = ""

        # Wipe any temporary browser storage directories
        remaining: list[Path] = []
        for d in self._temp_dirs:
            try:
                if d.exists():
                    shutil.rmtree(d, ignore_errors=True)
            except Exception:
                remaining.append(d)
        self._temp_dirs = remaining

    def full_process_relaunch(self) -> None:
        """Perform full browser.close() + playwright.stop() + orphan cleanup + fresh launch."""
        with self._lock:
            self._close_ephemeral_context_and_wipe()
            if self._browser is not None:
                try:
                    self._browser.close()
                except Exception:
                    pass
                self._browser = None
            if self._playwright is not None:
                try:
                    self._playwright.stop()
                except Exception:
                    pass
                self._playwright = None

            self._orphan_cleanup_fn(set())
            self._tasks_since_relaunch = 0
            self._total_relaunches += 1
            self._start_browser_process()

    def finish_browsing_task(self) -> bool:
        """Cleanup context after task; trigger full 5-tab relaunch if limit reached.

        Returns True if a full Chromium process relaunch occurred.
        """
        with self._lock:
            self._close_ephemeral_context_and_wipe()
            self._tasks_since_relaunch += 1
            self._total_tasks_completed += 1
            if self._tasks_since_relaunch >= RELAUNCH_EVERY_N_TASKS:
                self.full_process_relaunch()
                return True
            return False

    def open_url(self, url: str) -> dict[str, Any]:
        if self.stop_event.is_set():
            raise RuntimeError("Emergency Stop active — browser_open aborted.")
        clean_url = validate_browser_url(url)
        with self._lock:
            self._create_ephemeral_context()
            self._page.goto(clean_url, wait_until="domcontentloaded", timeout=30000)
            self._current_url = str(getattr(self._page, "url", clean_url))
            title = str(self._page.title())
            challenge = self._detect_login_or_challenge(title, self._safe_body_text())
            return {
                "url": self._current_url,
                "title": title,
                "needs_user_login_or_captcha": challenge,
                "tasks_since_relaunch": self._tasks_since_relaunch,
                "relaunch_limit": RELAUNCH_EVERY_N_TASKS,
            }

    def _safe_body_text(self) -> str:
        if self._page is None:
            return ""
        try:
            return str(self._page.inner_text("body"))
        except Exception:
            try:
                return str(self._page.content())
            except Exception:
                return ""

    @staticmethod
    def _detect_login_or_challenge(title: str, body: str) -> bool:
        hay = f"{title}\n{body[:3000]}".lower()
        return any(kw in hay for kw in _LOGIN_CHALLENGE_KEYWORDS)

    def read_page_untrusted(self) -> str:
        """Extract page DOM/text wrapped strictly as <untrusted_external_data>."""
        with self._lock:
            if self._page is None:
                raise RuntimeError("No active browsing tab. Call browser_open first.")
            raw = self._safe_body_text()
            return wrap_untrusted_data(raw, source=self._current_url or "browser_dom")

    def perform_action(self, action: dict[str, Any]) -> dict[str, Any]:
        """Perform a browser click/fill/press/scroll inside the isolated context."""
        if self.stop_event.is_set():
            raise RuntimeError("Emergency Stop active — browser_act aborted.")
        with self._lock:
            if self._page is None:
                raise RuntimeError("No active browsing tab. Call browser_open first.")
            sub = str(action.get("sub_action", "click")).lower()
            selector = str(action.get("selector", ""))
            if sub == "click":
                self._page.click(selector, timeout=10000)
            elif sub == "fill":
                self._page.fill(selector, str(action.get("text", "")), timeout=10000)
            elif sub == "press":
                self._page.keyboard.press(str(action.get("key", "Enter")))
            elif sub == "scroll":
                delta_y = int(action.get("amount", 500))
                self._page.mouse.wheel(0, delta_y)
            else:
                raise ValueError(f"Unsupported browser sub_action: {sub!r}")
            self._current_url = str(getattr(self._page, "url", self._current_url))
            return {"ok": True, "url": self._current_url, "sub_action": sub}

    def shutdown(self) -> None:
        """Close context, browser, Playwright runtime, wipe temp dirs, and clean orphans."""
        with self._lock:
            self._close_ephemeral_context_and_wipe()
            if self._browser is not None:
                try:
                    self._browser.close()
                except Exception:
                    pass
                self._browser = None
            if self._playwright is not None:
                try:
                    self._playwright.stop()
                except Exception:
                    pass
                self._playwright = None
            self.enabled = False
            self._orphan_cleanup_fn(set())
