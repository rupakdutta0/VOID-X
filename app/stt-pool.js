// VOID-X v5.0 — API-Based STT Failover Pool (app/stt-pool.js)
// RAM-only WAV buffers (zero disk writes). Keeps OpenSky's bundled Whisper optional.

const {
  PROVIDER_PRESETS,
  STT_DEFAULT_PRESET,
  buildEndpointUrl,
  isLocalUrl,
  safeTimeoutMs,
} = require("./router");
const { sanitizeSecrets } = require("./audit");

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

function defaultSttModelForProvider(provider) {
  const explicit = String(provider?.model_name || "").trim();
  if (explicit) return explicit;
  const lowUrl = String(provider?.base_url || "").toLowerCase();
  if (lowUrl.includes("groq.com")) return PROVIDER_PRESETS.Groq.default_stt_model;
  if (lowUrl.includes("mistral.ai")) return PROVIDER_PRESETS.Mistral.default_stt_model;
  return "whisper-1";
}

async function defaultSTTCaller(provider, apiKey, wavBuffer, promptHint, signal) {
  const rawBaseUrl = String(provider?.base_url || "").trim();
  if (!rawBaseUrl) return { status: 400, error: "STT Base URL is empty.", latencyMs: 0 };
  const url = buildEndpointUrl(rawBaseUrl, "audio/transcriptions");
  const cleanKey = typeof apiKey === "string" ? apiKey.trim() : "";
  const headers = { ...(provider.custom_headers || {}) };
  if (cleanKey) headers.Authorization = `Bearer ${cleanKey}`;

  const form = new FormData();
  form.append(
    "file",
    new Blob([wavBuffer], { type: "audio/wav" }),
    "audio.wav",
  );
  form.append("model", defaultSttModelForProvider(provider));
  const hint = String(promptHint || "").trim();
  if (hint) form.append("prompt", hint.slice(0, 400));

  const timeoutMs = safeTimeoutMs(provider.timeout_sec, 45);
  const sig = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);

  const t0 = performance.now();
  try {
    const resp = await fetch(url, { method: "POST", headers, body: form, signal: sig });
    const latencyMs = Math.round(performance.now() - t0);
    // Read body ONCE to avoid "TypeError: Body is unusable: Body has already been read"
    const rawBody = await resp.text();
    if (!resp.ok) {
      return {
        status: resp.status,
        error: sanitizeSecrets(rawBody, cleanKey ? [cleanKey] : []).slice(0, 350),
        latencyMs,
      };
    }
    let text = "";
    try {
      const json = JSON.parse(rawBody);
      text = json && typeof json === "object" ? String(json.text || "").trim() : String(json ?? "").trim();
    } catch {
      text = rawBody.trim();
    }
    return { status: resp.status, text, latencyMs };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - t0);
    if (signal?.aborted) throw err;
    const hintMsg = isLocalUrl(url) ? " (is your local Whisper server running?)" : "";
    return {
      status: err?.name === "TimeoutError" ? 504 : 503,
      error: sanitizeSecrets(String(err?.message || err), cleanKey ? [cleanKey] : []) + hintMsg,
      latencyMs,
    };
  }
}

class STTPool {
  constructor({
    getProviders = () => [],
    getSecret = () => null,
    getHint = () => "",
    onInvalidCleared = () => {},
    caller = defaultSTTCaller,
  } = {}) {
    Object.assign(this, { getProviders, getSecret, getHint, onInvalidCleared, caller });
    this.invalidIds = new Set();
  }

  resetInvalidFlag(idOrProvider) {
    if (idOrProvider && typeof idOrProvider === "object") {
      this.invalidIds.delete(String(idOrProvider.id || ""));
      if (idOrProvider.status === "invalid_key") idOrProvider.status = "ok";
      this.onInvalidCleared(String(idOrProvider.id || ""));
      return;
    }
    const id = String(idOrProvider);
    this.invalidIds.delete(id);
    for (const p of this.getProviders()) {
      if (p && String(p.id) === id && p.status === "invalid_key") p.status = "ok";
    }
    this.onInvalidCleared(id);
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
        this.resetInvalidFlag(provider);
        return {
          text: resp.text,
          providerId: pid,
          providerName: provider.provider_name || pid,
          latencyMs: resp.latencyMs,
        };
      }
      if (resp.status === 401 || resp.status === 403) {
        this.invalidIds.add(pid);
        provider.status = "invalid_key";
      }
      lastError = `${provider.provider_name || pid}: HTTP ${resp.status} ${resp.error || ""}`;
    }
    throw Error(`All STT providers failed. ${lastError}`);
  }

  async testEndpoint(provider, plainKey = null) {
    const key = plainKey || (provider.api_key_ref ? this.getSecret(provider.api_key_ref) : null);
    const resp = await this.caller(provider, key, generateSilentWav(), this.getHint());
    const ok = resp.status >= 200 && resp.status < 300;
    if (ok && provider) {
      this.resetInvalidFlag(provider);
    }
    return {
      ok,
      statusCode: resp.status,
      latencyMs: resp.latencyMs,
      error: ok ? "" : resp.error || `HTTP ${resp.status}`,
    };
  }
}

module.exports = {
  STT_DEFAULT_PRESET,
  STTPool,
  generateSilentWav,
  defaultSttModelForProvider,
};
