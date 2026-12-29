"""5-Tier Smart Router, Max Output Token Detector, Failover & 1s-64s Backoff.

Supports:
- Tiers: Auto | Fast | Normal | Moderate | Ultra | Max
- Presets: Localhost Ollama/LM Studio/vLLM/Whisper, NVIDIA NIM, Groq,
  OpenRouter, Mistral, Custom OpenAI-Compatible
- <0.1s failover on 429/5xx/timeout/connection error
- Immediate 401/403 key-invalid marking and skip
- Live RETRY_DELAYS = [1, 2, 4, 8, 16, 31, 64] (holds at 64s) when ALL APIs 429,
  abortable instantly via Emergency Stop threading.Event
- Max output token detection (16k - 1M) defaulting to full detected limit
"""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass, field
from typing import Any, Callable

import httpx

from config_store import ConfigStore

TIERS: tuple[str, ...] = ("Fast", "Normal", "Moderate", "Ultra", "Max")
SELECTOR_TIERS: tuple[str, ...] = ("Auto",) + TIERS
RETRY_DELAYS: tuple[int, ...] = (1, 2, 4, 8, 16, 31, 64)

PROVIDER_PRESETS: dict[str, dict[str, Any]] = {
    "Localhost Ollama": {
        "api_protocol": "openai_compatible",
        "base_url": "http://localhost:11434/v1",
        "default_model": "qwen2.5vl:7b",
        "requires_api_key": False,
        "tier_tags": ["Fast", "Normal"],
        "pools": ["vl"],
    },
    "Localhost LM Studio": {
        "api_protocol": "openai_compatible",
        "base_url": "http://localhost:1234/v1",
        "default_model": "qwen2.5-vl-7b-instruct",
        "requires_api_key": False,
        "tier_tags": ["Fast", "Normal"],
        "pools": ["vl"],
    },
    "Localhost vLLM": {
        "api_protocol": "openai_compatible",
        "base_url": "http://localhost:8000/v1",
        "default_model": "Qwen/Qwen2.5-VL-7B-Instruct",
        "requires_api_key": False,
        "tier_tags": ["Normal", "Moderate"],
        "pools": ["vl"],
    },
    "NVIDIA NIM": {
        "api_protocol": "openai_compatible",
        "base_url": "https://integrate.api.nvidia.com/v1",
        "default_model": "meta/llama-3.2-90b-vision-instruct",
        "requires_api_key": True,
        "tier_tags": ["Moderate", "Ultra", "Max"],
        "pools": ["vl"],
    },
    "OpenRouter": {
        "api_protocol": "openai_compatible",
        "base_url": "https://openrouter.ai/api/v1",
        "default_model": "google/gemini-2.5-flash",
        "requires_api_key": True,
        "tier_tags": ["Fast", "Normal", "Moderate", "Ultra", "Max"],
        "pools": ["vl"],
    },
    "Groq": {
        "api_protocol": "openai_compatible",
        "base_url": "https://api.groq.com/openai/v1",
        "default_model": "meta-llama/llama-4-scout-17b-16e-instruct",
        "default_stt_model": "whisper-large-v3-turbo",
        "requires_api_key": True,
        "tier_tags": ["Fast", "Normal"],
        "pools": ["vl", "stt"],
    },
    "Mistral": {
        "api_protocol": "openai_compatible",
        "base_url": "https://api.mistral.ai/v1",
        "default_model": "pixtral-12b-2409",
        "default_stt_model": "voxtral-mini-latest",
        "requires_api_key": True,
        "tier_tags": ["Normal", "Moderate", "Ultra"],
        "pools": ["vl", "stt"],
    },
    "OpenAI": {
        "api_protocol": "openai_compatible",
        "base_url": "https://api.openai.com/v1",
        "default_model": "gpt-4o-mini",
        "default_stt_model": "whisper-1",
        "requires_api_key": True,
        "tier_tags": ["Fast", "Normal", "Moderate", "Ultra", "Max"],
        "pools": ["vl", "stt"],
    },
    "Localhost Whisper": {
        "api_protocol": "openai_audio",
        "base_url": "http://localhost:8000/v1",
        "default_model": "whisper-1",
        "default_stt_model": "whisper-1",
        "requires_api_key": False,
        "tier_tags": ["Fast"],
        "pools": ["stt"],
    },
    "Custom OpenAI-Compatible": {
        "api_protocol": "openai_compatible",
        "base_url": "https://api.example.com/v1",
        "default_model": "",
        "default_stt_model": "whisper-1",
        "requires_api_key": True,
        "tier_tags": ["Normal"],
        "pools": ["vl", "stt"],
    },
}

MIN_DETECTED_OUTPUT_TOKENS = 16384
MAX_DETECTED_OUTPUT_TOKENS = 1_048_576


class RouterError(RuntimeError):
    """Base error for API router failures."""


class RouterAbortedError(RouterError):
    """Raised when Emergency Stop interrupts routing or backoff countdown."""


class AllProvidersUnavailableError(RouterError):
    """Raised when no valid enabled providers exist for a request."""


@dataclass
class ProviderCallResponse:
    status_code: int
    data: dict[str, Any] = field(default_factory=dict)
    error: str = ""
    latency_ms: float = 0.0


@dataclass
class RouteResult:
    provider_id: str
    provider_name: str
    model_name: str
    tier_used: str
    max_output_tokens_used: int
    detected_max_output_tokens: int
    latency_ms: float
    content: str
    raw_response: dict[str, Any]


def classify_complexity(user_command: str, screen_hint: str = "") -> str:
    """Auto-classify command/screen complexity into one of the 5 tiers."""
    text = f"{user_command} {screen_hint}".lower()
    if any(k in text for k in ("architect", "refactor", "build entire", "pyinstaller", "full app", "codebase", "compile", "debug loop", "multi-file")):
        return "Max"
    if any(k in text for k in ("error recovery", "stack trace", "traceback", "complex layout", "devtools", "fix bug", "migration", "deploy")):
        return "Ultra"
    if any(k in text for k in ("summary", "summarize", "table", "compare", "report", "analyze", "extract data")):
        return "Moderate"
    if any(k in text for k in ("click", "hotkey", "open notepad", "press", "scroll", "minimize", "mute", "copy", "paste", "volume", "screenshot")):
        if len(user_command) < 60:
            return "Fast"
    return "Normal"


def detect_max_output_tokens(model_name: str, metadata: dict[str, Any] | None = None) -> int:
    """Detect model max output token limit within [16k, 1M]."""
    if metadata:
        for key in (
            "max_output_tokens",
            "max_completion_tokens",
            "output_token_limit",
            "max_tokens",
        ):
            val = metadata.get(key)
            if isinstance(val, (int, float)) and val > 0:
                return int(max(MIN_DETECTED_OUTPUT_TOKENS, min(MAX_DETECTED_OUTPUT_TOKENS, val)))
        top_provider = metadata.get("top_provider")
        if isinstance(top_provider, dict):
            mc = top_provider.get("max_completion_tokens")
            if isinstance(mc, (int, float)) and mc > 0:
                return int(max(MIN_DETECTED_OUTPUT_TOKENS, min(MAX_DETECTED_OUTPUT_TOKENS, mc)))

    ml = (model_name or "").lower()
    if any(tag in ml for tag in ("1m", "gemini-2.5", "gemini-2.0")):
        return 65536
    if any(tag in ml for tag in ("claude-3.7", "claude-4", "o3", "o4", "deepseek-r1")):
        return 65536
    if any(tag in ml for tag in ("gpt-4.1", "gpt-5", "sonnet", "opus", "qwen3", "mistral-large")):
        return 32768
    return 16384


def _adjacent_tier_order(target_tier: str) -> list[str]:
    """Return target tier first, followed by nearest adjacent tiers."""
    if target_tier not in TIERS:
        target_tier = "Normal"
    idx = TIERS.index(target_tier)
    ordered = [target_tier]
    for dist in range(1, len(TIERS)):
        if idx - dist >= 0:
            ordered.append(TIERS[idx - dist])
        if idx + dist < len(TIERS):
            ordered.append(TIERS[idx + dist])
    return ordered


_STRIP_SUFFIXES: tuple[str, ...] = (
    "/chat/completions",
    "/audio/transcriptions",
    "/models",
)


def normalize_openai_base_url(raw_url: str) -> str:
    """Normalize an OpenAI-compatible base URL for /models and /chat/completions.

    - Strips trailing slashes and accidental endpoint suffixes
      (/chat/completions, /models, /audio/transcriptions).
    - Appends /v1 automatically when only a bare host URL is entered
      (e.g. http://localhost:11434 -> http://localhost:11434/v1).
    - Preserves custom versioned paths such as /api/v1, /openai/v1, or /v4.
    """
    from urllib.parse import urlparse, urlunparse

    cleaned = (raw_url or "").strip().rstrip("/")
    if not cleaned:
        return ""
    lower = cleaned.lower()
    for suffix in _STRIP_SUFFIXES:
        if lower.endswith(suffix):
            cleaned = cleaned[: -len(suffix)].rstrip("/")
            lower = cleaned.lower()
            break

    parsed = urlparse(cleaned)
    if parsed.scheme and parsed.netloc and parsed.path in ("", "/"):
        cleaned = urlunparse(parsed._replace(path="/v1"))
    return cleaned.rstrip("/")


def build_endpoint_url(base_url: str, endpoint: str) -> str:
    """Build a clean endpoint URL (e.g. .../v1/models or .../v1/chat/completions)."""
    norm = normalize_openai_base_url(base_url)
    ep = (endpoint or "").strip().lstrip("/")
    return f"{norm}/{ep}" if norm else f"/{ep}"


def _is_reasoning_model(model_name: str) -> bool:
    ml = (model_name or "").strip().lower().split("/")[-1]
    return ml.startswith(("o1", "o3", "o4", "gpt-5"))


def _is_local_url(url: str) -> bool:
    from urllib.parse import urlparse

    try:
        host = (urlparse(url).hostname or "").lower()
    except Exception:
        host = ""
    return host in ("localhost", "127.0.0.1", "::1", "0.0.0.0")


def _is_max_tokens_error(status_code: int, error_text: str) -> bool:
    if status_code not in (400, 422):
        return False
    low = (error_text or "").lower()
    return any(
        tok in low
        for tok in ("max_tokens", "max_completion_tokens", "maximum output", "output token", "less than or equal")
    )


def _extract_suggested_max_tokens(error_text: str, current: int) -> int | None:
    import re

    patterns = (
        r"(?:<=|at most|maximum(?: of)?|limit(?: is)?|must be less than or equal to)\s*([1-9]\d{2,6})",
        r"supports at most\s*([1-9]\d{2,6})",
    )
    for pat in patterns:
        m = re.search(pat, error_text or "", re.IGNORECASE)
        if m:
            val = int(m.group(1))
            if 64 <= val < current:
                return val
    # Generic safe step-down fallback when server rejects >8192 / >4096
    for fallback in (8192, 4096, 2048):
        if fallback < current:
            return fallback
    return None


def _default_openai_caller(
    provider: dict[str, Any],
    api_key: str | None,
    messages: list[dict[str, Any]],
    max_output_tokens: int,
) -> ProviderCallResponse:
    """Default OpenAI-compatible HTTP caller using httpx with Windows-friendly errors."""
    base_url = str(provider.get("base_url", "")).strip()
    if not base_url:
        return ProviderCallResponse(status_code=400, error="Base URL is empty.")
    url = build_endpoint_url(base_url, "chat/completions")
    headers = {"Content-Type": "application/json"}
    custom_headers = provider.get("custom_headers")
    if isinstance(custom_headers, dict):
        for k, v in custom_headers.items():
            headers[str(k)] = str(v)
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    model_name = str(provider.get("model_name", "")).strip()
    body: dict[str, Any] = {
        "model": model_name,
        "messages": messages,
    }
    if _is_reasoning_model(model_name):
        body["max_completion_tokens"] = int(max_output_tokens)
    else:
        body["temperature"] = float(provider.get("temperature", 0.1))
        body["max_tokens"] = int(max_output_tokens)

    timeout_sec = float(provider.get("timeout_sec", 60))
    t0 = time.perf_counter()
    try:
        with httpx.Client(timeout=timeout_sec) as client:
            resp = client.post(url, headers=headers, json=body)
        latency_ms = (time.perf_counter() - t0) * 1000.0
        try:
            parsed = resp.json()
            data = parsed if isinstance(parsed, dict) else {"text": str(parsed)}
        except Exception:
            data = {"text": resp.text}
        return ProviderCallResponse(
            status_code=resp.status_code,
            data=data,
            error="" if resp.status_code < 400 else str(data)[:350],
            latency_ms=latency_ms,
        )
    except httpx.ConnectError as exc:
        hint = " (is your local server running?)" if _is_local_url(url) else " (check internet/URL/firewall)"
        return ProviderCallResponse(
            status_code=503,
            error=f"Connection failed{hint}: {exc}",
            latency_ms=(time.perf_counter() - t0) * 1000.0,
        )
    except httpx.TimeoutException as exc:
        return ProviderCallResponse(status_code=504, error=f"timeout: {exc}", latency_ms=(time.perf_counter() - t0) * 1000.0)
    except Exception as exc:
        return ProviderCallResponse(status_code=503, error=str(exc), latency_ms=(time.perf_counter() - t0) * 1000.0)


def _extract_content_text(data: dict[str, Any]) -> str:
    choices = data.get("choices")
    if isinstance(choices, list) and choices:
        msg = choices[0].get("message", {})
        if isinstance(msg, dict):
            content = msg.get("content", "")
            if isinstance(content, list):
                return "".join(str(p.get("text", "")) for p in content if isinstance(p, dict))
            return str(content)
    return str(data.get("text", ""))


class APIRouter:
    """5-Tier VL API router with <0.1s failover, 401/403 skip, and 1s-64s backoff."""

    def __init__(
        self,
        config_store: ConfigStore,
        caller: Callable[[dict[str, Any], str | None, list[dict[str, Any]], int], ProviderCallResponse] | None = None,
        status_callback: Callable[[dict[str, Any]], None] | None = None,
        sleep_fn: Callable[[float, threading.Event], bool] | None = None,
    ) -> None:
        self.config_store = config_store
        self.caller = caller or _default_openai_caller
        self.status_callback = status_callback
        self._sleep_fn = sleep_fn or self._interruptible_sleep
        self.invalid_provider_ids: set[str] = set()
        self.active_backoff_sec: int = 0
        self.last_route: dict[str, Any] = {}

    @staticmethod
    def _interruptible_sleep(seconds: float, stop_event: threading.Event) -> bool:
        """Sleep up to seconds; return True if interrupted by stop_event."""
        return stop_event.wait(timeout=max(0.0, seconds))

    def _emit_status(self, payload: dict[str, Any]) -> None:
        self.last_route = dict(payload)
        if self.status_callback:
            try:
                self.status_callback(payload)
            except Exception:
                pass

    def resolve_tier(self, requested_tier: str, user_command: str, screen_hint: str = "") -> str:
        if requested_tier == "Auto" or requested_tier not in TIERS:
            return classify_complexity(user_command, screen_hint)
        return requested_tier

    def get_candidates(self, target_tier: str) -> list[dict[str, Any]]:
        """Return enabled non-invalid providers sorted by exact then adjacent tiers."""
        all_providers = self.config_store.list_providers("vl")
        enabled = [
            p for p in all_providers
            if p.get("enabled", False)
            and p.get("id") not in self.invalid_provider_ids
            and p.get("status") != "invalid_key"
        ]
        if not enabled:
            return []
        ordered: list[dict[str, Any]] = []
        seen: set[str] = set()
        for tier in _adjacent_tier_order(target_tier):
            for p in enabled:
                pid = str(p.get("id", ""))
                tags = p.get("tier_tags") or []
                if pid not in seen and tier in tags:
                    seen.add(pid)
                    ordered.append(p)
        # Include any enabled provider with empty tags at the end
        for p in enabled:
            pid = str(p.get("id", ""))
            if pid not in seen:
                seen.add(pid)
                ordered.append(p)
        return ordered

    def route_chat(
        self,
        *,
        messages: list[dict[str, Any]],
        user_command: str = "",
        screen_hint: str = "",
        requested_tier: str | None = None,
        stop_event: threading.Event | None = None,
        epoch_manager: Any | None = None,
        epoch_token: Any | None = None,
    ) -> RouteResult:
        """Route a VL call with <0.1s failover, epoch guard, and abortable 1s-64s 429 backoff."""
        stop = stop_event or threading.Event()

        def _aborted() -> bool:
            return stop.is_set() or (epoch_manager is not None and epoch_manager.is_stale(epoch_token))

        req_tier = requested_tier or str(self.config_store.get("active_tier", "Auto"))
        target_tier = self.resolve_tier(req_tier, user_command, screen_hint)
        backoff_idx = 0

        while True:
            if _aborted():
                raise RouterAbortedError("Emergency Stop / Epoch bump triggered during API routing.")

            candidates = self.get_candidates(target_tier)
            if not candidates:
                raise AllProvidersUnavailableError(
                    f"No enabled valid VL providers available for tier '{target_tier}'."
                )

            all_rate_limited = True
            last_error = ""
            for provider in candidates:
                if _aborted():
                    raise RouterAbortedError("Emergency Stop / Epoch bump triggered before provider call.")

                pid = str(provider.get("id", ""))
                pname = str(provider.get("provider_name", pid))
                model = str(provider.get("model_name", ""))
                key_ref = str(provider.get("api_key_ref", ""))
                api_key = self.config_store.vault.get_secret(key_ref) if key_ref else None

                detected = int(provider.get("detected_max_output_tokens") or detect_max_output_tokens(model))
                # Defaults to full detected limit, user-adjustable within [1, detected]
                configured = int(provider.get("max_output_tokens") or detected)
                effective_max_out = max(1, min(configured, MAX_DETECTED_OUTPUT_TOKENS))

                self._emit_status(
                    {
                        "state": "calling",
                        "tier": target_tier,
                        "provider": pname,
                        "model": model,
                        "detected_max_output": detected,
                        "used_max_output": effective_max_out,
                        "backoff_sec": 0,
                    }
                )

                resp = self.caller(provider, api_key, messages, effective_max_out)
                # Auto-adapt if a model enforces a lower max_tokens cap (e.g. 4096/8192)
                if _is_max_tokens_error(resp.status_code, resp.error):
                    retry_cap = _extract_suggested_max_tokens(resp.error, effective_max_out)
                    if retry_cap is not None and not _aborted():
                        effective_max_out = retry_cap
                        resp = self.caller(provider, api_key, messages, effective_max_out)
                # OpenSky Epoch pattern: drop stale reply immediately if epoch changed mid-flight
                if _aborted():
                    raise RouterAbortedError("Stale epoch — dropped in-flight model reply.")
                if 200 <= resp.status_code < 300:
                    self.active_backoff_sec = 0
                    self.invalid_provider_ids.discard(pid)
                    self.config_store.set_provider_status("vl", pid, "ok")
                    content = _extract_content_text(resp.data)
                    self._emit_status(
                        {
                            "state": "ok",
                            "tier": target_tier,
                            "provider": pname,
                            "model": model,
                            "detected_max_output": detected,
                            "used_max_output": effective_max_out,
                            "latency_ms": round(resp.latency_ms, 1),
                            "backoff_sec": 0,
                        }
                    )
                    return RouteResult(
                        provider_id=pid,
                        provider_name=pname,
                        model_name=model,
                        tier_used=target_tier,
                        max_output_tokens_used=effective_max_out,
                        detected_max_output_tokens=detected,
                        latency_ms=resp.latency_ms,
                        content=content,
                        raw_response=resp.data,
                    )

                if resp.status_code in (401, 403):
                    # Mark key invalid immediately and skip on future calls
                    self.invalid_provider_ids.add(pid)
                    self.config_store.set_provider_status("vl", pid, "invalid_key")
                    all_rate_limited = False
                    last_error = f"{pname}: HTTP {resp.status_code} invalid key"
                    self._emit_status({"state": "invalid_key", "provider": pname, "tier": target_tier})
                    continue

                if resp.status_code == 429:
                    last_error = f"{pname}: HTTP 429 rate limited"
                    continue

                # 5xx, timeout, or transient error -> immediate <0.1s failover
                all_rate_limited = False
                last_error = f"{pname}: HTTP {resp.status_code} {resp.error}"
                continue

            if not self.get_candidates(target_tier):
                raise AllProvidersUnavailableError(
                    f"All providers became invalid or unavailable. Last error: {last_error}"
                )

            if all_rate_limited:
                delay = RETRY_DELAYS[min(backoff_idx, len(RETRY_DELAYS) - 1)]
                backoff_idx += 1
                self.active_backoff_sec = delay
                self._emit_status(
                    {
                        "state": "backoff",
                        "tier": target_tier,
                        "backoff_sec": delay,
                        "message": f"All APIs hit 429 — retrying in {delay}s",
                    }
                )
                if epoch_manager is not None and self._sleep_fn == self._interruptible_sleep:
                    interrupted = epoch_manager.wait_interruptible(
                        delay, epoch_token, stop_event=stop, slice_sec=0.05
                    )
                else:
                    interrupted = self._sleep_fn(delay, stop)
                if interrupted or _aborted():
                    self.active_backoff_sec = 0
                    raise RouterAbortedError("Emergency Stop / Epoch bump aborted 429 backoff countdown.")
                continue

            raise AllProvidersUnavailableError(
                f"All enabled providers failed for tier '{target_tier}'. Last error: {last_error}"
            )

    def reset_invalid_flag(self, provider_id: str) -> None:
        self.invalid_provider_ids.discard(provider_id)
        self.config_store.set_provider_status("vl", provider_id, "untested")

    def fetch_models(self, provider: dict[str, Any], api_key: str | None = None) -> list[dict[str, Any]]:
        """Fetch available model IDs and detected max output limits from /models."""
        url = build_endpoint_url(str(provider.get("base_url", "")), "models")
        headers = dict(provider.get("custom_headers") or {})
        if api_key is None and provider.get("api_key_ref"):
            api_key = self.config_store.vault.get_secret(str(provider["api_key_ref"]))
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        with httpx.Client(timeout=float(provider.get("timeout_sec", 20))) as client:
            resp = client.get(url, headers=headers)
            resp.raise_for_status()
            payload = resp.json()
        raw_models = []
        if isinstance(payload, dict):
            if isinstance(payload.get("data"), list):
                raw_models = payload["data"]
            elif isinstance(payload.get("models"), list):
                raw_models = payload["models"]
        elif isinstance(payload, list):
            raw_models = payload
        results: list[dict[str, Any]] = []
        for item in raw_models:
            if isinstance(item, dict):
                mid = str(item.get("id") or item.get("name") or "").strip()
                if mid:
                    results.append(
                        {
                            "id": mid,
                            "detected_max_output_tokens": detect_max_output_tokens(mid, item),
                        }
                    )
            elif isinstance(item, str) and item.strip():
                mid = item.strip()
                results.append(
                    {
                        "id": mid,
                        "detected_max_output_tokens": detect_max_output_tokens(mid, None),
                    }
                )
        return results

    def test_connection(self, provider: dict[str, Any], plain_api_key: str | None = None) -> dict[str, Any]:
        """1-click health check returning ok, status_code, latency_ms, detected_max_output_tokens."""
        api_key = plain_api_key
        if not api_key and provider.get("api_key_ref"):
            api_key = self.config_store.vault.get_secret(str(provider["api_key_ref"]))
        model = str(provider.get("model_name", "")).strip()
        detected = detect_max_output_tokens(model)
        test_msgs = [{"role": "user", "content": "Reply with OK"}]
        resp = self.caller(provider, api_key, test_msgs, min(detected, 64))
        ok = 200 <= resp.status_code < 300
        pid = str(provider.get("id", ""))
        if ok and pid:
            self.invalid_provider_ids.discard(pid)
            self.config_store.set_provider_status("vl", pid, "ok")
        return {
            "ok": ok,
            "status_code": resp.status_code,
            "latency_ms": round(resp.latency_ms, 1),
            "detected_max_output_tokens": detected,
            "error": "" if ok else resp.error or f"HTTP {resp.status_code}",
        }
