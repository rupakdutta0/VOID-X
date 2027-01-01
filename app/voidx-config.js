// VOID-X v6.0.2 — Atomic Non-Secret Configuration Store (app/voidx-config.js)
// Never stores plain-text API keys, passwords, or tokens — only safeStorage reference names.

const fs = require("node:fs");
const path = require("node:path");
const {
  APP_VERSION,
  MAX_MASTER_PROMPT_CHARS,
  FACTORY_DEFAULT_MASTER_PROMPT,
  FACTORY_DEFAULT_STT_HINT,
} = require("./prompts-defaults");
const {
  SELECTOR_TIERS,
  THINKING_LEVELS,
  normalizeThinkingDepth,
  PROVIDER_PRESETS,
  normalizeBaseUrl,
  detectMaxOutputTokens,
  safeTimeoutMs,
} = require("./router");
const { validateWorkflowDef } = require("./voidx-workflows");

function makeId(prefix = "prov") {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function defaultConfig() {
  return {
    version: APP_VERSION,
    selectedTier: "Auto",
    thinkingDepth: "auto",
    webSearchEnabled: false,
    vlProviders: [],
    sttProviders: [],
    masterPrompt: "",
    sttHint: "",
    savedWorkflows: [],
    allowedDomains: [],
  };
}

function stripForbiddenSecrets(obj) {
  if (!obj || typeof obj !== "object") return obj;
  const copy = { ...obj };
  delete copy.apiKey;
  delete copy.api_key;
  delete copy.plainKey;
  delete copy.secret;
  delete copy.password;
  delete copy.token;
  return copy;
}

function normalizeProvider(raw, pool = "vl") {
  const clean = stripForbiddenSecrets(raw);
  const presetName =
    clean.preset && PROVIDER_PRESETS[clean.preset]
      ? clean.preset
      : pool === "stt"
        ? "Groq"
        : "OpenAI-compatible";
  const preset = PROVIDER_PRESETS[presetName] || {};
  const modelName = String(
    clean.model_name ??
      clean.model ??
      (pool === "stt" ? preset.default_stt_model || "whisper-1" : preset.default_model || ""),
  ).trim();
  const baseUrl = normalizeBaseUrl(clean.base_url || preset.base_url || "");
  const detectedMax = detectMaxOutputTokens(modelName, {
    max_output_tokens: clean.detected_max_output_tokens,
  });
  const requestedMax = Number(clean.max_output_tokens || detectedMax);
  const tierTags = Array.isArray(clean.tier_tags) && clean.tier_tags.length
    ? clean.tier_tags.filter((t) =>
        ["Fast", "Normal", "Moderate", "Ultra", "Max"].includes(t),
      )
    : [...(preset.tier_tags || ["Normal"])];

  return {
    id: String(clean.id || makeId(pool)),
    preset: presetName,
    provider_name: String(clean.provider_name || presetName).trim().slice(0, 64),
    base_url: baseUrl,
    model_name: modelName,
    api_key_ref: clean.api_key_ref ? String(clean.api_key_ref) : null,
    tier_tags: tierTags.length ? tierTags : ["Normal"],
    max_output_tokens: Number.isFinite(requestedMax) && requestedMax > 0
      ? Math.floor(requestedMax)
      : detectedMax,
    detected_max_output_tokens: detectedMax,
    timeout_sec: Math.round(safeTimeoutMs(clean.timeout_sec, pool === "stt" ? 45 : 60) / 1000),
    temperature:
      clean.temperature !== "" && clean.temperature != null && Number.isFinite(Number(clean.temperature))
        ? Number(clean.temperature)
        : 0.1,
    enabled: clean.enabled !== false,
    status: clean.status === "invalid_key" ? "invalid_key" : "ok",
    last_latency_ms:
      typeof clean.last_latency_ms === "number" ? clean.last_latency_ms : null,
  };
}

class VoidXConfigStore {
  constructor({ filePath, secretVault } = {}) {
    this.filePath =
      filePath || path.join(process.cwd(), "voidx-config.json");
    this.secretVault = secretVault || null;
    this.data = this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.filePath)) return defaultConfig();
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      return {
        ...defaultConfig(),
        selectedTier: SELECTOR_TIERS.includes(raw.selectedTier)
          ? raw.selectedTier
          : "Auto",
        thinkingDepth: normalizeThinkingDepth(raw.thinkingDepth),
        webSearchEnabled: Boolean(raw.webSearchEnabled),
        vlProviders: Array.isArray(raw.vlProviders)
          ? raw.vlProviders.map((p) => normalizeProvider(p, "vl"))
          : [],
        sttProviders: Array.isArray(raw.sttProviders)
          ? raw.sttProviders.map((p) => normalizeProvider(p, "stt"))
          : [],
        masterPrompt:
          typeof raw.masterPrompt === "string"
            ? raw.masterPrompt.slice(0, MAX_MASTER_PROMPT_CHARS)
            : "",
        sttHint:
          typeof raw.sttHint === "string" ? raw.sttHint.slice(0, 1200) : "",
        savedWorkflows: Array.isArray(raw.savedWorkflows)
          ? raw.savedWorkflows.filter((w) => {
              try {
                validateWorkflowDef(w);
                return true;
              } catch {
                return false;
              }
            })
          : [],
        allowedDomains: Array.isArray(raw.allowedDomains)
          ? raw.allowedDomains.map((d) => String(d || "").trim().toLowerCase()).filter(Boolean)
          : [],
      };
    } catch {
      return defaultConfig();
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const sanitized = {
      ...this.data,
      version: APP_VERSION,
      thinkingDepth: normalizeThinkingDepth(this.data.thinkingDepth),
      vlProviders: this.data.vlProviders.map((p) => stripForbiddenSecrets(p)),
      sttProviders: this.data.sttProviders.map((p) => stripForbiddenSecrets(p)),
    };
    const tmp = this.filePath + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(sanitized, null, 2), "utf8");
    fs.renameSync(tmp, this.filePath);
    return this.data;
  }

  setWebSearchEnabled(enabled) {
    this.data.webSearchEnabled = Boolean(enabled);
    this.save();
    return this.data.webSearchEnabled;
  }

  setThinkingDepth(depth) {
    const clean = String(depth ?? "")
      .trim()
      .toLowerCase();
    if (!THINKING_LEVELS.includes(clean)) {
      throw Error(`Invalid thinking depth '${depth}'.`);
    }
    this.data.thinkingDepth = clean;
    this.save();
    return clean;
  }

  getActiveMasterPrompt() {
    const custom = String(this.data.masterPrompt || "").trim();
    return custom || FACTORY_DEFAULT_MASTER_PROMPT;
  }

  getActiveSttHint() {
    const custom = String(this.data.sttHint || "").trim();
    return custom || FACTORY_DEFAULT_STT_HINT;
  }

  setSelectedTier(tier) {
    if (!SELECTOR_TIERS.includes(tier)) {
      throw Error(`Invalid tier '${tier}'.`);
    }
    this.data.selectedTier = tier;
    this.save();
    return tier;
  }

  upsertProvider(pool, rawProvider, plainApiKey = "") {
    const listKey = pool === "stt" ? "sttProviders" : "vlProviders";
    const list = this.data[listKey];
    const clean = normalizeProvider(rawProvider, pool);
    if (!clean.base_url) throw Error("Base URL is required.");
    if (!clean.model_name) throw Error("Model name is required.");

    const trimmedKey = String(plainApiKey || "").trim();
    if (trimmedKey) {
      if (!this.secretVault) {
        throw Error("Encrypted SecretVault is not initialized.");
      }
      clean.api_key_ref = this.secretVault.put(`${pool}-${clean.id}`, trimmedKey);
      clean.status = "ok";
    } else if (rawProvider?.id) {
      const existing = list.find((p) => p.id === rawProvider.id);
      if (existing && !clean.api_key_ref) {
        clean.api_key_ref = existing.api_key_ref;
      }
    }

    const idx = list.findIndex((p) => p.id === clean.id);
    if (idx >= 0) list[idx] = clean;
    else list.push(clean);
    this.save();
    return clean;
  }

  removeProvider(pool, id) {
    const listKey = pool === "stt" ? "sttProviders" : "vlProviders";
    const list = this.data[listKey];
    const idx = list.findIndex((p) => p.id === id);
    if (idx < 0) return false;
    const [removed] = list.splice(idx, 1);
    if (removed?.api_key_ref && this.secretVault) {
      this.secretVault.delete(removed.api_key_ref);
    }
    this.save();
    return true;
  }

  toggleProvider(pool, id, enabled) {
    const listKey = pool === "stt" ? "sttProviders" : "vlProviders";
    const item = this.data[listKey].find((p) => p.id === id);
    if (!item) return null;
    item.enabled = Boolean(enabled);
    if (item.enabled && item.status === "invalid_key") item.status = "ok";
    this.save();
    return item;
  }

  setMasterPrompt(text) {
    this.data.masterPrompt = String(text ?? "").slice(0, MAX_MASTER_PROMPT_CHARS);
    this.save();
    return this.data.masterPrompt;
  }

  resetMasterPrompt() {
    this.data.masterPrompt = "";
    this.save();
    return FACTORY_DEFAULT_MASTER_PROMPT;
  }

  setSttHint(text) {
    this.data.sttHint = String(text ?? "").slice(0, 1200);
    this.save();
    return this.data.sttHint;
  }

  resetSttHint() {
    this.data.sttHint = "";
    this.save();
    return FACTORY_DEFAULT_STT_HINT;
  }

  saveWorkflow(rawWorkflow) {
    const clean = validateWorkflowDef(rawWorkflow);
    const idx = this.data.savedWorkflows.findIndex((w) => w.id === clean.id);
    if (idx >= 0) this.data.savedWorkflows[idx] = clean;
    else this.data.savedWorkflows.push(clean);
    this.save();
    return clean;
  }

  deleteWorkflow(id) {
    const idx = this.data.savedWorkflows.findIndex((w) => w.id === id);
    if (idx < 0) return false;
    this.data.savedWorkflows.splice(idx, 1);
    this.save();
    return true;
  }

  getWorkflow(idOrName) {
    const needle = String(idOrName || "").trim().toLowerCase();
    return (
      this.data.savedWorkflows.find(
        (w) => w.id.toLowerCase() === needle || w.name.toLowerCase() === needle,
      ) || null
    );
  }
}

module.exports = {
  VoidXConfigStore,
  normalizeProvider,
  defaultConfig,
};
