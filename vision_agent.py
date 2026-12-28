"""RAM-only screen capture, sensitive window auto-pause, DPI scaling & JSON parser.

Guarantees:
- Captures strictly in RAM via mss + Pillow BytesIO (zero disk writes).
- Automatically pauses capture when banking sites or password managers are active.
- Accurately scales normalized or resized screenshot coordinates to real physical
  screen pixels across Windows per-monitor DPI scaling and negative/offset
  multi-monitor coordinates.
- Strict JSON action parser enforcing ALLOWED_ACTIONS from prompts_defaults.py.
"""

from __future__ import annotations

import io
import json
import re
import sys
from dataclasses import dataclass
from typing import Any, Callable

from PIL import Image, ImageChops, ImageStat

from prompts_defaults import ALLOWED_ACTIONS

# Banking websites and password managers that trigger automatic capture pause
SENSITIVE_WINDOW_KEYWORDS: tuple[str, ...] = (
    "1password",
    "bitwarden",
    "keepass",
    "lastpass",
    "dashlane",
    "nordpass",
    "proton pass",
    "enpass",
    "windows security",
    "credential manager",
    "paypal",
    "stripe checkout",
    "netbanking",
    "online banking",
    "hdfc bank",
    "icici bank",
    "state bank of india",
    "onlinesbi",
    "axis bank",
    "kotak bank",
    "chase.com",
    "bank of america",
    "wells fargo",
    "citibank",
    "hsbc",
    "upi payment",
    "razorpay checkout",
    "enter otp",
    "two-factor authentication",
)

_FENCE_RE = re.compile(r"```(?:json)?\s*(.*?)\s*```", re.DOTALL | re.IGNORECASE)


@dataclass(frozen=True)
class MonitorGeometry:
    """Physical virtual-desktop geometry of a monitor."""

    left: int
    top: int
    width: int
    height: int
    dpi_scale: float = 1.0  # e.g., 1.0 (100%), 1.25 (125%), 1.5 (150%), 2.0 (200%)


@dataclass
class CaptureFrame:
    """In-memory screenshot frame (never written to disk)."""

    image_bytes: bytes
    mime_type: str
    captured_width: int
    captured_height: int
    monitor: MonitorGeometry
    paused: bool = False
    pause_reason: str = ""


def is_sensitive_window(title_or_url: str) -> bool:
    """Return True if the active window title or URL looks sensitive."""
    lower = (title_or_url or "").lower()
    if not lower:
        return False
    return any(kw in lower for kw in SENSITIVE_WINDOW_KEYWORDS)


def get_active_window_title() -> str:
    """Query the currently focused window title on Windows (best-effort elsewhere)."""
    if sys.platform == "win32":
        try:
            import ctypes

            user32 = ctypes.windll.user32
            hwnd = user32.GetForegroundWindow()
            if not hwnd:
                return ""
            length = user32.GetWindowTextLengthW(hwnd)
            if length <= 0:
                return ""
            buf = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(hwnd, buf, length + 1)
            return buf.value
        except Exception:
            return ""
    return ""


def get_monitor_dpi_scale(monitor_left: int = 0, monitor_top: int = 0) -> float:
    """Query Windows per-monitor DPI scaling factor (defaults to 1.0 off-Windows)."""
    if sys.platform != "win32":
        return 1.0
    try:
        import ctypes
        from ctypes import wintypes

        class POINT(ctypes.Structure):
            _fields_ = [("x", wintypes.LONG), ("y", wintypes.LONG)]

        user32 = ctypes.windll.user32
        shcore = ctypes.windll.shcore
        pt = POINT(monitor_left + 10, monitor_top + 10)
        hmon = user32.MonitorFromPoint(pt, 2)  # MONITOR_DEFAULTTONEAREST
        dpi_x = ctypes.c_uint()
        dpi_y = ctypes.c_uint()
        res = shcore.GetDpiForMonitor(hmon, 0, ctypes.byref(dpi_x), ctypes.byref(dpi_y))
        if res == 0 and dpi_x.value > 0:
            return round(dpi_x.value / 96.0, 3)
    except Exception:
        pass
    return 1.0


def scale_coordinates(
    x: float,
    y: float,
    *,
    monitor: MonitorGeometry,
    coord_space: str = "resized",
    image_width: int = 1280,
    image_height: int = 720,
    apply_dpi_scale: bool = False,
) -> tuple[int, int]:
    """Map model coordinates to real physical virtual-screen pixels.

    Handles:
    - coord_space="normalized_1000": (0..1000, 0..1000)
    - coord_space="normalized_1":    (0..1, 0..1)
    - coord_space="resized":         pixel coords inside resized RAM screenshot
    - Negative/offset multi-monitor origins (monitor.left, monitor.top)
    - Optional per-monitor DPI scaling when caller provides logical coords
    """
    if coord_space == "normalized_1000":
        rx = max(0.0, min(1000.0, float(x))) / 1000.0
        ry = max(0.0, min(1000.0, float(y))) / 1000.0
    elif coord_space == "normalized_1":
        rx = max(0.0, min(1.0, float(x)))
        ry = max(0.0, min(1.0, float(y)))
    else:
        iw = max(1, int(image_width))
        ih = max(1, int(image_height))
        rx = max(0.0, min(float(iw), float(x))) / float(iw)
        ry = max(0.0, min(float(ih), float(y))) / float(ih)

    local_x = rx * monitor.width
    local_y = ry * monitor.height
    if apply_dpi_scale and monitor.dpi_scale > 0:
        local_x *= monitor.dpi_scale
        local_y *= monitor.dpi_scale

    phys_x = int(round(monitor.left + local_x))
    phys_y = int(round(monitor.top + local_y))

    # Clamp inside target monitor bounds (supports negative left/top coordinates)
    max_x = int(round(monitor.left + (monitor.width * (monitor.dpi_scale if apply_dpi_scale else 1.0)) - 1))
    max_y = int(round(monitor.top + (monitor.height * (monitor.dpi_scale if apply_dpi_scale else 1.0)) - 1))
    phys_x = max(monitor.left, min(max_x, phys_x))
    phys_y = max(monitor.top, min(max_y, phys_y))
    return phys_x, phys_y


def compute_frame_diff_ratio(before_bytes: bytes, after_bytes: bytes) -> float:
    """Return normalized mean pixel difference [0.0, 1.0] between two RAM frames."""
    if not before_bytes or not after_bytes:
        return 0.0
    img1 = Image.open(io.BytesIO(before_bytes)).convert("RGB")
    img2 = Image.open(io.BytesIO(after_bytes)).convert("RGB")
    if img1.size != img2.size:
        img2 = img2.resize(img1.size)
    diff = ImageChops.difference(img1, img2)
    stat = ImageStat.Stat(diff)
    mean_delta = sum(stat.mean) / (len(stat.mean) * 255.0)
    return round(float(mean_delta), 5)


def parse_action_json(raw_text: str) -> dict[str, Any]:
    """Strictly parse a model response into a validated VOID-X action dict."""
    text = (raw_text or "").strip()
    if not text:
        raise ValueError("Empty model response; expected strict JSON action.")

    candidates = [text]
    for match in _FENCE_RE.finditer(text):
        candidates.insert(0, match.group(1).strip())
    # Fallback: slice outermost JSON object braces
    first_brace = text.find("{")
    last_brace = text.rfind("}")
    if first_brace != -1 and last_brace > first_brace:
        candidates.append(text[first_brace : last_brace + 1])

    parsed: Any = None
    last_err: Exception | None = None
    for cand in candidates:
        try:
            parsed = json.loads(cand)
            break
        except json.JSONDecodeError as exc:
            last_err = exc

    if not isinstance(parsed, dict):
        raise ValueError(f"Model response is not a JSON object: {last_err}")

    action = str(parsed.get("action", "")).strip()
    if action not in ALLOWED_ACTIONS:
        raise ValueError(
            f"Invalid or disallowed action {action!r}. Allowed: {sorted(ALLOWED_ACTIONS)}"
        )
    return parsed


class VisionAgent:
    """RAM-only screen capture agent with banking/password auto-pause."""

    def __init__(
        self,
        *,
        max_width_px: int = 1280,
        image_format: str = "JPEG",
        jpeg_quality: int = 82,
        active_window_fn: Callable[[], str] | None = None,
        screenshot_provider: Callable[[int], tuple[Image.Image, MonitorGeometry]] | None = None,
    ) -> None:
        self.max_width_px = max(320, int(max_width_px))
        self.image_format = image_format.upper() if image_format.upper() in ("JPEG", "WEBP", "PNG") else "JPEG"
        self.jpeg_quality = max(40, min(95, int(jpeg_quality)))
        self.active_window_fn = active_window_fn or get_active_window_title
        self.screenshot_provider = screenshot_provider or self._mss_capture

    @staticmethod
    def _mss_capture(monitor_index: int = 1) -> tuple[Image.Image, MonitorGeometry]:
        import mss

        with mss.mss() as sct:
            monitors = sct.monitors
            idx = monitor_index if 0 <= monitor_index < len(monitors) else 1
            mon = monitors[idx]
            shot = sct.grab(mon)
            img = Image.frombytes("RGB", shot.size, shot.bgra, "raw", "BGRX")
            geom = MonitorGeometry(
                left=int(mon["left"]),
                top=int(mon["top"]),
                width=int(mon["width"]),
                height=int(mon["height"]),
                dpi_scale=get_monitor_dpi_scale(int(mon["left"]), int(mon["top"])),
            )
            return img, geom

    def capture_ram(self, monitor_index: int = 1, current_url: str = "") -> CaptureFrame:
        """Capture screen strictly in RAM (returns paused=True on sensitive windows)."""
        title = self.active_window_fn() or ""
        combined = f"{title} {current_url}".strip()
        if is_sensitive_window(combined):
            return CaptureFrame(
                image_bytes=b"",
                mime_type="image/jpeg",
                captured_width=0,
                captured_height=0,
                monitor=MonitorGeometry(0, 0, 0, 0, 1.0),
                paused=True,
                pause_reason=f"Sensitive banking/password window detected: {title or current_url}",
            )

        img, geom = self.screenshot_provider(monitor_index)
        orig_w, orig_h = img.size
        if orig_w > self.max_width_px:
            ratio = self.max_width_px / float(orig_w)
            new_h = max(1, int(round(orig_h * ratio)))
            img = img.resize((self.max_width_px, new_h), Image.Resampling.LANCZOS)

        buf = io.BytesIO()
        save_kwargs: dict[str, Any] = {}
        if self.image_format in ("JPEG", "WEBP"):
            save_kwargs["quality"] = self.jpeg_quality
        img.save(buf, format=self.image_format, **save_kwargs)
        mime = f"image/{'jpeg' if self.image_format == 'JPEG' else self.image_format.lower()}"

        return CaptureFrame(
            image_bytes=buf.getvalue(),
            mime_type=mime,
            captured_width=img.size[0],
            captured_height=img.size[1],
            monitor=geom,
            paused=False,
        )

    def verify_post_action(
        self,
        before_frame: CaptureFrame,
        *,
        monitor_index: int = 1,
        current_url: str = "",
    ) -> tuple[CaptureFrame, float]:
        """Capture a fresh post-action RAM screenshot and measure visual delta."""
        after_frame = self.capture_ram(monitor_index=monitor_index, current_url=current_url)
        if before_frame.paused or after_frame.paused:
            return after_frame, 0.0
        delta = compute_frame_diff_ratio(before_frame.image_bytes, after_frame.image_bytes)
        return after_frame, delta
