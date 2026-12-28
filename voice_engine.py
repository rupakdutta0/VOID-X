"""Lightweight API-Based STT Pool for VOID-X (no bundled CUDA/Whisper weights).

- Records microphone audio strictly in RAM using sounddevice + scipy WAV buffer.
- Routes transcription across Cloud STT APIs (Groq, Mistral, OpenAI-compatible)
  and Localhost HTTP STT servers (LM Studio, Ollama, local Whisper server).
- Automatic failover, 401/403 key-invalid skipping, and 1-click Test endpoint.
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


def _default_stt_caller(
    provider: dict[str, Any],
    api_key: str | None,
    wav_bytes: bytes,
    prompt_hint: str,
) -> STTResponse:
    """Send in-memory WAV bytes to an OpenAI-compatible /audio/transcriptions endpoint."""
    from api_router import build_endpoint_url

    url = build_endpoint_url(str(provider.get("base_url", "")), "audio/transcriptions")
    headers: dict[str, str] = {}
    if isinstance(provider.get("custom_headers"), dict):
        for k, v in provider["custom_headers"].items():
            headers[str(k)] = str(v)
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    files = {"file": ("audio.wav", wav_bytes, "audio/wav")}
    data = {
        "model": str(provider.get("model_name", "whisper-1")),
        "prompt": prompt_hint,
    }
    timeout_sec = float(provider.get("timeout_sec", 45))
    t0 = time.perf_counter()
    try:
        with httpx.Client(timeout=timeout_sec) as client:
            resp = client.post(url, headers=headers, files=files, data=data)
        latency_ms = (time.perf_counter() - t0) * 1000.0
        if resp.status_code >= 400:
            return STTResponse(status_code=resp.status_code, error=resp.text[:300], latency_ms=latency_ms)
        try:
            text = str(resp.json().get("text", "")).strip()
        except Exception:
            text = resp.text.strip()
        return STTResponse(status_code=resp.status_code, text=text, latency_ms=latency_ms)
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
        self.sample_rate = sample_rate
        self.invalid_provider_ids: set[str] = set()
        self._recording = False
        self._stop_rec = threading.Event()
        self._chunks: list[Any] = []

    def start_recording(self) -> None:
        """Start capturing microphone PCM samples into RAM (zero disk writes)."""
        if self._recording:
            return
        import numpy as np
        import sounddevice as sd

        self._chunks = []
        self._stop_rec.clear()
        self._recording = True

        def _callback(indata: Any, frames: int, time_info: Any, status: Any) -> None:
            if self._stop_rec.is_set():
                raise sd.CallbackStop()
            self._chunks.append(indata.copy())
            if self.level_callback:
                rms = float(np.sqrt(np.mean(indata.astype("float32") ** 2)))
                self.level_callback(min(1.0, rms * 6.0))

        self._stream = sd.InputStream(
            samplerate=self.sample_rate,
            channels=1,
            dtype="int16",
            callback=_callback,
        )
        self._stream.start()

    def stop_recording(self) -> bytes:
        """Stop recording and encode captured RAM PCM samples into WAV bytes."""
        if not self._recording:
            return b""
        self._stop_rec.set()
        self._recording = False
        try:
            self._stream.stop()
            self._stream.close()
        except Exception:
            pass
        if self.level_callback:
            self.level_callback(0.0)
        if not self._chunks:
            return b""

        import numpy as np
        from scipy.io import wavfile

        audio = np.concatenate(self._chunks, axis=0)
        self._chunks.clear()
        buf = io.BytesIO()
        wavfile.write(buf, self.sample_rate, audio)
        return buf.getvalue()

    def transcribe(self, wav_bytes: bytes, stop_event: threading.Event | None = None) -> tuple[str, dict[str, Any]]:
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

        last_err = ""
        for p in providers:
            if stop_event and stop_event.is_set():
                raise RuntimeError("Emergency Stop interrupted STT transcription.")
            pid = str(p.get("id", ""))
            ref = str(p.get("api_key_ref", ""))
            api_key = self.config_store.vault.get_secret(ref) if ref else None
            resp = self.caller(p, api_key, wav_bytes, prompt_hint)
            if 200 <= resp.status_code < 300:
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
        return {
            "ok": ok,
            "status_code": resp.status_code,
            "latency_ms": round(resp.latency_ms, 1),
            "error": "" if ok else resp.error or f"HTTP {resp.status_code}",
        }
