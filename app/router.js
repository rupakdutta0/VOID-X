// VOID-X v5.0 — 5-Tier Smart Router, Failover & 1s–64s Backoff (app/router.js)
// Extends OpenSky's providers/connections without duplicating existing chat wire logic.

const { setTimeout: delay } = require("node:timers/promises");

const TIERS = Object.freeze(["Fast", "Normal", "Moderate", "Ultra", "Max"]);
const SELECTOR_TIERS = Object.freeze(["Auto", ...TIERS]);
const THINKING_LEVELS = Object.freeze([
  "off",
  "auto",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
const RETRY_DELAYS = Object.freeze([1, 2, 4, 8, 16, 31, 64]);
const MIN_OUTPUT_TOKENS = 16384;
const MAX_OUTPUT_TOKENS = 1048576;

function normalizeThinkingDepth(value) {
  const clean = String(value ?? "")
    .trim()
    .toLowerCase();
  return THINKING_LEVELS.includes(clean) ? clean : "auto";
}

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

const STT_DEFAULT_PRESET = "Groq";

function isLocalUrl(rawUrl) {
  try {
    const host = (new URL(String(rawUrl)).hostname || "")
      .toLowerCase()
      .replace(/^\[|\]$/g, "");
    return ["localhost", "127.0.0.1", "::1", "0.0.0.0"].includes(host);
  } catch {
    return false;
  }
}

function safeTimeoutMs(value, fallbackSec = 60, minMs = 5000) {
  const sec = Number(value);
  const validSec = value !== "" && value != null && Number.isFinite(sec) && sec > 0 ? sec : fallbackSec;
  return Math.max(minMs, Math.round(validSec * 1000));
}

function isReasoningModel(modelName) {
  const tail = String(modelName || "").trim().toLowerCase().split("/").pop();
  return /^(?:o1|o3|o4|gpt-5)(?:$|[.\-_:])/.test(tail);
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
  const c = String(command || "")
    .trim()
    .toLowerCase()
    .replace(/^(?:(?:please|plz|kindly|could you|can you|would you)\s+)+/i, "")
    .replace(/[.!?]+$/, "")
    .trim();
  return /^(?:open\s+(?:desktop|downloads|documents|pictures|videos|calculator|notepad)|show\s+(?:the\s+)?numbers|hide\s+(?:the\s+)?numbers|click\s+number\s+\d+|label\s+.+|scroll\s+(?:up|down)|next\s+tab|prev(?:ious)?\s+tab|new\s+tab|close\s+tab|zoom\s+(?:in|out)|go\s+(?:back|forward)|reload|refresh|undo|find)$/.test(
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
    !/(max_tokens|max_completion_tokens|maximum output|output token|less than or equal|range of|between \d+ and \d+)/i.test(
      text,
    )
  )
    return null;
  const m =
    text.match(
      /(?:<=|at most|maximum(?: of)?|limit(?: is)?|must be less than or equal to|supports at most)\s*([1-9]\d{2,6})/i,
    ) ||
    text.match(/range\s+(?:of\s+)?[\[(]\s*\d+\s*,\s*([1-9]\d{2,6})\s*[\])]/i) ||
    text.match(/between\s+\d+\s+and\s+([1-9]\d{2,6})/i);
  if (m) {
    const val = Number(m[1]);
    if (val >= 64 && val < current) return val;
  }
  for (const fallback of [8192, 4096, 2048]) {
    if (fallback < current) return fallback;
  }
  return null;
}

function shouldSwitchToMaxCompletionTokens(errorText) {
  const text = String(errorText || "");
  return /max_completion_tokens/i.test(text) && /unsupported|not supported|instead/i.test(text);
}

function shouldDropTemperature(errorText) {
  const text = String(errorText || "");
  return /temperature/i.test(text) && /unsupported|not supported|only the default|does not support/i.test(text);
}

function shouldDropReasoning(errorText) {
  const text = String(errorText || "");
  return (
    /(reasoning_effort|reasoning|thinking)/i.test(text) &&
    /(unsupported|not supported|unknown|unrecognized|invalid|extra|does not support|must be one of|allowed values|unexpected)/i.test(
      text,
    )
  );
}

function buildAuthHeaders(customHeaders, cleanKey) {
  const headers = {};
  if (customHeaders && typeof customHeaders === "object") {
    for (const [k, v] of Object.entries(customHeaders)) {
      if (cleanKey && k.toLowerCase() === "authorization") continue;
      headers[k] = v;
    }
  }
  if (cleanKey) headers.Authorization = `Bearer ${cleanKey}`;
  return headers;
}

async function defaultOpenAICaller(
  provider,
  apiKey,
  messages,
  maxOutputTokens,
  signal,
  options = {},
) {
  const rawBaseUrl = String(provider?.base_url || "").trim();
  if (!rawBaseUrl) return { status: 400, error: "Base URL is empty.", latencyMs: 0 };
  const model = String(provider?.model_name || "").trim();
  if (!model) return { status: 400, error: "Model name is empty.", latencyMs: 0 };

  const url = buildEndpointUrl(rawBaseUrl, "chat/completions");
  const cleanKey = typeof apiKey === "string" ? apiKey.trim() : "";
  const headers = {
    "Content-Type": "application/json",
    ...buildAuthHeaders(provider.custom_headers, cleanKey),
  };

  const useCompletionTokens =
    options.useCompletionTokens ?? isReasoningModel(model);
  const omitTemperature = options.omitTemperature ?? useCompletionTokens;
  const depth = options.omitReasoning
    ? "auto"
    : normalizeThinkingDepth(options.thinkingDepth);

  const body = { model, messages };
  if (useCompletionTokens) {
    body.max_completion_tokens = maxOutputTokens;
  } else {
    body.max_tokens = maxOutputTokens;
  }
  if (!omitTemperature) {
    const rawTemp = provider.temperature;
    const parsedTemp = rawTemp !== "" && rawTemp != null ? Number(rawTemp) : 0.1;
    body.temperature = Number.isFinite(parsedTemp) ? parsedTemp : 0.1;
  }
  if (depth === "off") {
    body.reasoning_effort = "none";
  } else if (depth !== "auto") {
    body.reasoning_effort = depth;
  }

  const timeoutMs = safeTimeoutMs(provider.timeout_sec, 60);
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
    // Read body ONCE so non-JSON responses never throw "Body has already been read".
    const rawBody = await resp.text();
    let data;
    try {
      data = JSON.parse(rawBody);
    } catch {
      data = { text: rawBody };
    }
    const errText = resp.ok
      ? ""
      : require("./audit")
          .sanitizeSecrets(rawBody || JSON.stringify(data), cleanKey ? [cleanKey] : [])
          .slice(0, 350);
    return {
      status: resp.status,
      data,
      error: errText,
      latencyMs,
    };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - t0);
    if (signal?.aborted) throw err;
    const hint = isLocalUrl(url) ? " (is your local server running?)" : "";
    return {
      status: err?.name === "TimeoutError" ? 504 : 503,
      error:
        require("./audit").sanitizeSecrets(
          String(err?.message || err),
          cleanKey ? [cleanKey] : [],
        ) + hint,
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
    onInvalidCleared = () => {},
    caller = defaultOpenAICaller,
    sleep = (ms, signal) => delay(ms, undefined, { signal }),
  } = {}) {
    Object.assign(this, {
      getProviders,
      getSecret,
      onStatus,
      onInvalidCleared,
      caller,
      sleep,
    });
    this.invalidIds = new Set();
    this.activeBackoffSec = 0;
  }

  resetInvalidFlag(idOrProvider) {
    if (idOrProvider && typeof idOrProvider === "object") {
      const id = String(idOrProvider.id || "");
      this.invalidIds.delete(id);
      if (idOrProvider.status === "invalid_key") idOrProvider.status = "ok";
      this.onInvalidCleared(id);
      return;
    }
    const id = String(idOrProvider);
    this.invalidIds.delete(id);
    for (const p of this.getProviders()) {
      if (p && String(p.id) === id && p.status === "invalid_key") p.status = "ok";
    }
    this.onInvalidCleared(id);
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

  async _callWithCompatRetries(
    provider,
    key,
    messages,
    initialMaxOut,
    signal,
    thinkingDepth = "auto",
  ) {
    let maxOut = initialMaxOut;
    let useCompletionTokens = isReasoningModel(provider.model_name);
    let omitTemperature = useCompletionTokens;
    let depth = normalizeThinkingDepth(thinkingDepth);
    let omitReasoning = depth === "auto";
    let resp = await this.caller(provider, key, messages, maxOut, signal, {
      useCompletionTokens,
      omitTemperature,
      thinkingDepth: depth,
      omitReasoning,
    });
    signal?.throwIfAborted();

    for (let attempt = 0; attempt < 5 && (resp.status === 400 || resp.status === 422); attempt++) {
      let changed = false;
      if (!useCompletionTokens && shouldSwitchToMaxCompletionTokens(resp.error)) {
        useCompletionTokens = true;
        omitTemperature = true;
        changed = true;
      } else if (!omitTemperature && shouldDropTemperature(resp.error)) {
        omitTemperature = true;
        changed = true;
      } else if (!omitReasoning && shouldDropReasoning(resp.error)) {
        if (depth === "max" || depth === "xhigh") {
          depth = "high";
        } else {
          omitReasoning = true;
        }
        changed = true;
      } else {
        const retryCap = suggestedMaxTokensFromError(resp.error, maxOut);
        if (retryCap !== null) {
          maxOut = retryCap;
          changed = true;
        }
      }
      if (!changed) break;
      resp = await this.caller(provider, key, messages, maxOut, signal, {
        useCompletionTokens,
        omitTemperature,
        thinkingDepth: depth,
        omitReasoning,
      });
      signal?.throwIfAborted();
    }
    return { resp, maxOut, thinkingDepthUsed: omitReasoning ? "auto" : depth };
  }

  async routeChat({
    messages,
    command = "",
    screenHint = "",
    requestedTier = "Auto",
    thinkingDepth = "auto",
    signal,
  }) {
    const targetTier =
      requestedTier === "Auto" || !TIERS.includes(requestedTier)
        ? classifyComplexity(command, screenHint)
        : requestedTier;
    const requestedDepth = normalizeThinkingDepth(thinkingDepth);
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
          thinkingDepth: requestedDepth,
          provider: provider.provider_name || pid,
          model: provider.model_name,
          detectedMaxOutput: detected,
          usedMaxOutput: maxOut,
          backoffSec: 0,
        });

        const {
          resp,
          maxOut: usedMaxOut,
          thinkingDepthUsed,
        } = await this._callWithCompatRetries(
          provider,
          key,
          messages,
          maxOut,
          signal,
          requestedDepth,
        );
        maxOut = usedMaxOut;

        if (resp.status >= 200 && resp.status < 300) {
          this.activeBackoffSec = 0;
          this.resetInvalidFlag(provider);
          this.onStatus({
            state: "ok",
            tier: targetTier,
            thinkingDepth: thinkingDepthUsed,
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
            thinkingDepthUsed,
            detectedMaxOutputTokens: detected,
            maxOutputTokensUsed: maxOut,
            latencyMs: resp.latencyMs,
            content: extractText(resp.data),
            raw: resp.data,
          };
        }

        if (resp.status === 401 || resp.status === 403) {
          this.invalidIds.add(pid);
          provider.status = "invalid_key";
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
    const rawBaseUrl = String(provider?.base_url || "").trim();
    if (!rawBaseUrl) throw Error("Base URL is empty.");
    const url = buildEndpointUrl(rawBaseUrl, "models");
    const rawKey = apiKey || (provider.api_key_ref ? this.getSecret(provider.api_key_ref) : null);
    const key = typeof rawKey === "string" ? rawKey.trim() : "";
    const headers = buildAuthHeaders(provider.custom_headers, key);
    let resp;
    try {
      resp = await fetch(url, {
        headers,
        signal: signal || AbortSignal.timeout(safeTimeoutMs(provider.timeout_sec, 20)),
      });
    } catch (err) {
      const hint = isLocalUrl(url) ? " (is your local server running?)" : "";
      throw Error(String(err?.message || err) + hint);
    }
    const rawBody = await resp.text();
    if (!resp.ok) {
      const snippet = require("./audit").sanitizeSecrets(rawBody, key ? [key] : []).slice(0, 200);
      throw Error(`HTTP ${resp.status} fetching ${url}${snippet ? `: ${snippet}` : ""}`);
    }
    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      throw Error(`Non-JSON response from ${url}`);
    }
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
    const testCap = isReasoningModel(provider.model_name)
      ? Math.min(detected, 256)
      : Math.min(detected, 64);
    const { resp } = await this._callWithCompatRetries(
      provider,
      key,
      [{ role: "user", content: "Reply with OK" }],
      testCap,
      undefined,
    );
    const ok = resp.status >= 200 && resp.status < 300;
    if (ok && provider) this.resetInvalidFlag(provider);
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
  THINKING_LEVELS,
  RETRY_DELAYS,
  PROVIDER_PRESETS,
  STT_DEFAULT_PRESET,
  normalizeBaseUrl,
  buildEndpointUrl,
  isLocalUrl,
  safeTimeoutMs,
  isReasoningModel,
  normalizeThinkingDepth,
  shouldDropReasoning,
  classifyComplexity,
  shouldSkipModelForLocalUI,
  detectMaxOutputTokens,
  suggestedMaxTokensFromError,
  adjacentTierOrder,
  SmartRouter,
};
