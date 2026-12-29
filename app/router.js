// VOID-X v5.0 — 5-Tier Smart Router, Failover & 1s–64s Backoff (app/router.js)
// Extends OpenSky's providers/connections without duplicating existing chat wire logic.

const { setTimeout: delay } = require("node:timers/promises");

const TIERS = Object.freeze(["Fast", "Normal", "Moderate", "Ultra", "Max"]);
const SELECTOR_TIERS = Object.freeze(["Auto", ...TIERS]);
const RETRY_DELAYS = Object.freeze([1, 2, 4, 8, 16, 31, 64]);
const MIN_OUTPUT_TOKENS = 16384;
const MAX_OUTPUT_TOKENS = 1048576;

const PROVIDER_PRESETS = Object.freeze({
  Ollama: {
    api_protocol: "openai_compatible",
    base_url: "http://localhost:11434/v1",
    default_model: "qwen2.5vl:7b",
    requires_api_key: false,
    tier_tags: ["Fast", "Normal"],
    pools: ["vl"],
  },
  "LM Studio": {
    api_protocol: "openai_compatible",
    base_url: "http://localhost:1234/v1",
    default_model: "qwen2.5-vl-7b-instruct",
    requires_api_key: false,
    tier_tags: ["Fast", "Normal"],
    pools: ["vl"],
  },
  vLLM: {
    api_protocol: "openai_compatible",
    base_url: "http://localhost:8000/v1",
    default_model: "Qwen/Qwen2.5-VL-7B-Instruct",
    requires_api_key: false,
    tier_tags: ["Normal", "Moderate"],
    pools: ["vl"],
  },
  "NVIDIA NIM": {
    api_protocol: "openai_compatible",
    base_url: "https://integrate.api.nvidia.com/v1",
    default_model: "meta/llama-3.2-90b-vision-instruct",
    requires_api_key: true,
    tier_tags: ["Moderate", "Ultra", "Max"],
    pools: ["vl"],
  },
  Groq: {
    api_protocol: "openai_compatible",
    base_url: "https://api.groq.com/openai/v1",
    default_model: "meta-llama/llama-4-scout-17b-16e-instruct",
    default_stt_model: "whisper-large-v3-turbo",
    requires_api_key: true,
    tier_tags: ["Fast", "Normal"],
    pools: ["vl", "stt"],
  },
  OpenRouter: {
    api_protocol: "openai_compatible",
    base_url: "https://openrouter.ai/api/v1",
    default_model: "google/gemini-2.5-flash",
    requires_api_key: true,
    tier_tags: ["Fast", "Normal", "Moderate", "Ultra", "Max"],
    pools: ["vl"],
  },
  Mistral: {
    api_protocol: "openai_compatible",
    base_url: "https://api.mistral.ai/v1",
    default_model: "pixtral-12b-2409",
    default_stt_model: "voxtral-mini-latest",
    requires_api_key: true,
    tier_tags: ["Normal", "Moderate", "Ultra"],
    pools: ["vl", "stt"],
  },
  "OpenAI-compatible": {
    api_protocol: "openai_compatible",
    base_url: "https://api.openai.com/v1",
    default_model: "gpt-4o-mini",
    default_stt_model: "whisper-1",
    requires_api_key: true,
    tier_tags: ["Fast", "Normal", "Moderate", "Ultra", "Max"],
    pools: ["vl", "stt"],
  },
  "Localhost Whisper": {
    api_protocol: "openai_audio",
    base_url: "http://localhost:8000/v1",
    default_model: "whisper-1",
    default_stt_model: "whisper-1",
    requires_api_key: false,
    tier_tags: ["Fast"],
    pools: ["stt"],
  },
});

const STRIP_SUFFIXES = [
  "/chat/completions",
  "/audio/transcriptions",
  "/models",
];

function normalizeBaseUrl(rawUrl) {
  let cleaned = String(rawUrl || "").trim().replace(/\/+$/, "");
  if (!cleaned) return "";
  const lower = cleaned.toLowerCase();
  for (const suffix of STRIP_SUFFIXES) {
    if (lower.endsWith(suffix)) {
      cleaned = cleaned.slice(0, -suffix.length).replace(/\/+$/, "");
      break;
    }
  }
  try {
    const parsed = new URL(cleaned);
    if (!parsed.pathname || parsed.pathname === "/") {
      parsed.pathname = "/v1";
      return parsed.toString().replace(/\/+$/, "");
    }
  } catch {
    // Return cleaned string; caller validates.
  }
  return cleaned.replace(/\/+$/, "");
}

function buildEndpointUrl(baseUrl, endpoint) {
  const norm = normalizeBaseUrl(baseUrl);
  const ep = String(endpoint || "").trim().replace(/^\/+/, "");
  return norm ? `${norm}/${ep}` : `/${ep}`;
}

function isLocalUrl(rawUrl) {
  try {
    const host = (new URL(String(rawUrl)).hostname || "").toLowerCase();
    return ["localhost", "127.0.0.1", "::1", "0.0.0.0"].includes(host);
  } catch {
    return false;
  }
}

function isReasoningModel(modelName) {
  const tail = String(modelName || "").trim().toLowerCase().split("/").pop();
  return /^(?:o1|o3|o4|gpt-5)/.test(tail);
}

function classifyComplexity(command, screenHint = "") {
  const text = `${command || ""} ${screenHint || ""}`.toLowerCase();
  if (
    /(architect|refactor|build entire|full app|codebase|compile|multi-file|debug loop|electron-builder)/.test(
      text,
    )
  )
    return "Max";
  if (
    /(error recovery|stack trace|traceback|complex layout|devtools|fix bug|migration|deploy)/.test(
      text,
    )
  )
    return "Ultra";
  if (/(summary|summarize|table|compare|report|analyze|extract data)/.test(text))
    return "Moderate";
  if (
    String(command || "").length < 60 &&
    /(click|hotkey|open notepad|press|scroll|minimize|mute|copy|paste|volume|screenshot)/.test(
      text,
    )
  )
    return "Fast";
  return "Normal";
}

function shouldSkipModelForLocalUI(command) {
  const c = String(command || "").trim().toLowerCase();
  return /^(?:open\s+(?:desktop|downloads|documents|pictures|videos|calculator|notepad)|show\s+(?:the\s+)?numbers|hide\s+(?:the\s+)?numbers|click\s+number\s+\d+|label\s+.+)$/.test(
    c,
  );
}

function detectMaxOutputTokens(modelName, metadata = null) {
  if (metadata && typeof metadata === "object") {
    for (const key of [
      "max_output_tokens",
      "max_completion_tokens",
      "output_token_limit",
      "max_tokens",
    ]) {
      const val = metadata[key];
      if (typeof val === "number" && Number.isFinite(val) && val > 0) {
        return Math.max(MIN_OUTPUT_TOKENS, Math.min(MAX_OUTPUT_TOKENS, Math.floor(val)));
      }
    }
    const top = metadata.top_provider?.max_completion_tokens;
    if (typeof top === "number" && Number.isFinite(top) && top > 0) {
      return Math.max(MIN_OUTPUT_TOKENS, Math.min(MAX_OUTPUT_TOKENS, Math.floor(top)));
    }
  }
  const ml = String(modelName || "").toLowerCase();
  if (/(1m|gemini-2\.5|gemini-2\.0|claude-3\.7|claude-4|o3|o4|deepseek-r1)/.test(ml))
    return 65536;
  if (/(gpt-4\.1|gpt-5|sonnet|opus|qwen3|mistral-large)/.test(ml)) return 32768;
  return MIN_OUTPUT_TOKENS;
}

function adjacentTierOrder(targetTier) {
  const start = TIERS.includes(targetTier) ? TIERS.indexOf(targetTier) : 1;
  const order = [TIERS[start]];
  for (let dist = 1; dist < TIERS.length; dist++) {
    if (start - dist >= 0) order.push(TIERS[start - dist]);
    if (start + dist < TIERS.length) order.push(TIERS[start + dist]);
  }
  return order;
}

function suggestedMaxTokensFromError(errorText, current) {
  const text = String(errorText || "");
  if (
    !/(max_tokens|max_completion_tokens|maximum output|output token|less than or equal)/i.test(
      text,
    )
  )
    return null;
  const m = text.match(
    /(?:<=|at most|maximum(?: of)?|limit(?: is)?|must be less than or equal to|supports at most)\s*([1-9]\d{2,6})/i,
  );
  if (m) {
    const val = Number(m[1]);
    if (val >= 64 && val < current) return val;
  }
  for (const fallback of [8192, 4096, 2048]) {
    if (fallback < current) return fallback;
  }
  return null;
}

async function defaultOpenAICaller(provider, apiKey, messages, maxOutputTokens, signal) {
  const url = buildEndpointUrl(provider.base_url, "chat/completions");
  if (!provider.base_url) return { status: 400, error: "Base URL is empty.", latencyMs: 0 };
  const headers = {
    "Content-Type": "application/json",
    ...(provider.custom_headers || {}),
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const model = String(provider.model_name || "").trim();
  const body = { model, messages };
  if (isReasoningModel(model)) {
    body.max_completion_tokens = maxOutputTokens;
  } else {
    body.temperature = Number(provider.temperature ?? 0.1);
    body.max_tokens = maxOutputTokens;
  }

  const timeoutMs = Math.max(5000, Number(provider.timeout_sec ?? 60) * 1000);
  const sig = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);

  const t0 = performance.now();
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: sig,
    });
    const latencyMs = Math.round(performance.now() - t0);
    let data;
    try {
      data = await resp.json();
    } catch {
      data = { text: await resp.text() };
    }
    return {
      status: resp.status,
      data,
      error: resp.ok ? "" : JSON.stringify(data).slice(0, 350),
      latencyMs,
    };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - t0);
    if (signal?.aborted) throw err;
    const hint = isLocalUrl(url) ? " (is local server running?)" : "";
    return {
      status: err?.name === "TimeoutError" ? 504 : 503,
      error: String(err?.message || err) + hint,
      latencyMs,
    };
  }
}

function extractText(data) {
  const content = data?.choices?.[0]?.message?.content;
  if (Array.isArray(content))
    return content.map((p) => (typeof p === "object" ? p.text || "" : "")).join("");
  if (typeof content === "string") return content;
  return String(data?.text || "");
}

class SmartRouter {
  constructor({
    getProviders = () => [],
    getSecret = () => null,
    onStatus = () => {},
    caller = defaultOpenAICaller,
    sleep = (ms, signal) => delay(ms, undefined, { signal }),
  } = {}) {
    Object.assign(this, { getProviders, getSecret, onStatus, caller, sleep });
    this.invalidIds = new Set();
    this.activeBackoffSec = 0;
  }

  resetInvalidFlag(id) {
    this.invalidIds.delete(String(id));
  }

  getCandidates(targetTier) {
    const enabled = this.getProviders().filter(
      (p) => p && p.enabled && !this.invalidIds.has(String(p.id)) && p.status !== "invalid_key",
    );
    if (!enabled.length) return [];
    const seen = new Set();
    const out = [];
    for (const tier of adjacentTierOrder(targetTier)) {
      for (const p of enabled) {
        const pid = String(p.id);
        if (!seen.has(pid) && Array.isArray(p.tier_tags) && p.tier_tags.includes(tier)) {
          seen.add(pid);
          out.push(p);
        }
      }
    }
    for (const p of enabled) {
      const pid = String(p.id);
      if (!seen.has(pid)) {
        seen.add(pid);
        out.push(p);
      }
    }
    return out;
  }

  async routeChat({
    messages,
    command = "",
    screenHint = "",
    requestedTier = "Auto",
    signal,
  }) {
    const targetTier =
      requestedTier === "Auto" || !TIERS.includes(requestedTier)
        ? classifyComplexity(command, screenHint)
        : requestedTier;
    let backoffIdx = 0;

    for (;;) {
      signal?.throwIfAborted();
      const candidates = this.getCandidates(targetTier);
      if (!candidates.length) {
        throw Error(`No enabled valid VL providers for tier '${targetTier}'.`);
      }

      let allRateLimited = true;
      let lastError = "";
      for (const provider of candidates) {
        signal?.throwIfAborted();
        const pid = String(provider.id);
        const key = provider.api_key_ref ? this.getSecret(provider.api_key_ref) : null;
        const detected = Number(
          provider.detected_max_output_tokens || detectMaxOutputTokens(provider.model_name),
        );
        const requestedCap = Number(provider.max_output_tokens || detected);
        let maxOut = Math.max(1, Math.min(requestedCap, detected));

        this.onStatus({
          state: "calling",
          tier: targetTier,
          provider: provider.provider_name || pid,
          model: provider.model_name,
          detectedMaxOutput: detected,
          usedMaxOutput: maxOut,
          backoffSec: 0,
        });

        let resp = await this.caller(provider, key, messages, maxOut, signal);
        signal?.throwIfAborted();

        if (resp.status === 400 || resp.status === 422) {
          const retryCap = suggestedMaxTokensFromError(resp.error, maxOut);
          if (retryCap !== null) {
            maxOut = retryCap;
            resp = await this.caller(provider, key, messages, maxOut, signal);
            signal?.throwIfAborted();
          }
        }

        if (resp.status >= 200 && resp.status < 300) {
          this.activeBackoffSec = 0;
          this.invalidIds.delete(pid);
          this.onStatus({
            state: "ok",
            tier: targetTier,
            provider: provider.provider_name || pid,
            model: provider.model_name,
            detectedMaxOutput: detected,
            usedMaxOutput: maxOut,
            latencyMs: resp.latencyMs,
            backoffSec: 0,
          });
          return {
            providerId: pid,
            providerName: provider.provider_name || pid,
            modelName: provider.model_name,
            tierUsed: targetTier,
            detectedMaxOutputTokens: detected,
            maxOutputTokensUsed: maxOut,
            latencyMs: resp.latencyMs,
            content: extractText(resp.data),
            raw: resp.data,
          };
        }

        if (resp.status === 401 || resp.status === 403) {
          this.invalidIds.add(pid);
          allRateLimited = false;
          lastError = `${provider.provider_name || pid}: HTTP ${resp.status} invalid key`;
          this.onStatus({ state: "invalid_key", provider: provider.provider_name || pid, tier: targetTier });
          continue;
        }
        if (resp.status === 429) {
          lastError = `${provider.provider_name || pid}: HTTP 429`;
          continue;
        }
        allRateLimited = false;
        lastError = `${provider.provider_name || pid}: HTTP ${resp.status} ${resp.error || ""}`;
      }

      if (!this.getCandidates(targetTier).length) {
        throw Error(`All VL providers invalid or unavailable. ${lastError}`);
      }
      if (allRateLimited) {
        const waitSec = RETRY_DELAYS[Math.min(backoffIdx, RETRY_DELAYS.length - 1)];
        backoffIdx++;
        this.activeBackoffSec = waitSec;
        this.onStatus({ state: "backoff", tier: targetTier, backoffSec: waitSec });
        await this.sleep(waitSec * 1000, signal);
        continue;
      }
      throw Error(`All VL providers failed for tier '${targetTier}'. ${lastError}`);
    }
  }

  async fetchModels(provider, apiKey = null, signal) {
    const url = buildEndpointUrl(provider.base_url, "models");
    const headers = { ...(provider.custom_headers || {}) };
    const key = apiKey || (provider.api_key_ref ? this.getSecret(provider.api_key_ref) : null);
    if (key) headers.Authorization = `Bearer ${key}`;
    const resp = await fetch(url, {
      headers,
      signal: signal || AbortSignal.timeout(20000),
    });
    if (!resp.ok) throw Error(`HTTP ${resp.status} fetching ${url}`);
    const payload = await resp.json();
    const list = Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload?.models)
        ? payload.models
        : Array.isArray(payload)
          ? payload
          : [];
    return list
      .map((item) => {
        const id = typeof item === "string" ? item.trim() : String(item?.id || item?.name || "").trim();
        if (!id) return null;
        return {
          id,
          detected_max_output_tokens: detectMaxOutputTokens(id, typeof item === "object" ? item : null),
        };
      })
      .filter(Boolean);
  }

  async testConnection(provider, plainKey = null) {
    const key = plainKey || (provider.api_key_ref ? this.getSecret(provider.api_key_ref) : null);
    const detected = detectMaxOutputTokens(provider.model_name);
    const resp = await this.caller(
      provider,
      key,
      [{ role: "user", content: "Reply with OK" }],
      Math.min(detected, 64),
    );
    const ok = resp.status >= 200 && resp.status < 300;
    if (ok && provider.id) this.invalidIds.delete(String(provider.id));
    return {
      ok,
      statusCode: resp.status,
      latencyMs: resp.latencyMs,
      detectedMaxOutputTokens: detected,
      error: ok ? "" : resp.error || `HTTP ${resp.status}`,
    };
  }
}

module.exports = {
  TIERS,
  SELECTOR_TIERS,
  RETRY_DELAYS,
  PROVIDER_PRESETS,
  normalizeBaseUrl,
  buildEndpointUrl,
  isLocalUrl,
  isReasoningModel,
  classifyComplexity,
  shouldSkipModelForLocalUI,
  detectMaxOutputTokens,
  adjacentTierOrder,
  SmartRouter,
};
