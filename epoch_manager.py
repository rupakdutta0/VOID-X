"""Atomic Epoch Cancellation Engine (OpenSky-Hybrid pattern) for VOID-X v4.0.

Guarantees:
- Monotonic atomic epoch_id counter guarded by a threading.Lock.
- Bumping on Emergency Stop (Ctrl+Alt+X), Esc cancellation, UI Stop button,
  or a new user command IMMEDIATELY invalidates all previous EpochTokens and
  sets the prior epoch's cancel threading.Event so mid-sleep waits, backoff
  countdowns, PowerShell loops, and Playwright actions abort in <50ms.
- Any in-flight model reply or queued action carrying a stale epoch_id is
  dropped BEFORE touching mouse/keyboard/browser.
"""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass


class EpochCancelledError(RuntimeError):
    """Raised when an operation is invalidated by a newer epoch_id."""


@dataclass(frozen=True)
class EpochToken:
    """Immutable snapshot binding an operation to a specific epoch."""

    epoch_id: int
    cancel_event: threading.Event


class EpochManager:
    """Thread-safe monotonic epoch counter with per-epoch cancel events."""

    def __init__(self, initial_epoch: int = 0) -> None:
        self._lock = threading.Lock()
        self._epoch_id: int = int(initial_epoch)
        self._active_event: threading.Event = threading.Event()
        self._last_reason: str = "init"
        self._bump_count: int = 0

    @property
    def current_id(self) -> int:
        with self._lock:
            return self._epoch_id

    @property
    def last_reason(self) -> str:
        with self._lock:
            return self._last_reason

    @property
    def bump_count(self) -> int:
        with self._lock:
            return self._bump_count

    def capture(self) -> EpochToken:
        """Capture the current active epoch token for an operation/task."""
        with self._lock:
            return EpochToken(epoch_id=self._epoch_id, cancel_event=self._active_event)

    def current_event(self) -> threading.Event:
        with self._lock:
            return self._active_event

    def bump(self, reason: str = "cancelled") -> EpochToken:
        """Atomically cancel the current epoch and begin a new clean epoch.

        Returns a fresh EpochToken representing the newly started epoch.
        """
        with self._lock:
            old_event = self._active_event
            self._epoch_id += 1
            self._bump_count += 1
            self._last_reason = str(reason or "cancelled")
            self._active_event = threading.Event()
            new_token = EpochToken(epoch_id=self._epoch_id, cancel_event=self._active_event)
        # Signal old waiters outside lock to minimize contention
        old_event.set()
        return new_token

    def is_stale(self, token: EpochToken | int | None) -> bool:
        """Return True if token belongs to a superseded/cancelled epoch."""
        if token is None:
            return False
        if isinstance(token, EpochToken):
            if token.cancel_event.is_set():
                return True
            with self._lock:
                return token.epoch_id != self._epoch_id
        with self._lock:
            return int(token) != self._epoch_id

    def assert_current(self, token: EpochToken | int | None, context: str = "") -> None:
        """Raise EpochCancelledError if token is stale or cancelled."""
        if self.is_stale(token):
            tid = token.epoch_id if isinstance(token, EpochToken) else token
            where = f" ({context})" if context else ""
            raise EpochCancelledError(
                f"Dropped stale epoch {tid} (active={self.current_id}, reason={self.last_reason}){where}."
            )

    def wait_interruptible(
        self,
        seconds: float,
        token: EpochToken | None = None,
        *,
        stop_event: threading.Event | None = None,
        slice_sec: float = 0.05,
    ) -> bool:
        """Sleep up to ``seconds`` using short deadline-preserving slices.

        Returns True if interrupted by epoch bump or stop_event, False if full
        duration completed cleanly.
        """
        deadline = time.monotonic() + max(0.0, float(seconds))
        cancel_ev = token.cancel_event if token is not None else None
        step_cap = max(0.01, min(0.25, float(slice_sec)))
        while True:
            if stop_event is not None and stop_event.is_set():
                return True
            if self.is_stale(token):
                return True
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return False
            timeout = min(remaining, step_cap)
            if cancel_ev is not None:
                if cancel_ev.wait(timeout=timeout):
                    return True
            elif stop_event is not None:
                if stop_event.wait(timeout=timeout):
                    return True
            else:
                time.sleep(timeout)
