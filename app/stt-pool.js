// VOID-X v5.0 — API-Based STT Failover Pool (app/stt-pool.js)
// RAM-only WAV buffers (zero disk writes). Keeps OpenSky's bundled Whisper optional.

const { buildEndpointUrl, isLocalUrl } = require("./router");

function generateSilentWav(durationSec = 0.25, sampleRate = 16000) {
  const numSamples = Math.max(1, Math.floor(sampleRate * durationSec));
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

async function defaultSTTCaller(provider, apiKey, wavBuffer, promptHint, signal) {
  const url = buildEndpointUrl(provider.base_url, "audio/transcriptions");
  if (!provider.base_url) return { status: 400, error: "STT Base URL is empty.", latencyMs: 0 };
  const headers = { ...(provider.custom_headers || {}) };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const form = new FormData();
  form.append(
    "file",
    new Blob([wavBuffer], { type: "audio/wav" }),
    "audio.wav",
  );
  form.append("model", String(provider.model_name || "whisper-1").trim() || "whisper-1");
  const hint = String(promptHint || "").trim();
  if (hint) form.append("prompt", hint.slice(0, 400));

  const timeoutMs = Math.max(5000, Number(provider.timeout_sec ?? 45) * 1000);
  const sig = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);

  const t0 = performance.now();
  try {
    const resp = await fetch(url, { method: "POST", headers, body: form, signal: sig });
    const latencyMs = Math.round(performance.now() - t0);
    if (!resp.ok) {
      return { status: resp.status, error: (await resp.text()).slice(0, 350), latencyMs };
    }
    let text = "";
    try {
      const json = await resp.json();
      text = typeof json === "object" ? String(json?.text || "").trim() : String(json).trim();
    } catch {
      text = (await resp.text()).trim();
    }
    return { status: resp.status, text, latencyMs };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - t0);
    if (signal?.aborted) throw err;
    const hintMsg = isLocalUrl(url) ? " (is local Whisper server running?)" : "";
    return {
      status: err?.name === "TimeoutError" ? 504 : 503,
      error: String(err?.message || err) + hintMsg,
      latencyMs,
    };
  }
}

class STTPool {
  constructor({
    getProviders = () => [],
    getSecret = () => null,
    getHint = () => "",
    caller = defaultSTTCaller,
  } = {}) {
    Object.assign(this, { getProviders, getSecret, getHint, caller });
    this.invalidIds = new Set();
  }

  resetInvalidFlag(id) {
    this.invalidIds.delete(String(id));
  }

  hasEnabledProvider() {
    return this.getProviders().some(
      (p) => p && p.enabled && !this.invalidIds.has(String(p.id)) && p.status !== "invalid_key",
    );
  }

  async transcribe(wavBuffer, { signal } = {}) {
    if (!wavBuffer || !wavBuffer.length) return { text: "", error: "empty_audio" };
    const candidates = this.getProviders().filter(
      (p) => p && p.enabled && !this.invalidIds.has(String(p.id)) && p.status !== "invalid_key",
    );
    if (!candidates.length) {
      throw Error("No enabled valid STT providers configured.");
    }
    const hint = this.getHint();
    let lastError = "";
    for (const provider of candidates) {
      signal?.throwIfAborted();
      const pid = String(provider.id);
      const key = provider.api_key_ref ? this.getSecret(provider.api_key_ref) : null;
      const resp = await this.caller(provider, key, wavBuffer, hint, signal);
      signal?.throwIfAborted();
      if (resp.status >= 200 && resp.status < 300) {
        this.invalidIds.delete(pid);
        return {
          text: resp.text,
          providerId: pid,
          providerName: provider.provider_name || pid,
          latencyMs: resp.latencyMs,
        };
      }
      if (resp.status === 401 || resp.status === 403) {
        this.invalidIds.add(pid);
      }
      lastError = `${provider.provider_name || pid}: HTTP ${resp.status} ${resp.error || ""}`;
    }
    throw Error(`All STT providers failed. ${lastError}`);
  }

  async testEndpoint(provider, plainKey = null) {
    const key = plainKey || (provider.api_key_ref ? this.getSecret(provider.api_key_ref) : null);
    const resp = await this.caller(provider, key, generateSilentWav(), this.getHint());
    const ok = resp.status >= 200 && resp.status < 300;
    if (ok && provider.id) this.invalidIds.delete(String(provider.id));
    return {
      ok,
      statusCode: resp.status,
      latencyMs: resp.latencyMs,
      error: ok ? "" : resp.error || `HTTP ${resp.status}`,
    };
  }
}

module.exports = { STTPool, generateSilentWav };
