// VOID-X v6.0.5 — Freefall-Inspired Diagnostics & Error Classification (app/freefall-helpers.js)
// Strictly additive, zero dependencies, secret-free. No Obscura dependency.

const fs = require("node:fs");
const path = require("node:path");
const { redactErrorText } = require("./audit");
const { isLocalUrl } = require("./router");

/**
 * Classify a provider error into a safe, plain-language category without
 * leaking API keys, raw headers, or private URLs.
 */
function classifyProviderFailure(error, statusCode = 0) {
  const code = Number(statusCode || error?.status || error?.statusCode || 0);
  const raw = redactErrorText(String(error?.message || error || "")).toLowerCase();

  if (
    code === 402 ||
    /(insufficient_quota|quota exceeded|billing|payment required|out of credits|no credits|credit balance|exceeded your current quota)/.test(
      raw,
    )
  ) {
    return {
      category: "credit",
      userHint: "Provider credit/quota exhausted. Check billing or switch to another provider.",
    };
  }
  if (
    code === 401 ||
    code === 403 ||
    /(invalid_api_key|invalid api key|incorrect api key|unauthorized|forbidden|authentication failed|sign[- ]?in|expired token|revoked)/.test(
      raw,
    )
  ) {
    return {
      category: "sign-in",
      userHint: "API key rejected or expired. Re-check your key in Settings -> 1. VL Providers.",
    };
  }
  if (
    code === 408 ||
    code === 504 ||
    /(timeout|timed out|etimedout|aborted due to timeout|deadline exceeded)/.test(raw)
  ) {
    return {
      category: "timeout",
      userHint: "Request timed out. Retry, pick a faster model, or increase provider timeout.",
    };
  }
  if (
    /(econnrefused|enotfound|econnreset|enetunreach|ehostunreach|fetch failed|network error|socket hang up|failed to fetch|dns)/.test(
      raw,
    )
  ) {
    return {
      category: "network",
      userHint: "Network/connection failed. Check internet connection or confirm local server is running.",
    };
  }
  if (
    code === 429 ||
    code >= 500 ||
    /(rate limit|overloaded|bad gateway|service unavailable|internal server error|temporarily unavailable)/.test(
      raw,
    )
  ) {
    return {
      category: "service",
      userHint: "Provider service is busy or rate-limiting right now. Auto-retry/failover will handle it.",
    };
  }
  return {
    category: "other",
    userHint: "Provider returned an unexpected error. Try switching model or checking provider logs.",
  };
}

/**
 * Evaluate secret-free system readiness (DPAPI, local vs cloud egress, Playwright status).
 * Optionally writes atomic `readiness.json` inside `userDataDir`.
 */
function runSystemDoctor({
  version = "6.0.5",
  secretVault = null,
  configStore = null,
  browser = null,
  userDataDir = "",
  writeFile = true,
} = {}) {
  const dpapiReady = Boolean(secretVault?.isEncryptedStoreReady?.());
  const vlProviders = Array.isArray(configStore?.data?.vlProviders)
    ? configStore.data.vlProviders.filter((p) => p && p.enabled && p.status !== "invalid_key")
    : [];
  const sttProviders = Array.isArray(configStore?.data?.sttProviders)
    ? configStore.data.sttProviders.filter((p) => p && p.enabled && p.status !== "invalid_key")
    : [];

  const screenStaysLocal =
    vlProviders.length > 0 && vlProviders.every((p) => isLocalUrl(p.base_url));
  const browserStatus = typeof browser?.getStatus === "function" ? browser.getStatus() : {};

  const checks = [
    {
      id: "dpapi",
      label: "DPAPI Secret Vault",
      ok: dpapiReady,
      detail: dpapiReady
        ? "Encrypted storage available"
        : "OS encryption unavailable (secrets will not be stored in plain text)",
    },
    {
      id: "vl_providers",
      label: "VL Providers",
      ok: vlProviders.length > 0,
      detail:
        vlProviders.length > 0
          ? `${vlProviders.length} active (${screenStaysLocal ? "local only" : "cloud/mixed egress"})`
          : "No enabled VL providers configured yet",
    },
    {
      id: "stt_pool",
      label: "STT Voice Pool (Optional)",
      ok: true,
      detail:
        sttProviders.length > 0
          ? `${sttProviders.length} active`
          : "Not configured (typed chat works 100% without STT)",
    },
    {
      id: "privacy_egress",
      label: "Screen Privacy Egress",
      ok: true,
      detail: vlProviders.length === 0
        ? "No active provider"
        : screenStaysLocal
          ? "Localhost only (screen stays on this PC)"
          : "Cloud provider enabled (screenshots sent only to configured provider)",
    },
    {
      id: "playwright_browser",
      label: "Private Playwright Chromium",
      ok: true,
      detail: browserStatus.running
        ? `Running (tasks since restart: ${browserStatus.tasksSinceRestart || 0}/${browserStatus.restartLimit || 5})`
        : "Idle (launches isolated on demand)",
    },
  ];

  const report = {
    version,
    checkedAt: new Date().toISOString(),
    ok: dpapiReady,
    dpapiReady,
    screenStaysLocal,
    activeVlCount: vlProviders.length,
    activeSttCount: sttProviders.length,
    browserRunning: Boolean(browserStatus.running),
    checks,
  };

  if (writeFile && userDataDir) {
    try {
      const target = path.join(userDataDir, "readiness.json");
      const tmp = target + ".tmp";
      fs.mkdirSync(userDataDir, { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(report, null, 2), "utf8");
      fs.renameSync(tmp, target);
      report.readinessPath = target;
    } catch {
      // Never fail doctor if userData is read-only.
    }
  }

  return report;
}

module.exports = {
  classifyProviderFailure,
  runSystemDoctor,
};
