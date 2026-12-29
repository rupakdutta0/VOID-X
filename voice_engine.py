"""Lightweight API-Based STT Pool for VOID-X v4.0.1 (Windows-Hardened).

- Records microphone audio strictly in RAM using sounddevice + WAV buffer
  (with scipy wavfile primary + stdlib wave fallback so audio never breaks).
- Windows microphone auto-fallback: tries 16 kHz first, then device native
  default_samplerate (e.g. 44.1 / 48 kHz Bluetooth headsets) while preserving
  correct WAV header sample rate.
- Routes transcription across Cloud STT APIs (Groq, Mistral, OpenAI,
  OpenAI-compatible) and Localhost HTTP STT servers (local Whisper server).
- Automatic failover, 401/403 key-invalid skipping + reset_invalid_flag(),
  EpochManager abort support, and 1-click Test endpoint.
- Emits real-time audio RMS amplitude for QML Orb audio-reactive animation.
"""

from __future__ import annotations

import io
import threading
import time
import wave
from dataclasses import dataclass
from typing import Any, Callable

import httpx

from config_store import ConfigStore


@dataclass
class STTResponse:
    status_code: int
    text: str = ""
    error: str = ""
    latency_ms: float = 0.0


def _is_local_url(url: str) -> bool:
    from urllib.parse import urlparse

    try:
        host = (urlparse(url).hostname or "").lower()
    except Exception:
        host = ""
    return host in ("localhost", "127.0.0.1", "::1", "0.0.0.0")


def _default_stt_caller(
    provider: dict[str, Any],
    api_key: str | None,
    wav_bytes: bytes,
    prompt_hint: str,
) -> STTResponse:
    """Send in-memory WAV bytes to an OpenAI-compatible /audio/transcriptions endpoint."""
    from api_router import build_endpoint_url

    base_url = str(provider.get("base_url", "")).strip()
    if not base_url:
        return STTResponse(status_code=400, error="STT Base URL is empty.")

    url = build_endpoint_url(base_url, "audio/transcriptions")
    headers: dict[str, str] = {}
    if isinstance(provider.get("custom_headers"), dict):
        for k, v in provider["custom_headers"].items():
            headers[str(k)] = str(v)
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    files = {"file": ("audio.wav", wav_bytes, "audio/wav")}
    data: dict[str, str] = {
        "model": str(provider.get("model_name", "whisper-1")).strip() or "whisper-1",
    }
    clean_hint = (prompt_hint or "").strip()
    if clean_hint:
        data["prompt"] = clean_hint[:400]

    timeout_sec = float(provider.get("timeout_sec", 45))
    t0 = time.perf_counter()
    try:
        with httpx.Client(timeout=timeout_sec) as client:
            resp = client.post(url, headers=headers, files=files, data=data)
        latency_ms = (time.perf_counter() - t0) * 1000.0
        if resp.status_code >= 400:
            return STTResponse(status_code=resp.status_code, error=resp.text[:350], latency_ms=latency_ms)
        try:
            payload = resp.json()
            if isinstance(payload, dict):
                text = str(payload.get("text", "")).strip()
            else:
                text = str(payload).strip()
        except Exception:
            text = resp.text.strip()
        return STTResponse(status_code=resp.status_code, text=text, latency_ms=latency_ms)
    except httpx.ConnectError as exc:
        hint = " (is your local Whisper server running?)" if _is_local_url(url) else " (check internet/URL/firewall)"
        return STTResponse(
            status_code=503,
            error=f"Connection failed{hint}: {exc}",
            latency_ms=(time.perf_counter() - t0) * 1000.0,
        )
    except httpx.TimeoutException as exc:
        return STTResponse(status_code=504, error=f"timeout: {exc}", latency_ms=(time.perf_counter() - t0) * 1000.0)
    except Exception as exc:
        return STTResponse(status_code=503, error=str(exc), latency_ms=(time.perf_counter() - t0) * 1000.0)


def generate_silent_wav(duration_sec: float = 0.25, sample_rate: int = 16000) -> bytes:
    """Create a tiny valid in-memory WAV clip for STT endpoint health checks."""
    num_frames = max(1, int(sample_rate * duration_sec))
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(b"\x00\x00" * num_frames)
    return buf.getvalue()


def encode_pcm16_wav(pcm_array: Any, sample_rate: int) -> bytes:
    """Encode mono int16 PCM samples to WAV bytes (scipy primary, stdlib wave fallback)."""
    buf = io.BytesIO()
    try:
        from scipy.io import wavfile

        wavfile.write(buf, int(sample_rate), pcm_array)
        return buf.getvalue()
    except Exception:
        buf = io.BytesIO()
        raw = pcm_array.tobytes() if hasattr(pcm_array, "tobytes") else bytes(pcm_array)
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(int(sample_rate))
            wf.writeframes(raw)
        return buf.getvalue()


class VoiceEngine:
    """RAM-only microphone recorder + API-based STT failover pool."""

    def __init__(
        self,
        config_store: ConfigStore,
        caller: Callable[[dict[str, Any], str | None, bytes, str], STTResponse] | None = None,
        level_callback: Callable[[float], None] | None = None,
        sample_rate: int = 16000,
    ) -> None:
        self.config_store = config_store
        self.caller = caller or _default_stt_caller
        self.level_callback = level_callback
        self.sample_rate = int(sample_rate)
        self._active_sample_rate = int(sample_rate)
        self.invalid_provider_ids: set[str] = set()
        self._lock = threading.Lock()
        self._recording = False
        self._stop_rec = threading.Event()
        self._stream: Any | None = None
        self._chunks: list[Any] = []

    def reset_invalid_flag(self, provider_id: str) -> None:
        """Clear invalid_key flag after a user updates an API key."""
        self.invalid_provider_ids.discard(provider_id)
        self.config_store.set_provider_status("stt", provider_id, "untested")

    def has_enabled_provider(self) -> bool:
        """Return True if at least one enabled non-invalid STT provider exists."""
        return any(
            p.get("enabled", False)
            and p.get("id") not in self.invalid_provider_ids
            and p.get("status") != "invalid_key"
            for p in self.config_store.list_providers("stt")
        )

    def start_recording(self) -> None:
        """Start capturing microphone PCM samples into RAM (zero disk writes)."""
        with self._lock:
            if self._recording:
                return
            try:
                import numpy as np
                import sounddevice as sd
            except OSError as exc:
                raise RuntimeError(
                    f"Audio driver (PortAudio) could not be loaded: {exc}. "
                    "Please make sure sounddevice/PortAudio DLLs are bundled."
                ) from exc

            self._chunks = []
            self._stop_rec.clear()

            def _callback(indata: Any, frames: int, time_info: Any, status: Any) -> None:
                if self._stop_rec.is_set():
                    raise sd.CallbackStop()
                self._chunks.append(indata.copy())
                cb = self.level_callback
                if cb:
                    try:
                        rms = float(np.sqrt(np.mean(indata.astype("float32") ** 2)))
                        cb(min(1.0, rms * 6.0))
                    except Exception:
                        pass

            # Try preferred sample rate (16 kHz) first; fall back to device native rate
            # for Windows Bluetooth headsets / USB mics that reject 16 kHz.
            rates_to_try: list[int] = [self.sample_rate]
            try:
                dev = sd.query_devices(kind="input")
                default_sr = int(round(float(dev.get("default_samplerate", 0) or 0)))
                if default_sr > 0 and default_sr not in rates_to_try:
                    rates_to_try.append(default_sr)
            except Exception as exc:
                raise RuntimeError(
                    "No working microphone detected. Check Windows Settings -> Privacy -> Microphone "
                    f"and ensure a mic is connected. ({exc})"
                ) from exc

            last_exc: Exception | None = None
            stream = None
            chosen_rate = self.sample_rate
            for sr in rates_to_try:
                try:
                    stream = sd.InputStream(
                        samplerate=sr,
                        channels=1,
                        dtype="int16",
                        callback=_callback,
                    )
                    stream.start()
                    chosen_rate = sr
                    break
                except Exception as exc:
                    last_exc = exc
                    if stream is not None:
                        try:
                            stream.close()
                        except Exception:
                            pass
                        stream = None

            if stream is None:
                raise RuntimeError(
                    "Could not start microphone recording. Check Windows Settings -> Privacy -> Microphone "
                    f"and verify the mic is not in exclusive use. ({last_exc})"
                )

            self._stream = stream
            self._active_sample_rate = chosen_rate
            self._recording = True

    def stop_recording(self) -> bytes:
        """Stop recording and encode captured RAM PCM samples into WAV bytes."""
        with self._lock:
            if not self._recording:
                return b""
            self._stop_rec.set()
            self._recording = False
            stream = self._stream
            self._stream = None
            chunks = list(self._chunks)
            self._chunks.clear()
            sample_rate = self._active_sample_rate

        if stream is not None:
            try:
                stream.stop()
            except Exception:
                pass
            try:
                stream.close()
            except Exception:
                pass

        if self.level_callback:
            try:
                self.level_callback(0.0)
            except Exception:
                pass

        if not chunks:
            return b""

        import numpy as np

        audio = np.concatenate(chunks, axis=0)
        return encode_pcm16_wav(audio, sample_rate)

    def transcribe(
        self,
        wav_bytes: bytes,
        stop_event: threading.Event | None = None,
        *,
        epoch_manager: Any | None = None,
        epoch_token: Any | None = None,
    ) -> tuple[str, dict[str, Any]]:
        """Transcribe RAM WAV bytes across enabled STT providers with failover."""
        if not wav_bytes:
            return "", {"error": "empty_audio"}
        prompt_hint = self.config_store.get_stt_hint()
        providers = [
            p for p in self.config_store.list_providers("stt")
            if p.get("enabled", False)
            and p.get("id") not in self.invalid_provider_ids
            and p.get("status") != "invalid_key"
        ]
        if not providers:
            raise RuntimeError("No enabled valid STT providers configured.")

        def _aborted() -> bool:
            return bool(
                (stop_event and stop_event.is_set())
                or (epoch_manager is not None and epoch_manager.is_stale(epoch_token))
            )

        last_err = ""
        for p in providers:
            if _aborted():
                raise RuntimeError("Emergency Stop / Epoch bump interrupted STT transcription.")
            pid = str(p.get("id", ""))
            ref = str(p.get("api_key_ref", ""))
            api_key = self.config_store.vault.get_secret(ref) if ref else None
            resp = self.caller(p, api_key, wav_bytes, prompt_hint)
            if _aborted():
                raise RuntimeError("Emergency Stop / Epoch bump discarded stale STT reply.")
            if 200 <= resp.status_code < 300:
                self.invalid_provider_ids.discard(pid)
                self.config_store.set_provider_status("stt", pid, "ok")
                return resp.text, {
                    "provider_id": pid,
                    "provider_name": p.get("provider_name", pid),
                    "latency_ms": round(resp.latency_ms, 1),
                }
            if resp.status_code in (401, 403):
                self.invalid_provider_ids.add(pid)
                self.config_store.set_provider_status("stt", pid, "invalid_key")
            last_err = f"{p.get('provider_name', pid)}: HTTP {resp.status_code} {resp.error}"
        raise RuntimeError(f"All STT providers failed. Last error: {last_err}")

    def test_endpoint(self, provider: dict[str, Any], plain_api_key: str | None = None) -> dict[str, Any]:
        """1-click STT health check returning ok, status_code, latency_ms, error."""
        api_key = plain_api_key
        if not api_key and provider.get("api_key_ref"):
            api_key = self.config_store.vault.get_secret(str(provider["api_key_ref"]))
        sample = generate_silent_wav()
        resp = self.caller(provider, api_key, sample, self.config_store.get_stt_hint())
        ok = 200 <= resp.status_code < 300
        pid = str(provider.get("id", ""))
        if ok and pid:
            self.invalid_provider_ids.discard(pid)
            self.config_store.set_provider_status("stt", pid, "ok")
        return {
            "ok": ok,
            "status_code": resp.status_code,
            "latency_ms": round(resp.latency_ms, 1),
            "error": "" if ok else resp.error or f"HTTP {resp.status_code}",
        }
