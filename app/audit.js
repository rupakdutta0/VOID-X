// VOID-X v5.0 — Secret-Masking Audit Log (app/audit.js)
const fs = require("node:fs");
const path = require("node:path");

const MAX_SCAN = 64 * 1024;

// Linear-time URL credential scrubber (`scheme://user:pass@host` -> `scheme://[REDACTED]@host`).
// Avoids quadratic backtracking regexes on long error bodies (adopted from freefall/redact.py).
function scrubUrlCredentials(input) {
  return input.replace(/\S+:\/\/\S+/g, (token) => {
    const start = token.indexOf("://");
    if (start < 0) return token;
    const afterScheme = start + 3;
    let authorityEnd = token.length;
    for (const delim of ["/", "?", "#"]) {
      const idx = token.indexOf(delim, afterScheme);
      if (idx >= 0 && idx < authorityEnd) authorityEnd = idx;
    }
    const at = token.lastIndexOf("@", authorityEnd - 1);
    if (at < afterScheme) return token;
    return `${token.slice(0, afterScheme)}[REDACTED]${token.slice(at)}`;
  });
}

const SECRET_PATTERNS = [
  [/\b(sk-ant|sk|gsk|nvapi|rk|pk|hf)_[A-Za-z0-9_-]{10,}\b/g, "$1_[REDACTED]"],
  [/\b(sk-ant|sk|xai)-[A-Za-z0-9_-]{12,}\b/g, "$1-[REDACTED]"],
  [/\bgithub_pat_[A-Za-z0-9_]{16,}\b/g, "github_pat_[REDACTED]"],
  [/\bgh[pousr]_[A-Za-z0-9_]{12,}\b/g, "gh_[REDACTED]"],
  [/\bglpat-[A-Za-z0-9_-]{12,}\b/g, "glpat-[REDACTED]"],
  [/\bGOCSPX-[A-Za-z0-9_-]{12,}\b/g, "GOCSPX-[REDACTED]"],
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, "$1[REDACTED]"],
  [/\bnpm_[A-Za-z0-9]{16,}\b/g, "npm_[REDACTED]"],
  [/\bpypi-[A-Za-z0-9_-]{16,}\b/g, "pypi-[REDACTED]"],
  [/\bdckr_pat_[A-Za-z0-9_-]{12,}\b/g, "dckr_pat_[REDACTED]"],
  [/\bvck_[A-Za-z0-9_-]{12,}\b/g, "vck_[REDACTED]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b/g, "eyJ[REDACTED]"],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, "xox-[REDACTED]"],
  [/\bAIza[A-Za-z0-9_-]{20,}\b/g, "AIza[REDACTED]"],
  [/\bya29\.[A-Za-z0-9._-]{16,}\b/g, "ya29.[REDACTED]"],
  [
    /((?:Bearer|Basic|Token|ApiKey|API-Key|OAuth|Digest|Negotiate|Hawk|HMAC|AWS4-HMAC-SHA256)\s+)[A-Za-z0-9._~+/-]+=*/gi,
    "$1[REDACTED]",
  ],
  [
    /([?&](?:api[_\-]?key|access[_\-]?token|client[_\-]?secret|auth[_\-]?token|sig|signature|x-amz-[a-z0-9-]+|x-goog-[a-z0-9-]+|key|token)=)([^&\s"']+)/gi,
    "$1[REDACTED]",
  ],
  [
    /((?:api[_\-\s]?key|password|passwd|secret|access[_\-\s]?token|auth[_\-\s]?token|token)\s*[:=]\s*["']?)([^\s'",;}&]+)/gi,
    "$1[REDACTED]",
  ],
];

function sanitizeSecrets(input, extraSecrets = []) {
  let out = String(input ?? "");
  if (out.length > MAX_SCAN) {
    out = out.slice(0, MAX_SCAN) + "...[truncated]";
  }
  const sorted = [...extraSecrets]
    .filter((s) => typeof s === "string" && s.length >= 4)
    .sort((a, b) => b.length - a.length);
  for (const secret of sorted) {
    out = out.split(secret).join("[REDACTED]");
  }
  out = scrubUrlCredentials(out);
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function redactErrorText(input, extraSecrets = []) {
  return sanitizeSecrets(input, extraSecrets).slice(0, 600);
}

class AuditLogger {
  constructor({ filePath, getSecrets = () => [] } = {}) {
    this.filePath = filePath || path.join(process.cwd(), "logs", "audit.jsonl");
    this.getSecrets = getSecrets;
  }

  log(event, data = {}) {
    const entry = JSON.stringify({
      ts: new Date().toISOString(),
      event: String(event || "EVENT"),
      data,
    });
    const safeLine = sanitizeSecrets(entry, this.getSecrets());
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.appendFileSync(this.filePath, safeLine + "\n", "utf8");
    } catch {
      // Never crash execution if audit dir is read-only.
    }
    return safeLine;
  }
}

module.exports = { AuditLogger, sanitizeSecrets, redactErrorText };
