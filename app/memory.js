// VOID-X v5.0 — Temp Scratchpad, Imp Vault, Crash Recovery & 5-Level Payload (app/memory.js)
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  TEMP_MODE_TRIGGERS,
  composeSystemPrompt,
} = require("./prompts-defaults");
const { wrapUntrustedData } = require("./gatekeeper");
const { sanitizeSecrets } = require("./audit");

const OTP_OR_BANKING_RE =
  /\b(otp|one[\s-]?time[\s-]?pass(?:word|code)?|2fa[\s-]?code|verification[\s-]?code|security[\s-]?code|cvv|cvc|card[\s-]?number|credit[\s-]?card|debit[\s-]?card|expiry[\s-]?date|atm[\s-]?pin|upi[\s-]?pin|bank(?:ing)?[\s-]?password|netbanking|account[\s-]?number|routing[\s-]?number|ifsc|iban|swift[\s-]?code)\b/i;
const CARD_DIGITS_RE = /\b(?:\d[ -]?){13,19}\b/g;

function desktopDir() {
  return path.join(os.homedir(), "Desktop");
}

function slugify(text, maxLen = 36) {
  return (
    String(text || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, maxLen)
      .replace(/-+$/g, "") || "task"
  );
}

function timestampPrefix(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}`;
}

function shouldActivateTempMode(command) {
  const low = String(command || "").toLowerCase();
  return TEMP_MODE_TRIGGERS.some((phrase) => low.includes(phrase));
}

function isOtpOrBankingInfo(text) {
  const s = String(text || "");
  if (OTP_OR_BANKING_RE.test(s)) return true;
  const matches = s.match(CARD_DIGITS_RE) || [];
  return matches.some((m) => {
    const len = m.replace(/\D/g, "").length;
    return len >= 13 && len <= 19;
  });
}

// Download/build wait: watch first 15s, then sleep T/2 clamped [15s, 600s].
function calculateSmartWait(estimatedRemainingSec) {
  const t = Number(estimatedRemainingSec);
  if (!Number.isFinite(t) || t <= 0) return 15;
  return Math.max(15, Math.min(600, Math.floor(t / 2)));
}

// Long-task round control & 3-same-error approach switch helper
function checkRoundContinuation(rounds, { maxRounds = 20, longTask = false } = {}) {
  if (rounds < maxRounds) return { continue: true, checkpoint: false };
  if (longTask) return { continue: true, checkpoint: true };
  return { continue: false, checkpoint: true };
}

function shouldChangeApproach(recentErrors = [], threshold = 3) {
  if (!Array.isArray(recentErrors) || recentErrors.length < threshold) return false;
  const tail = recentErrors.slice(-threshold).map((e) => String(e || "").trim().toLowerCase());
  return Boolean(tail[0]) && tail.every((e) => e === tail[0]);
}

class TempScratchpad {
  constructor(baseDir = path.join(desktopDir(), "voidx-temp")) {
    this.baseDir = baseDir;
    this.filePath = null;
    this.slug = "";
    this.callCounter = 0; // 1, 2, 3 -> on 4th summarize, compact & reset to 1
    this.goalPlan = "";
    this.done = [];
    this.doing = [];
    this.next = [];
    this.problemsFixes = [];
  }

  start(title, goalPlan = "") {
    fs.mkdirSync(this.baseDir, { recursive: true });
    this.slug = slugify(title);
    this.filePath = path.join(this.baseDir, `${timestampPrefix()}_${this.slug}.md`);
    this.callCounter = 1;
    this.goalPlan = String(goalPlan || title);
    this.done = [];
    this.doing = [];
    this.next = [];
    this.problemsFixes = [];
    this.flush();
    return this.filePath;
  }

  recordStep({ summaryLine = "", doneItem = null, doingItem = null, nextItem = null, problemFix = null } = {}) {
    if (!this.filePath) throw Error("Temp session not started.");
    this.callCounter += 1;
    let compacted = false;
    if (doneItem) this.done.push(`- ${doneItem}`);
    if (doingItem) this.doing = [`- ${doingItem}`];
    if (nextItem) this.next = [`- ${nextItem}`];
    if (problemFix) this.problemsFixes.push(`- ${problemFix}`);

    if (this.callCounter >= 4) {
      // 4th call: write 1-line summary in Done, compact finished bullets, reset to 1
      const line = summaryLine || `Compacted progress at ${new Date().toISOString()}`;
      this.done = [`- [Summary] ${line}`];
      this.callCounter = 1;
      compacted = true;
    }
    this.flush();
    return { callCounter: this.callCounter, compacted };
  }

  logProblemFix(problem, fix) {
    this.problemsFixes.push(`- ${problem} => ${fix}`);
    if (this.filePath) this.flush();
  }

  render() {
    return [
      `## [PROJECT: ${this.slug}]`,
      "",
      `### Call Counter: ${this.callCounter}/4`,
      "",
      "### Goal & Plan",
      this.goalPlan || "(none)",
      "",
      "### Done",
      this.done.length ? this.done.join("\n") : "- (none yet)",
      "",
      "### Doing",
      this.doing.length ? this.doing.join("\n") : "- (idle)",
      "",
      "### Next",
      this.next.length ? this.next.join("\n") : "- (pending)",
      "",
      "### Problems & Fixes",
      this.problemsFixes.length ? this.problemsFixes.join("\n") : "- (none)",
      "",
    ].join("\n");
  }

  flush() {
    if (!this.filePath) return;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, this.render(), "utf8");
  }

  getSummary() {
    return this.filePath ? this.render() : "";
  }

  // Startup cleanup strictly on voidx-temp (> 30 days). NEVER touches voidx-imp.
  cleanupExpired(maxAgeDays = 30, nowMs = Date.now()) {
    if (!fs.existsSync(this.baseDir)) return 0;
    const cutoff = nowMs - maxAgeDays * 86400 * 1000;
    let removed = 0;
    for (const entry of fs.readdirSync(this.baseDir)) {
      if (!entry.endsWith(".md")) continue;
      const full = path.join(this.baseDir, entry);
      try {
        const stat = fs.statSync(full);
        if (stat.mtimeMs < cutoff) {
          fs.unlinkSync(full);
          removed++;
        }
      } catch {}
    }
    return removed;
  }

  // User-triggered crash recovery ONLY (never called automatically on startup).
  static loadCrashRecovery(filePath) {
    const content = fs.readFileSync(filePath, "utf8");
    const sections = content.split(/(?=^## \[PROJECT:\s*)/m).filter((s) => s.includes("[PROJECT:"));
    const latest = sections.at(-1) || content;
    const slugMatch = latest.match(/## \[PROJECT:\s*([^\]]+)\]/);
    const section = (title) => {
      const m = latest.match(new RegExp(`### ${title}\\s*\\n([\\s\\S]*?)(?=\\n### |$)`, "i"));
      return m ? m[1].trim() : "";
    };
    return {
      filePath,
      slug: slugMatch ? slugMatch[1].trim() : path.basename(filePath, ".md"),
      doing: section("Doing"),
      next: section("Next"),
      problemsFixes: section("Problems & Fixes"),
    };
  }
}

class ImpVault {
  constructor(vaultDir = path.join(desktopDir(), "voidx-imp"), { storeSecret } = {}) {
    this.vaultDir = vaultDir;
    this.storeSecret = storeSecret;
    this._taskFiles = new Map();
  }

  _pathForTask(taskKey) {
    const slug = slugify(taskKey);
    if (this._taskFiles.has(slug)) return this._taskFiles.get(slug);
    fs.mkdirSync(this.vaultDir, { recursive: true });
    const existing = fs
      .readdirSync(this.vaultDir)
      .find((f) => f.endsWith(`_${slug}.md`));
    const target = existing
      ? path.join(this.vaultDir, existing)
      : path.join(this.vaultDir, `${timestampPrefix()}_${slug}.md`);
    this._taskFiles.set(slug, target);
    return target;
  }

  // Creates folder/file ONLY when called with real important info. Never saves OTPs or bank details.
  saveNote(taskKey, body, { secretName = null, secretValue = null } = {}) {
    const text = String(body || "").trim();
    if (!text) throw Error("Imp Vault note cannot be empty.");
    if (isOtpOrBankingInfo(text)) {
      throw Error("Imp Vault rejected note: OTPs and banking/card details are forbidden.");
    }
    let content = text;
    if (secretName && secretValue) {
      if (isOtpOrBankingInfo(secretName) || isOtpOrBankingInfo(secretValue)) {
        throw Error("Imp Vault rejected secret: OTPs/banking details cannot be saved.");
      }
      const ref = this.storeSecret
        ? this.storeSecret(secretName, secretValue)
        : `safeStorage://voidx/${slugify(secretName)}`;
      content = sanitizeSecrets(content, [secretValue]);
      content += `\n- Secret ref: \`${ref}\``;
    } else {
      content = sanitizeSecrets(content);
    }

    const file = this._pathForTask(taskKey);
    const prev = fs.existsSync(file) ? fs.readFileSync(file, "utf8") + "\n\n" : `# ${slugify(taskKey)}\n\n`;
    fs.writeFileSync(file, prev + content + "\n", "utf8");
    return file;
  }

  listNotes() {
    if (!fs.existsSync(this.vaultDir)) return [];
    return fs
      .readdirSync(this.vaultDir)
      .filter((f) => f.endsWith(".md"))
      .sort()
      .map((name) => ({ name, path: path.join(this.vaultDir, name) }));
  }

  readNote(nameOrPath) {
    const target = path.isAbsolute(nameOrPath)
      ? nameOrPath
      : path.join(this.vaultDir, path.basename(nameOrPath));
    return fs.readFileSync(target, "utf8");
  }

  updateNote(nameOrPath, content) {
    if (isOtpOrBankingInfo(content)) {
      throw Error("Imp Vault rejected update: OTPs and banking details are forbidden.");
    }
    const target = path.isAbsolute(nameOrPath)
      ? nameOrPath
      : path.join(this.vaultDir, path.basename(nameOrPath));
    fs.writeFileSync(target, sanitizeSecrets(content), "utf8");
    return target;
  }

  deleteNote(nameOrPath) {
    const target = path.isAbsolute(nameOrPath)
      ? nameOrPath
      : path.join(this.vaultDir, path.basename(nameOrPath));
    if (fs.existsSync(target)) {
      fs.unlinkSync(target);
      return true;
    }
    return false;
  }

  findRelevant(query, maxNotes = 2) {
    const words = new Set(
      String(query || "")
        .toLowerCase()
        .split(/\W+/)
        .filter((w) => w.length >= 3),
    );
    if (!words.size) return [];
    const scored = [];
    for (const note of this.listNotes()) {
      const content = fs.readFileSync(note.path, "utf8");
      const low = (note.name + " " + content).toLowerCase();
      let score = 0;
      for (const w of words) if (low.includes(w)) score++;
      if (score > 0) scored.push({ score, ...note, content });
    }
    return scored
      .sort((a, b) => b.score - a.score)
      .slice(0, maxNotes)
      .map(({ name, content }) => ({ name, content }));
  }
}

// Hard-coded 5-level priority request payload assembler:
// (1) Immutable security prefix + Master Prompt
// (2) Single current screenshot (RAM only, <=1280px) + controls summary
// (3) Goal + temp summary
// (4) Imp Vault notes if needed
// (5) Last 2–3 steps, trimmed FIRST when token budget is tight
function buildMessagesPayload({
  userGoal,
  masterPrompt = "",
  screenshotDataUrl = "",
  controlsSummary = "",
  tempSummary = "",
  impNotes = [],
  recentSteps = [],
  charBudget = 96000,
} = {}) {
  const messages = [
    { role: "system", content: composeSystemPrompt(masterPrompt) },
  ];

  const level2 = [];
  let l2Text = "[PRIORITY 2 — CURRENT SCREENSHOT & CONTROLS]";
  if (controlsSummary && controlsSummary.trim()) {
    l2Text += "\n" + wrapUntrustedData(controlsSummary.trim(), "uia_controls");
  }
  level2.push({ type: "text", text: l2Text });
  if (screenshotDataUrl) {
    level2.push({ type: "image_url", image_url: { url: screenshotDataUrl } });
  }
  messages.push({ role: "user", content: level2 });

  let goalBlock = `[PRIORITY 3 — USER GOAL]\n${String(userGoal || "").trim()}`;
  if (tempSummary && tempSummary.trim()) {
    goalBlock += `\n\n[ACTIVE SCRATCHPAD: voidx-temp]\n${tempSummary.trim()}`;
  }
  messages.push({ role: "user", content: goalBlock });

  if (Array.isArray(impNotes) && impNotes.length) {
    const joined = impNotes
      .map((n) => `--- ${n.name || "note.md"} ---\n${String(n.content || "").trim()}`)
      .join("\n\n");
    messages.push({
      role: "user",
      content: `[PRIORITY 4 — RELEVANT IMP VAULT NOTES]\n${joined}`,
    });
  }

  if (Array.isArray(recentSteps) && recentSteps.length) {
    const window = recentSteps.slice(-3);
    const usedChars = messages.reduce(
      (sum, m) => sum + (typeof m.content === "string" ? m.content.length : JSON.stringify(m.content).length),
      0,
    );
    while (
      window.length &&
      usedChars + window.reduce((s, step) => s + JSON.stringify(step).length, 0) > charBudget
    ) {
      window.shift(); // Trim oldest recent step FIRST
    }
    for (const step of window) {
      messages.push({
        role: step.role === "assistant" ? "assistant" : "user",
        content: String(step.content || ""),
      });
    }
  }

  return messages;
}

module.exports = {
  shouldActivateTempMode,
  isOtpOrBankingInfo,
  calculateSmartWait,
  checkRoundContinuation,
  shouldChangeApproach,
  TempScratchpad,
  ImpVault,
  buildMessagesPayload,
};
