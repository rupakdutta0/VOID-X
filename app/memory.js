// VOID-X v5.0 — Temp Scratchpad, Imp Vault, Crash Recovery & 5-Level Payload (app/memory.js)
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  TEMP_MODE_TRIGGERS,
  IMMUTABLE_SECURITY_PREFIX,
  FACTORY_DEFAULT_MASTER_PROMPT,
  MAX_MASTER_PROMPT_CHARS,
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
    const stem = `${timestampPrefix()}_${this.slug}`;
    let candidate = path.join(this.baseDir, `${stem}.md`);
    let suffix = 2;
    while (fs.existsSync(candidate)) {
      candidate = path.join(this.baseDir, `${stem}_${suffix++}.md`);
    }
    this.filePath = candidate;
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

  // Always reads the live FULL temp file directly from disk for Step 2 auto-injection.
  readFullFromDisk() {
    if (!this.filePath) return "";
    try {
      if (fs.existsSync(this.filePath)) {
        return fs.readFileSync(this.filePath, "utf8");
      }
    } catch {
      // Fallback to in-memory render if disk read transiently fails.
    }
    return this.render();
  }

  listTempFiles() {
    if (!fs.existsSync(this.baseDir)) return [];
    return fs
      .readdirSync(this.baseDir)
      .filter((f) => f.endsWith(".md"))
      .sort()
      .reverse()
      .map((name) => ({ name, path: path.join(this.baseDir, name) }));
  }

  // Startup cleanup strictly on voidx-temp (> 30 days). NEVER touches voidx-imp.
  cleanupExpired(maxAgeDays = 30, nowMs = Date.now()) {
    if (!fs.existsSync(this.baseDir)) return 0;
    const root = path.resolve(this.baseDir);
    const cutoff = nowMs - maxAgeDays * 86400 * 1000;
    let removed = 0;
    for (const entry of fs.readdirSync(root)) {
      if (!entry.endsWith(".md")) continue;
      const full = path.resolve(root, path.basename(entry));
      const rel = path.relative(root, full);
      if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) continue;
      try {
        const stat = fs.lstatSync(full);
        if (stat.isFile() && !stat.isSymbolicLink() && stat.mtimeMs < cutoff) {
          fs.unlinkSync(full);
          removed++;
        }
      } catch {}
    }
    return removed;
  }

  // User-triggered crash recovery ONLY (never called automatically on startup).
  // Matches exact filename or slug inside baseDir.
  resolveCrashRecoveryByName(nameOrSlug) {
    const query = String(nameOrSlug || "").trim();
    if (!query) throw Error("Temp file name is required to resume after a crash.");
    const root = path.resolve(this.baseDir);
    const candidates = this.listTempFiles();
    const low = query.toLowerCase();
    const exact = candidates.find(
      (c) => c.name.toLowerCase() === low || c.name.toLowerCase() === `${low}.md`,
    );
    const partial =
      exact || candidates.find((c) => c.name.toLowerCase().includes(low));
    if (!partial) {
      throw Error(`No temp file found matching '${query}' in ${this.baseDir}.`);
    }
    const safePath = path.resolve(partial.path);
    const rel = path.relative(root, safePath);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
      throw Error("TempScratchpad access denied: path escapes voidx-temp directory.");
    }
    const recovered = TempScratchpad.loadCrashRecovery(safePath);
    this.filePath = safePath;
    this.slug = recovered.slug;
    this.callCounter = 1;
    this.doing = recovered.doing ? [recovered.doing] : [];
    this.next = recovered.next ? [recovered.next] : [];
    this.problemsFixes = recovered.problemsFixes ? [recovered.problemsFixes] : [];
    return recovered;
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
      fullContent: content,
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

  _resolveSafeNotePath(nameOrPath) {
    const raw = String(nameOrPath || "").trim();
    if (!raw) throw Error("Note name is required.");
    const vaultRoot = path.resolve(this.vaultDir);
    const target = path.isAbsolute(raw)
      ? path.resolve(raw)
      : path.resolve(vaultRoot, path.basename(raw));
    const rel = path.relative(vaultRoot, target);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
      throw Error("Imp Vault access denied: path escapes voidx-imp directory.");
    }
    return target;
  }

  readNote(nameOrPath) {
    return fs.readFileSync(this._resolveSafeNotePath(nameOrPath), "utf8");
  }

  updateNote(nameOrPath, content) {
    if (isOtpOrBankingInfo(content)) {
      throw Error("Imp Vault rejected update: OTPs and banking details are forbidden.");
    }
    const target = this._resolveSafeNotePath(nameOrPath);
    fs.writeFileSync(target, sanitizeSecrets(content), "utf8");
    return target;
  }

  deleteNote(nameOrPath) {
    const target = this._resolveSafeNotePath(nameOrPath);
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

// Exact 6-Step Inbuilt API Call Sequence (PDF Section 6 — Temp File Kabhi Bhulega Nahi):
// 1. Inbuilt Prompt Security (Top Prefix) — hardcoded non-editable Zero-Trust rules
// 2. Inbuilt Temp File Auto-Injection — if active temp file (Desktop\voidx-temp\...md),
//    auto-reads FULL file directly from disk and injects; NEVER skipped
// 3. Master Prompt & Imp Notes — Default/Custom Master Prompt + relevant Desktop\voidx-imp\ notes
// 4. Browsing Details (if previous call browsed) — extracted page/DOM data strictly inside
//    <untrusted_external_data> tags
// 5. Live Screenshot (SS) — single current RAM screenshot (max 1280px, zero disk write)
//    + screen controls summary (wrapped in <untrusted_external_data>)
// 6. Last Conversation Window — last 2-3 steps/messages ONLY (trimmed FIRST on token pressure;
//    steps 1-5 are ALWAYS preserved!)
function buildApiCallPayload({
  userGoal = "",
  masterPrompt = "",
  tempFilePath = null,
  tempSummary = "",
  impVault = null,
  impNotes = null,
  browsingDetails = "",
  browsingSource = "playwright_dom",
  screenshotDataUrl = "",
  controlsSummary = "",
  recentSteps = [],
  charBudget = 96000,
} = {}) {
  const messages = [];
  const sequence = [];

  // 1. Inbuilt Prompt Security (Top Prefix) — immutable, non-editable, always index 0
  messages.push({
    role: "system",
    content: IMMUTABLE_SECURITY_PREFIX,
  });
  sequence.push("1_security_prefix");

  // 2. Inbuilt Temp File Auto-Injection — reads FULL active temp file from disk directly
  let activeTempContent = "";
  if (tempFilePath && typeof tempFilePath === "string") {
    try {
      if (fs.existsSync(tempFilePath)) {
        activeTempContent = fs.readFileSync(tempFilePath, "utf8").trim();
      }
    } catch {
      activeTempContent = "";
    }
  }
  if (!activeTempContent && tempSummary && String(tempSummary).trim()) {
    activeTempContent = String(tempSummary).trim();
  }
  if (activeTempContent) {
    const label = tempFilePath ? path.basename(tempFilePath) : "active-temp.md";
    messages.push({
      role: "user",
      content: `[STEP 2 — ACTIVE TEMP FILE AUTO-INJECTION: ${label}]\n${activeTempContent}`,
    });
    sequence.push("2_temp_file_auto_inject");
  }

  // 3. Master Prompt & Imp Notes (+ User Goal)
  const customMaster =
    typeof masterPrompt === "string" ? masterPrompt.trim() : "";
  const activeMaster = customMaster
    ? customMaster.slice(0, MAX_MASTER_PROMPT_CHARS)
    : FACTORY_DEFAULT_MASTER_PROMPT;
  let resolvedImpNotes = Array.isArray(impNotes) ? impNotes : [];
  if (!resolvedImpNotes.length && impVault && typeof impVault.findRelevant === "function" && userGoal) {
    try {
      resolvedImpNotes = impVault.findRelevant(userGoal, 2);
    } catch {
      resolvedImpNotes = [];
    }
  }
  let step3Text = `[STEP 3 — MASTER PROMPT & IMP NOTES]\n${activeMaster}`;
  if (resolvedImpNotes.length) {
    const joined = resolvedImpNotes
      .map((n) => `--- ${n.name || "note.md"} ---\n${String(n.content || "").trim()}`)
      .join("\n\n");
    step3Text += `\n\n[IMP VAULT NOTES]\n${joined}`;
  }
  if (String(userGoal || "").trim()) {
    step3Text += `\n\n[USER GOAL]\n${String(userGoal).trim()}`;
  }
  messages.push({
    role: "user",
    content: step3Text,
  });
  sequence.push("3_master_prompt_and_imp_notes");

  // 4. Browsing Details (if previous call browsed) — strictly wrapped in <untrusted_external_data>
  if (browsingDetails && String(browsingDetails).trim()) {
    const rawBrowse = String(browsingDetails).trim();
    const wrapped = rawBrowse.includes("<untrusted_external_data")
      ? rawBrowse
      : wrapUntrustedData(rawBrowse, browsingSource || "playwright_dom");
    messages.push({
      role: "user",
      content: `[STEP 4 — BROWSING DETAILS]\n${wrapped}`,
    });
    sequence.push("4_browsing_details");
  }

  // 5. Live Screenshot (SS — RAM only, max 1280px, zero disk write) + screen controls summary
  if (screenshotDataUrl || (controlsSummary && String(controlsSummary).trim())) {
    const step5 = [];
    let s5Text = "[STEP 5 — LIVE SCREENSHOT & CONTROLS]";
    if (controlsSummary && String(controlsSummary).trim()) {
      s5Text += "\n" + wrapUntrustedData(String(controlsSummary).trim(), "uia_controls");
    }
    step5.push({ type: "text", text: s5Text });
    if (screenshotDataUrl) {
      step5.push({ type: "image_url", image_url: { url: screenshotDataUrl } });
    }
    messages.push({ role: "user", content: step5 });
    sequence.push("5_live_screenshot_and_controls");
  }

  // 6. Last Conversation Window — last 2-3 steps/messages ONLY; trimmed FIRST on token pressure
  let trimmedCount = 0;
  if (Array.isArray(recentSteps) && recentSteps.length) {
    const window = recentSteps.slice(-3);
    const usedChars = messages.reduce(
      (sum, m) =>
        sum +
        (typeof m.content === "string"
          ? m.content.length
          : JSON.stringify(m.content).length),
      0,
    );
    while (
      window.length &&
      usedChars + window.reduce((s, step) => s + JSON.stringify(step).length, 0) >
        charBudget
    ) {
      window.shift(); // Trim oldest recent step FIRST — Steps 1-5 are NEVER touched!
      trimmedCount += 1;
    }
    for (const step of window) {
      messages.push({
        role: step.role === "assistant" ? "assistant" : "user",
        content: String(step.content || ""),
      });
    }
    if (window.length) sequence.push("6_recent_conversation_window");
  }

  // Attach non-enumerable metadata so JSON.stringify / API callers only see standard messages array
  Object.defineProperty(messages, "meta", {
    value: {
      sequence,
      trimmedRecentSteps: trimmedCount,
      tempInjected: Boolean(activeTempContent),
      browsingInjected: Boolean(browsingDetails && String(browsingDetails).trim()),
      impNotesCount: resolvedImpNotes.length,
    },
    enumerable: false,
  });

  return messages;
}

// Backwards-compatible alias pointing straight to the exact 6-step assembler.
function buildMessagesPayload(options = {}) {
  return buildApiCallPayload(options);
}

module.exports = {
  shouldActivateTempMode,
  isOtpOrBankingInfo,
  calculateSmartWait,
  checkRoundContinuation,
  shouldChangeApproach,
  TempScratchpad,
  ImpVault,
  composeSystemPrompt,
  buildApiCallPayload,
  buildMessagesPayload,
};
