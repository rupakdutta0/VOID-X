// VOID-X v5.0 — Independent Playwright Chromium Engine (app/browser-engine.js)
// - Uses playwright's own Chromium via chromium.launchServer() so the exact PID is tracked.
// - Never opens or reads the user's personal browser profile.
// - Closes context and wipes cookies, cache, history, sessions, downloads & temp files after every task.
// - Immutable 5-tab/task full browser restart (NOT editable in Settings).
// - Returns page text strictly inside <untrusted_external_data> tags.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { wrapUntrustedData, isSensitiveWindow } = require("./gatekeeper");
const { killProcessTree } = require("./powershell");

// Built-in, non-editable safeguard.
const RELAUNCH_EVERY_N_TASKS = 5;

function validateBrowserUrl(rawUrl) {
  const text = String(rawUrl || "").trim();
  if (!text || text.length > 4096) throw Error("Invalid URL length.");
  if (/^[\\/]{2}/.test(text)) {
    throw Error("Network share or device paths are disallowed.");
  }
  if (/[\s\\\x00-\x1f]/.test(text)) throw Error("URL contains disallowed characters.");
  const lower = text.toLowerCase();
  if (/^(?:javascript|data|file|vbscript|about|chrome|edge):/.test(lower)) {
    throw Error("Disallowed URL scheme. Only http/https allowed.");
  }
  const normalized = text.includes("://") ? text : "https://" + text;
  const parsed = new URL(normalized);
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw Error("Only http and https URLs are allowed.");
  }
  if (!parsed.hostname || parsed.username || parsed.password) {
    throw Error("URL must not embed credentials.");
  }
  return parsed.toString();
}

function defaultLoadPlaywright() {
  const bundledBrowsers = path.join(process.resourcesPath || "", "ms-playwright");
  if (fs.existsSync(bundledBrowsers) && !process.env.PLAYWRIGHT_BROWSERS_PATH) {
    process.env.PLAYWRIGHT_BROWSERS_PATH = bundledBrowsers;
  }
  const bundledPkg = path.join(process.resourcesPath || "", "node_modules", "playwright");
  if (fs.existsSync(bundledPkg)) return require(bundledPkg);
  return require("playwright");
}

class PlaywrightBrowserEngine {
  constructor({
    headless = true,
    loadPlaywright = defaultLoadPlaywright,
    killTree = killProcessTree,
  } = {}) {
    this.headless = headless;
    this.loadPlaywright = loadPlaywright;
    this.killTree = killTree;
    this.server = null;
    this.serverPid = null;
    this.browser = null;
    this.context = null;
    this.page = null;
    this.currentUrl = "";
    this.tempDirs = [];
    this.tasksSinceRestart = 0;
    this.totalTasks = 0;
    this.totalRestarts = 0;
    this.visible = !headless;
  }

  getStatus() {
    return {
      running: Boolean(this.browser),
      visible: this.visible,
      currentUrl: this.currentUrl,
      tasksSinceRestart: this.tasksSinceRestart,
      restartLimit: RELAUNCH_EVERY_N_TASKS,
      totalTasks: this.totalTasks,
      totalRestarts: this.totalRestarts,
      serverPid: this.serverPid,
    };
  }

  async _launchFresh() {
    const pw = this.loadPlaywright();
    const args = [
      "--disable-background-networking",
      "--disable-default-apps",
      "--disable-sync",
      "--no-first-run",
      "--mute-audio",
    ];
    if (this.headless) args.push("--headless=new");
    const pwDir = process.env.PLAYWRIGHT_BROWSERS_PATH || "";
    const hasHeadlessShell =
      pwDir &&
      fs.existsSync(pwDir) &&
      fs.readdirSync(pwDir).some((name) => name.startsWith("chromium_headless_shell"));
    this.server = await pw.chromium.launchServer({
      headless: this.headless,
      channel: this.headless && hasHeadlessShell ? "chromium" : undefined,
      args,
    });
    const proc = this.server.process?.();
    this.serverPid = proc?.pid ?? null;
    this.browser = await pw.chromium.connect(this.server.wsEndpoint());
  }

  async _wipeContext() {
    if (this.context) {
      try {
        await this.context.clearCookies();
      } catch {}
      try {
        await this.context.close();
      } catch {}
    }
    this.context = null;
    this.page = null;
    this.currentUrl = "";

    const leftovers = [];
    for (const dir of this.tempDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        leftovers.push(dir);
      }
    }
    this.tempDirs = leftovers;
  }

  async fullRestart() {
    await this._wipeContext();
    if (this.browser) {
      try {
        await this.browser.close();
      } catch {}
      this.browser = null;
    }
    const oldPid = this.serverPid;
    if (this.server) {
      try {
        await this.server.close();
      } catch {}
      this.server = null;
    }
    this.serverPid = null;
    // End ONLY this server's own leftover child processes.
    if (oldPid) this.killTree(oldPid);
    this.tasksSinceRestart = 0;
    this.totalRestarts += 1;
    await this._launchFresh();
  }

  async finishTask() {
    await this._wipeContext();
    this.tasksSinceRestart += 1;
    this.totalTasks += 1;
    if (this.tasksSinceRestart >= RELAUNCH_EVERY_N_TASKS) {
      await this.fullRestart();
      return true;
    }
    return false;
  }

  async browser_open(url, { signal } = {}) {
    signal?.throwIfAborted();
    const clean = validateBrowserUrl(url);
    if (isSensitiveWindow(clean)) {
      throw Error("Paused: sensitive banking/password-manager URL blocked in Playwright engine.");
    }
    await this._wipeContext();
    if (!this.browser) await this._launchFresh();
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "voidx-pw-"));
    this.tempDirs.push(tempDir);
    this.context = await this.browser.newContext({
      acceptDownloads: false,
      ignoreHTTPSErrors: false,
      storageState: undefined,
    });
    this.page = await this.context.newPage();
    await this.page.goto(clean, { waitUntil: "domcontentloaded", timeout: 30000 });
    this.currentUrl = this.page.url() || clean;
    validateBrowserUrl(this.currentUrl);
    const title = await this.page.title();
    if (isSensitiveWindow(this.currentUrl) || isSensitiveWindow(title)) {
      await this._wipeContext();
      throw Error("Paused: redirected to a sensitive banking/password-manager page.");
    }
    return {
      url: this.currentUrl,
      title,
      tasksSinceRestart: this.tasksSinceRestart,
      restartLimit: RELAUNCH_EVERY_N_TASKS,
    };
  }

  async browser_read() {
    if (!this.page) throw Error("No open Playwright tab. Call browser_open first.");
    const liveUrl = this.page.url() || this.currentUrl;
    const title = (await this.page.title?.()) || "";
    if (isSensitiveWindow(liveUrl) || isSensitiveWindow(title)) {
      throw Error("Paused: cannot read content from a sensitive banking/password-manager page.");
    }
    const text = await this.page.innerText("body");
    return wrapUntrustedData(text, liveUrl || "playwright_dom");
  }

  async browser_act(step = {}, { signal } = {}) {
    signal?.throwIfAborted();
    if (!this.page) throw Error("No open Playwright tab. Call browser_open first.");
    const kind = String(step.sub_action || "click").toLowerCase();
    if (kind === "click") await this.page.click(String(step.selector || ""), { timeout: 10000 });
    else if (kind === "fill")
      await this.page.fill(String(step.selector || ""), String(step.text || ""), { timeout: 10000 });
    else if (kind === "press") await this.page.keyboard.press(String(step.key || "Enter"));
    else if (kind === "scroll") await this.page.mouse.wheel(0, Number(step.amount ?? 500));
    else throw Error(`Unsupported browser_act: ${kind}`);
    const afterUrl = this.page.url() || this.currentUrl;
    if (afterUrl) {
      validateBrowserUrl(afterUrl);
      if (isSensitiveWindow(afterUrl)) {
        await this._wipeContext();
        throw Error("Paused: browser navigated to a sensitive banking/password-manager page.");
      }
    }
    this.currentUrl = afterUrl;
    return { ok: true, url: this.currentUrl, sub_action: kind };
  }

  // RAM-only live page preview JPEG for in-app Live View (zero disk writes).
  async capturePreview({ quality = 60 } = {}) {
    if (!this.page) return "";
    const liveUrl = this.page.url() || this.currentUrl;
    const title = (await this.page.title?.()) || "";
    if (isSensitiveWindow(liveUrl) || isSensitiveWindow(title)) return "";
    if (typeof this.page.screenshot !== "function") return "";
    try {
      const buf = await this.page.screenshot({
        type: "jpeg",
        quality: Math.max(30, Math.min(85, Number(quality) || 60)),
        fullPage: false,
      });
      return `data:image/jpeg;base64,${Buffer.from(buf).toString("base64")}`;
    } catch {
      return "";
    }
  }

  // Toggle between invisible background headless mode and visible Live Browser Window.
  async setVisible(visible) {
    const nextVisible = Boolean(visible);
    const nextHeadless = !nextVisible;
    if (this.headless === nextHeadless && this.visible === nextVisible) {
      return this.getStatus();
    }
    this.headless = nextHeadless;
    this.visible = nextVisible;
    if (this.browser) {
      await this.fullRestart();
    }
    return this.getStatus();
  }

  async shutdown() {
    await this._wipeContext();
    if (this.browser) {
      try {
        await this.browser.close();
      } catch {}
      this.browser = null;
    }
    const pid = this.serverPid;
    if (this.server) {
      try {
        await this.server.close();
      } catch {}
      this.server = null;
    }
    this.serverPid = null;
    if (pid) this.killTree(pid);
  }
}

module.exports = {
  RELAUNCH_EVERY_N_TASKS,
  validateBrowserUrl,
  PlaywrightBrowserEngine,
};
