// VOID-X v6.0.0 — Full 18-Action Agent Orchestrator (app/voidx-agent.js)
// Wires together:
//   - Exact 6-step buildApiCallPayload() (Security -> Full Temp File -> Master+Imp -> Browse DOM -> Live SS -> Last 2-3 steps)
//   - 5-Tier SmartRouter (Auto/Fast/Normal/Moderate/Ultra/Max, <0.1s failover, 401/403 skip, 1->64s backoff)
//   - Hard-coded Layer 3 Zero-Trust ActionGatekeeper & Banking/Password auto-pause
//   - TempScratchpad (explicit trigger only, 4th-call compaction, crash recovery by name)
//   - ImpVault (permanent notes, OTP/banking blocked, secret refs only)
//   - PlaywrightBrowserEngine (auto-wipe after task, immutable 5-tab full restart)
//   - PowerShellRunner (process-tree kill on emergency stop)
//   - Safe Local Workflows (run_workflow with strict {{param}} binding + all-or-nothing Gatekeeper)

const { ALLOWED_VOIDX_ACTIONS } = require("./prompts-defaults");
const { evaluateAction, isSensitiveWindow } = require("./gatekeeper");
const { shouldSkipModelForLocalUI } = require("./router");
const {
  shouldActivateTempMode,
  calculateSmartWait,
  checkRoundContinuation,
  shouldChangeApproach,
  buildApiCallPayload,
} = require("./memory");
const { compileWorkflow } = require("./voidx-workflows");
const { performWebSearch } = require("./web-search");
const { FrameChangeGate } = require("./screen-gate");
const { parseTaskList, runSequentialTasks } = require("./task-queue");

function parseActionJson(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return null;
  const tryParse = (candidate) => {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object") {
        if (Array.isArray(parsed)) return parsed[0] || null;
        if (parsed.action) return parsed;
        if (Array.isArray(parsed.actions) && parsed.actions[0]?.action) {
          return parsed.actions[0];
        }
      }
    } catch {
      return null;
    }
    return null;
  };
  const direct = tryParse(text);
  if (direct) return direct;

  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) {
    const fenced = tryParse(fence[1].trim());
    if (fenced) return fenced;
  }

  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    const whole = tryParse(text.slice(start, end + 1));
    if (whole) return whole;
    // Recover when leading prose contains stray `{...}` before the final JSON action object.
    let braceStart = text.lastIndexOf("{", end - 1);
    while (braceStart >= 0) {
      const candidate = tryParse(text.slice(braceStart, end + 1));
      if (candidate) return candidate;
      if (braceStart === 0) break;
      braceStart = text.lastIndexOf("{", braceStart - 1);
    }
  }
  return null;
}

function interruptibleSleep(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || Error("Aborted"));
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason || Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

class VoidXAgent {
  constructor({
    configStore,
    router,
    temp,
    imp,
    browser,
    powershell,
    audit,
    webSearch = performWebSearch,
    captureScreen = async () => ({ dataUrl: "", controlsSummary: "", windowTitle: "" }),
    desktopAct = async () => ({ ok: true, message: "ok" }),
    showOverlayLabel = () => {},
    askUser = async (msg) => ({ ok: true, reply: msg }),
    approve = async () => false,
    onStatus = () => {},
    sleep = interruptibleSleep,
  } = {}) {
    Object.assign(this, {
      configStore,
      router,
      temp,
      imp,
      browser,
      powershell,
      audit,
      webSearch,
      captureScreen,
      desktopAct,
      showOverlayLabel,
      askUser,
      approve,
      onStatus,
      sleep,
    });
    this.abortController = null;
    this.running = false;
    this.lastBrowsingDetails = "";
    this.lastBrowsingSource = "";
    this.currentSources = [];
    this.recentSteps = [];
    this.recentErrors = [];
    this.smartWaitCount = 0;
    this.frameGate = new FrameChangeGate();
    this.lastStatus = {
      orbState: "idle",
      tier: configStore?.data?.selectedTier || "Auto",
      provider: "",
      model: "",
      tokenLimit: 0,
      tempStep: "0/4",
      backoffSec: 0,
      message: "Ready",
      sources: [],
    };
  }

  _addSources(items = []) {
    const seen = new Set(this.currentSources.map((s) => s.url));
    for (const item of items || []) {
      const url = String(item?.url || "").trim();
      if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) continue;
      seen.add(url);
      this.currentSources.push({
        title: String(item.title || url).trim().slice(0, 140),
        url,
        snippet: String(item.snippet || "").trim().slice(0, 260),
      });
      if (this.currentSources.length >= 8) break;
    }
  }

  _emit(patch = {}) {
    this.lastStatus = { ...this.lastStatus, ...patch };
    this.onStatus(this.lastStatus);
  }

  stop(reason = "Stopped") {
    this.running = false;
    if (this.abortController) {
      this.abortController.abort(Error(reason));
      this.abortController = null;
    }
    this.powershell?.killAll?.();
    this._emit({
      orbState: "idle",
      backoffSec: 0,
      message: reason,
    });
  }

  async _executeSingleAction(
    action,
    { origin = "user", signal, reviewMode = "matters", skipApproval = false } = {},
  ) {
    signal?.throwIfAborted();
    const decision = evaluateAction(action, {
      origin,
      allowedDomains: this.configStore?.data?.allowedDomains || [],
      reviewMode,
    });

    if (decision.status === "BLOCK") {
      this.audit?.log("ACTION_BLOCKED", { action: action?.action, reason: decision.reason });
      return { ok: false, status: "blocked", message: decision.reason };
    }

    if (decision.status === "REQUIRE_APPROVAL" && !skipApproval) {
      const approved = await this.approve(decision.reason, action);
      signal?.throwIfAborted();
      if (approved !== true) {
        this.audit?.log("ACTION_DENIED", { action: action?.action, reason: decision.reason });
        return { ok: false, status: "denied", message: "User denied approval: " + decision.reason };
      }
      this.audit?.log("ACTION_APPROVED", { action: action?.action });
    }

    const act = String(action.action || "").trim();
    if (!ALLOWED_VOIDX_ACTIONS.includes(act)) {
      return { ok: false, status: "blocked", message: `Unsupported action '${act}'.` };
    }

    switch (act) {
      case "overlay_label":
        this.showOverlayLabel(action);
        return { ok: true, status: "ok", message: `Labeled: ${action.text || action.label || ""}` };

      case "powershell":
        return this.powershell.run(action.command || "", {
          origin,
          signal,
          reviewMode,
          timeoutMs: Number(action.timeout_ms) || 120000,
        });

      case "web_search": {
        const query = String(action.query || action.text || "").trim();
        if (!query) return { ok: false, status: "error", message: "web_search requires a query." };
        const res = await this.webSearch(query, {
          maxResults: Number(action.max_results) || 5,
          signal,
        });
        this.lastBrowsingDetails = res.formattedUntrusted;
        this.lastBrowsingSource = "web_search";
        this._addSources(res.results);
        this._emit({
          message: `Found ${res.results.length} web result(s)`,
          sources: [...this.currentSources],
        });
        return {
          ok: true,
          status: "ok",
          message: res.formattedUntrusted,
          untrustedData: res.formattedUntrusted,
          sources: res.results,
        };
      }

      case "browser_open": {
        const res = await this.browser.browser_open(action.url || "", { signal });
        this._addSources([{ title: res.title || res.url, url: res.url }]);
        this._emit({ sources: [...this.currentSources] });
        return { ok: true, status: "ok", message: `Opened ${res.url} (${res.title})` };
      }

      case "browser_read": {
        const wrapped = await this.browser.browser_read();
        this.lastBrowsingDetails = wrapped;
        this.lastBrowsingSource = this.browser.currentUrl || "playwright_dom";
        return { ok: true, status: "ok", message: wrapped, untrustedData: wrapped };
      }

      case "browser_act": {
        const res = await this.browser.browser_act(action, { signal });
        return { ok: true, status: "ok", message: `Browser ${res.sub_action} ok (${res.url})` };
      }

      case "smart_wait": {
        const est = Number(action.estimated_seconds ?? action.seconds ?? 30);
        const waitSec =
          this.smartWaitCount === 0
            ? Math.min(15, Math.max(1, Number.isFinite(est) && est > 0 ? est : 15))
            : calculateSmartWait(est);
        this.smartWaitCount += 1;
        this._emit({ message: `Smart wait ${waitSec}s…` });
        await this.sleep(waitSec * 1000, signal);
        return { ok: true, status: "ok", message: `Waited ${waitSec}s (smart_wait)` };
      }

      case "wait": {
        const waitSec = Math.max(1, Math.min(600, Number(action.seconds ?? 2)));
        await this.sleep(waitSec * 1000, signal);
        return { ok: true, status: "ok", message: `Waited ${waitSec}s` };
      }

      case "run_workflow": {
        const wf = this.configStore?.getWorkflow?.(action.workflow || action.name || action.id);
        if (!wf) {
          return { ok: false, status: "error", message: `Workflow not found: ${action.workflow || action.name}` };
        }
        let compiled;
        try {
          compiled = compileWorkflow(wf, action.params || {}, {
            origin,
            allowedDomains: this.configStore?.data?.allowedDomains || [],
            reviewMode,
          });
        } catch (err) {
          return { ok: false, status: "blocked", message: String(err.message || err) };
        }
        if (compiled.approvalsNeeded.length) {
          const summary = compiled.approvalsNeeded
            .map((a) => `Step ${a.step} (${a.action}): ${a.reason}`)
            .join("\n");
          const ok = await this.approve(`Workflow '${compiled.name}' requires approval:\n${summary}`, action);
          if (ok !== true) {
            return { ok: false, status: "denied", message: "User denied workflow approval." };
          }
        }
        const results = [];
        for (const step of compiled.steps) {
          signal?.throwIfAborted();
          const r = await this._executeSingleAction(step, {
            origin,
            signal,
            reviewMode,
            skipApproval: true,
          });
          results.push(r);
          if (!r.ok) {
            return { ok: false, status: r.status, message: `Workflow stopped at ${step.action}: ${r.message}` };
          }
        }
        return { ok: true, status: "ok", message: `Workflow '${compiled.name}' completed (${results.length} steps).` };
      }

      case "ask_user": {
        const text = String(action.message || action.question || "Need your input");
        this._emit({
          orbState: "speaking",
          message: text.slice(0, 120),
          replyText: text,
          sources: [...this.currentSources],
        });
        const reply = await this.askUser(text);
        return { ok: true, status: "ask_user", message: text, reply };
      }

      case "done": {
        const text = String(action.message || "Done");
        this._emit({
          orbState: "speaking",
          message: text.slice(0, 120),
          replyText: text,
          sources: [...this.currentSources],
        });
        return { ok: true, status: "done", message: text };
      }

      // Desktop UIA + pointer/keyboard actions delegated to OpenSky's native driver
      case "uia_click":
      case "click":
      case "double_click":
      case "right_click":
      case "drag":
      case "scroll":
      case "type":
      case "hotkey":
        return this.desktopAct(action, { signal, skipVoidxGate: true });

      default:
        return { ok: false, status: "blocked", message: `Unhandled action '${act}'.` };
    }
  }

  // Executes a user command through the VOID-X v6.0.0 loop.
  async run(
    command,
    { maxRounds = 20, reviewMode = "matters", resumeTempName = "", webSearch } = {},
  ) {
    const opts = { webSearch };
    const goal = String(command || "").trim();
    if (!goal) return { ok: false, status: "error", message: "Empty command." };

    this.stop("Starting new task");
    this.running = true;
    const ac = new AbortController();
    this.abortController = ac;
    const { signal } = ac;
    this.recentSteps = [];
    this.recentErrors = [];
    this.smartWaitCount = 0;
    this.lastBrowsingDetails = "";
    this.lastBrowsingSource = "";
    this.currentSources = [];
    this.frameGate?.reset?.();

    // Crash recovery ONLY when user explicitly supplies temp file name.
    let longTask = false;
    if (resumeTempName && this.temp) {
      const recovered = this.temp.resolveCrashRecoveryByName(resumeTempName);
      longTask = true;
      this.audit?.log("TEMP_RECOVERED", { file: recovered.filePath, slug: recovered.slug });
    } else if (shouldActivateTempMode(goal) && this.temp) {
      // Temp file ONLY created on explicit trigger phrases!
      const filePath = this.temp.start(goal.slice(0, 60), goal);
      longTask = true;
      this.audit?.log("TEMP_STARTED", { file: filePath });
    } else if (this.temp) {
      this.temp.filePath = null;
      this.temp.callCounter = 0;
    }

    const tempLabel = () => (this.temp?.filePath ? `${this.temp.callCounter}/4` : "off");
    const useWebSearch = Boolean(opts?.webSearch ?? this.configStore?.data?.webSearchEnabled);
    this._emit({
      orbState: "thinking",
      tier: this.configStore?.data?.selectedTier || "Auto",
      tempStep: tempLabel(),
      backoffSec: 0,
      message: useWebSearch ? "Searching web…" : "Thinking…",
      sources: [],
    });

    try {
      // Fast local UI bypass (skips VL model call completely for simple local commands!)
      if (shouldSkipModelForLocalUI(goal)) {
        const fastAction = { action: "uia_click", target: goal, localFastPath: true };
        const fastDecision = evaluateAction(fastAction, {
          origin: "user",
          allowedDomains: this.configStore?.data?.allowedDomains || [],
          reviewMode,
        });
        if (fastDecision.status === "BLOCK") {
          this.audit?.log("ACTION_BLOCKED", { action: fastAction.action, reason: fastDecision.reason });
          this._emit({ orbState: "idle", message: fastDecision.reason, sources: [] });
          return { ok: false, status: "blocked", message: fastDecision.reason, localFastPath: true };
        }
        const quick = await this.desktopAct(fastAction, { signal, skipVoidxGate: true });
        this._emit({ orbState: "idle", message: quick.message || "Done (local UIA)", sources: [] });
        return { ok: quick.ok, status: quick.ok ? "done" : "error", message: quick.message, localFastPath: true };
      }

      // 1-Click Web Search toggle ON: auto-search before Round 1 (Hermes / Ollama / LM Studio style)
      // Results are strictly wrapped in <untrusted_external_data> inside Step 4 of the 6-step sequence.
      if (useWebSearch && typeof this.webSearch === "function") {
        try {
          const sr = await this.webSearch(goal, { maxResults: 5, signal });
          signal.throwIfAborted();
          this.lastBrowsingDetails = sr.formattedUntrusted;
          this.lastBrowsingSource = "web_search";
          this._addSources(sr.results);
          this._emit({
            message: `Searched web (${sr.results.length} results)…`,
            sources: [...this.currentSources],
          });
        } catch (searchErr) {
          if (signal.aborted) throw searchErr;
          this.audit?.log("WEB_SEARCH_ERROR", { message: String(searchErr?.message || searchErr) });
          this._emit({ message: "Web search unavailable, continuing…" });
        }
      }

      let round = 0;
      let finalMessage = "";
      let usedBrowserThisTask = false;

      while (this.running) {
        signal.throwIfAborted();
        const cont = checkRoundContinuation(round, { maxRounds, longTask });
        if (!cont.continue) {
          finalMessage = `Paused after ${round} rounds.`;
          break;
        }
        round += 1;

        // Capture RAM-only screenshot (<=1280px) + UIA controls summary — pause on banking/password manager!
        const shot = await this.captureScreen();
        signal.throwIfAborted();
        if (shot?.dataUrl && this.frameGate) {
          this.frameGate.check(shot.dataUrl);
        }
        if (isSensitiveWindow(shot?.windowTitle) || isSensitiveWindow(shot?.windowUrl)) {
          this.audit?.log("SENSITIVE_WINDOW_PAUSED", { window: shot?.windowTitle || shot?.windowUrl });
          const msg = "Paused: banking or password-manager window detected. Screen capture auto-paused for security.";
          this._emit({ orbState: "idle", message: msg });
          await this.askUser(msg);
          return { ok: false, status: "paused_sensitive", message: msg };
        }

        // Exact 6-step Inbuilt API Call Sequence (PDF Section 6):
        const messages = buildApiCallPayload({
          userGoal: goal,
          masterPrompt: this.configStore?.getActiveMasterPrompt?.() || "",
          tempFilePath: this.temp?.filePath || null,
          tempSummary: this.temp?.filePath ? this.temp.readFullFromDisk() : "",
          impVault: this.imp,
          browsingDetails: this.lastBrowsingDetails,
          browsingSource: this.lastBrowsingSource || "playwright_dom",
          screenshotDataUrl: shot?.dataUrl || "",
          controlsSummary: shot?.controlsSummary || "",
          recentSteps: this.recentSteps,
        });

        const routed = await this.router.routeChat({
          messages,
          command: goal,
          screenHint: shot?.windowTitle || "",
          requestedTier: this.configStore?.data?.selectedTier || "Auto",
          thinkingDepth: this.configStore?.data?.thinkingDepth || "auto",
          signal,
        });
        signal.throwIfAborted();

        this._emit({
          tier: routed.tierUsed,
          provider: routed.providerName,
          model: routed.modelName,
          tokenLimit: routed.detectedMaxOutputTokens,
          tempStep: tempLabel(),
          backoffSec: 0,
          orbState: "thinking",
        });

        const action = parseActionJson(routed.content);
        if (!action) {
          finalMessage = String(routed.content || "Done").trim();
          this._emit({
            orbState: "speaking",
            message: finalMessage.slice(0, 140),
            replyText: finalMessage,
            sources: [...this.currentSources],
          });
          break;
        }

        if (["browser_open", "browser_read", "browser_act"].includes(action.action)) {
          usedBrowserThisTask = true;
        }

        const res = await this._executeSingleAction(action, {
          origin: action.from_untrusted ? "untrusted" : "user",
          signal,
          reviewMode,
        });

        this.recentSteps.push({
          role: "assistant",
          content: JSON.stringify(action),
        });
        this.recentSteps.push({
          role: "user",
          content: `[RESULT ${action.action}: ${res.status}] ${String(res.message || "").slice(0, 1200)}`,
        });

        if (!res.ok) {
          this.recentErrors.push(`${action.action}:${res.message}`);
          if (shouldChangeApproach(this.recentErrors, 3)) {
            this.recentSteps.push({
              role: "user",
              content: "[SYSTEM HINT] Same error occurred 3 times. Switch approach immediately.",
            });
          }
        }

        if (this.temp?.filePath) {
          const stepRes = this.temp.recordStep({
            doneItem: res.ok ? `${action.action}: ${String(res.message || "").slice(0, 80)}` : null,
            doingItem: `Round ${round} — ${action.action}`,
            problemFix: !res.ok ? `${action.action} failed: ${String(res.message || "").slice(0, 80)}` : null,
            summaryLine: `Completed up to round ${round} (${action.action}).`,
          });
          this._emit({ tempStep: `${stepRes.callCounter}/4` });
        }

        if (res.status === "done" || res.status === "ask_user") {
          finalMessage = res.message || "Done";
          break;
        }
        if (res.status === "aborted") {
          finalMessage = res.message || "Aborted";
          break;
        }
      }

      if (usedBrowserThisTask && this.browser?.finishTask) {
        try {
          await this.browser.finishTask();
        } catch {}
      }

      if (signal.aborted) {
        return {
          ok: false,
          status: "aborted",
          message: String(signal.reason?.message || "Aborted"),
          rounds: round,
          sources: [...this.currentSources],
        };
      }

      this._emit({
        orbState: "idle",
        backoffSec: 0,
        message: finalMessage.slice(0, 120) || "Done",
        replyText: finalMessage || "Done",
        sources: [...this.currentSources],
      });
      return {
        ok: true,
        status: "done",
        message: finalMessage,
        rounds: round,
        sources: [...this.currentSources],
      };
    } catch (err) {
      const { redactErrorText } = require("./audit");
      const { classifyProviderFailure } = require("./freefall-helpers");
      const safeMsg = redactErrorText(String(err?.message || err));
      const isAbort = Boolean(signal.aborted);
      const failure = isAbort ? null : classifyProviderFailure(safeMsg, err?.status || err?.statusCode);
      const displayMsg = failure
        ? `${failure.userHint} (${safeMsg.slice(0, 140)})`
        : safeMsg;
      if (!isAbort) this.audit?.log("AGENT_ERROR", { category: failure?.category || "other", message: safeMsg });
      this._emit({
        orbState: "idle",
        backoffSec: 0,
        message: displayMsg.slice(0, 120),
        replyText: isAbort ? "" : `Error [${failure.category}]: ${displayMsg}`,
      });
      return {
        ok: false,
        status: isAbort ? "aborted" : "error",
        category: failure?.category,
        userHint: failure?.userHint,
        message: displayMsg,
      };
    } finally {
      if (this.abortController === ac) this.abortController = null;
      this.running = false;
    }
  }

  // Strictly additive sequential multi-task runner (inspired by freefall/tasks/queue.py).
  async runTaskList(rawInput, opts = {}) {
    const parsed = parseTaskList(rawInput);
    if (!parsed.isList) {
      return this.run(rawInput, opts);
    }
    if (!parsed.tasks.length) {
      const msg = `All ${parsed.completedSkipped} checklist item(s) already completed.`;
      this._emit({ orbState: "idle", message: msg, replyText: msg, sources: [] });
      return { ok: true, status: "done", message: msg, total: 0, completed: 0, completedSkipped: parsed.completedSkipped };
    }
    const seq = await runSequentialTasks(
      parsed.tasks,
      (task, i, total) => {
        this._emit({ message: `Task ${i + 1}/${total}: ${task.slice(0, 60)}` });
        return this.run(task, opts);
      },
      { keepGoing: parsed.keepGoing },
    );
    return { ...seq, completedSkipped: parsed.completedSkipped };
  }
}

module.exports = { VoidXAgent, parseActionJson, interruptibleSleep };
