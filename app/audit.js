// VOID-X v5.0 — Secret-Masking Audit Log (app/audit.js)
const fs = require("node:fs");
const path = require("node:path");

const SECRET_PATTERNS = [
  [/\b(sk|gsk|nvapi|rk|pk|hf)_[A-Za-z0-9_-]{10,}\b/g, "$1_[REDACTED]"],
  [/\b(sk|xai)-[A-Za-z0-9_-]{12,}\b/g, "$1-[REDACTED]"],
  [/\bgh[pousr]_[A-Za-z0-9_]{12,}\b/g, "gh_[REDACTED]"],
  [/\bglpat-[A-Za-z0-9_-]{12,}\b/g, "glpat-[REDACTED]"],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, "xox-[REDACTED]"],
  [/\bAIza[A-Za-z0-9_-]{20,}\b/g, "AIza[REDACTED]"],
  [/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1[REDACTED]"],
  [
    /((?:api[_\-\s]?key|password|passwd|secret|access[_\-\s]?token|auth[_\-\s]?token|token)\s*[:=]\s*["']?)([^\s'",;}]+)/gi,
    "$1[REDACTED]",
  ],
];

function sanitizeSecrets(input, extraSecrets = []) {
  let out = String(input ?? "");
  const sorted = [...extraSecrets]
    .filter((s) => typeof s === "string" && s.length >= 4)
    .sort((a, b) => b.length - a.length);
  for (const secret of sorted) {
    out = out.split(secret).join("[REDACTED]");
  }
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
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

module.exports = { AuditLogger, sanitizeSecrets };
