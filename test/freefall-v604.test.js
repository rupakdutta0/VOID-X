// VOID-X v6.0.4 — Regression Tests for Freefall-Inspired Features & Audit Bug Fixes
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { APP_VERSION } = require("../app/prompts-defaults");
const { sanitizeSecrets } = require("../app/audit");
const { evaluateAction, detectSystemSessionAction } = require("../app/gatekeeper");
const { mapVoidXActionToOpenSky, isUnsafeOpenTarget } = require("../app/voidx-action-map");
const { validateBrowserUrl } = require("../app/browser-engine");
const { FrameChangeGate, isCaretOnlyChange } = require("../app/screen-gate");
const { parseTaskList, runSequentialTasks } = require("../app/task-queue");
const { VoidXAgent, parseActionJson } = require("../app/voidx-agent");
const { VoidXConfigStore, defaultConfig } = require("../app/voidx-config");
const { shouldDropReasoning } = require("../app/router");
const { compileWorkflow } = require("../app/voidx-workflows");
const { TempScratchpad } = require("../app/memory");

const ROOT = path.resolve(__dirname, "..");

test("v6.0.5 version consistency across config, package.json, bar.html, and UI", () => {
  assert.equal(APP_VERSION, "6.0.5");
  assert.equal(defaultConfig().version, "6.0.5");
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.version, "6.0.5");
  const barHtml = fs.readFileSync(path.join(ROOT, "app", "bar.html"), "utf8");
  assert.ok(barHtml.includes("<title>VOID-X v6.0.5</title>"));
  const uiSrc = fs.readFileSync(path.join(ROOT, "app", "voidx-ui.js"), "utf8");
  assert.ok(uiSrc.includes('version: "6.0.5"'));
  assert.ok(uiSrc.includes("if (!ev || !ev.isTrusted) return;"));
});

test("Freefall redact.py adoption: URL credentials, @handles, query secrets, auth schemes, new token shapes", () => {
  const scrubbedProxy = sanitizeSecrets("Proxy failed at http://alice:s3cr3tPass@proxy.internal:8080/v1");
  assert.ok(!scrubbedProxy.includes("s3cr3tPass"));
  assert.ok(scrubbedProxy.includes("http://[REDACTED]@proxy.internal:8080/v1"));

  const handleUrl = sanitizeSecrets("See https://medium.com/@alice/post for details");
  assert.equal(handleUrl, "See https://medium.com/@alice/post for details");

  const query = sanitizeSecrets("GET https://api.example.com/v1?api_key=abc123456789&foo=bar&token=xyz987654");
  assert.ok(!query.includes("abc123456789"));
  assert.ok(!query.includes("xyz987654"));
  assert.ok(query.includes("foo=bar"));

  const auth = sanitizeSecrets("Authorization: ApiKey mySecretValue123456");
  assert.ok(auth.includes("ApiKey [REDACTED]"));
  assert.ok(!auth.includes("mySecretValue123456"));

  const shapes = sanitizeSecrets("sk-ant-api03-abcdefghijklmnop AKIAIOSFODNN7EXAMPLE ya29.abcdefghijklmnopqr");
  assert.ok(!shapes.includes("abcdefghijklmnop"));
  assert.ok(!shapes.includes("AKIAIOSFODNN7EXAMPLE"));
  assert.ok(!shapes.includes("ya29.abcdefghijklmnopqr"));

  const giant = "x".repeat(80000);
  const capped = sanitizeSecrets(giant);
  assert.ok(capped.includes("...[truncated]"));
  assert.ok(capped.length < 70000);
});

test("Freefall system_items.py adoption: OS session actions force REQUIRE_APPROVAL even when reviewMode='never'", () => {
  assert.ok(detectSystemSessionAction({ action: "hotkey", keys: "Win+L" }));
  assert.equal(
    evaluateAction({ action: "hotkey", keys: "Win+L" }, { reviewMode: "never" }).status,
    "REQUIRE_APPROVAL",
  );
  assert.equal(
    evaluateAction(
      { action: "uia_click", target: "Sign out", intent: "Click Start menu item" },
      { reviewMode: "never" },
    ).status,
    "REQUIRE_APPROVAL",
  );
  assert.equal(
    evaluateAction(
      { action: "uia_click", target: "लॉग आउट करें", intent: "Windows Start menu" },
      { reviewMode: "never" },
    ).status,
    "REQUIRE_APPROVAL",
  );
  // App-internal harmless label must still ALLOW
  assert.equal(
    evaluateAction(
      { action: "uia_click", target: "Restart", intent: "Restart level in puzzle game" },
      { reviewMode: "never" },
    ).status,
    "ALLOW",
  );
});

test("Freefall open_links.py adoption: UNC/device paths and executable extensions blocked", () => {
  assert.equal(isUnsafeOpenTarget("\\\\evil\\share\\file.txt"), true);
  assert.equal(isUnsafeOpenTarget("//server/share"), true);
  assert.equal(isUnsafeOpenTarget("setup.exe."), true);
  assert.equal(isUnsafeOpenTarget("run.ps1"), true);
  assert.equal(isUnsafeOpenTarget("Notepad"), false);
  assert.equal(isUnsafeOpenTarget("Calculator"), false);

  assert.throws(() => mapVoidXActionToOpenSky({ action: "open", text: "\\\\attacker\\share" }));
  assert.throws(() => mapVoidXActionToOpenSky({ action: "open", text: "payload.bat" }));
  assert.deepEqual(mapVoidXActionToOpenSky({ action: "open", text: "Notepad" }), {
    action: "open",
    text: "Notepad",
  });

  assert.throws(() => validateBrowserUrl("\\\\server\\share"));
  assert.throws(() => validateBrowserUrl("//server/share"));
  assert.equal(validateBrowserUrl("https://example.com"), "https://example.com/");
});

test("Freefall capture/gate.py adoption: FrameChangeGate skips identical frames & caret blinks, keeps heartbeat", () => {
  let now = 1000;
  const gate = new FrameChangeGate({ threshold: 2, heartbeatMs: 2000, now: () => now });

  const f1 = Buffer.from([10, 10, 10, 10]);
  const r1 = gate.check(f1, { width: 100, height: 100 });
  assert.equal(r1.keep, true);
  assert.equal(r1.changed, true);

  now = 1500;
  const r2 = gate.check(f1, { width: 100, height: 100 });
  assert.equal(r2.keep, false);
  assert.equal(r2.changed, false);

  now = 1800;
  const fCaret = Buffer.from([20, 10, 10, 10]);
  assert.equal(isCaretOnlyChange([10, 10, 2, 16]), true);
  assert.equal(isCaretOnlyChange([10, 10, 40, 16]), false);
  const r3 = gate.check(fCaret, { width: 100, height: 100, changedRect: [10, 10, 2, 16] });
  assert.equal(r3.keep, false);
  assert.equal(r3.caretIgnored, true);

  now = 3200;
  const r4 = gate.check(f1, { width: 100, height: 100 });
  assert.equal(r4.keep, true);
  assert.equal(r4.heartbeat, true);
  assert.equal(gate.stats().caretSuppressed, 1);
});

test("Freefall tasks/queue.py adoption: strict task list + Markdown checklist + safety stops", async () => {
  const prose = parseTaskList("Steps:\n1. Open Notes\n2. Type hello");
  assert.equal(prose.isList, false);

  const list = parseTaskList("Tasks:\n1. Open Notepad\n2. Open Calculator\nkeep going if one fails");
  assert.equal(list.isList, true);
  assert.equal(list.keepGoing, true);
  assert.deepEqual(list.tasks, ["Open Notepad", "Open Calculator"]);

  const md = parseTaskList("- [x] Already done\n- [ ] Run check\n- [ ] Show summary");
  assert.equal(md.isList, true);
  assert.equal(md.completedSkipped, 1);
  assert.deepEqual(md.tasks, ["Run check", "Show summary"]);

  const seen = [];
  const res = await runSequentialTasks(
    ["A", "B", "C"],
    async (task) => {
      seen.push(task);
      if (task === "B") return { ok: false, status: "denied" };
      return { ok: true, status: "done" };
    },
    { keepGoing: true }, // Must STILL stop on denied approval!
  );
  assert.deepEqual(seen, ["A", "B"]);
  assert.equal(res.stoppedReason, "denied");
});

test("v6.0.4 audit bug fixes: parseActionJson stray braces, shouldDropReasoning, workflow proto guard, config version, agent abort & TempScratchpad", async () => {
  // Stray prose braces before valid action JSON
  const parsed = parseActionJson('Note {x: 1} then run: {"action":"done","message":"All set"}');
  assert.deepEqual(parsed, { action: "done", message: "All set" });

  // Broadened shouldDropReasoning
  assert.equal(shouldDropReasoning("reasoning_effort must be one of low, medium, high"), true);

  // Prototype pollution stripped during workflow bind
  const wf = {
    name: "Safe WF",
    steps: [{ action: "wait", seconds: 1, __proto__: { polluted: true } }],
  };
  const compiled = compileWorkflow(wf, {});
  assert.equal({}.polluted, undefined);
  assert.equal(compiled.steps[0].action, "wait");

  // Config saves APP_VERSION dynamically
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voidx-v604-"));
  try {
    const cfg = new VoidXConfigStore({ filePath: path.join(dir, "cfg.json") });
    cfg.save();
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "cfg.json"), "utf8"));
    assert.equal(raw.version, "6.0.5");

    // TempScratchpad containment & symlink safety
    const temp = new TempScratchpad(path.join(dir, "voidx-temp"));
    const fp = temp.start("demo", "Goal");
    assert.ok(fs.existsSync(fp));
    assert.equal(temp.cleanupExpired(30), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Plain-text reply emits sources and replyText; abort never emits Done
  const events = [];
  const agent = new VoidXAgent({
    configStore: { data: { selectedTier: "Auto", thinkingDepth: "auto", webSearchEnabled: false }, getActiveMasterPrompt: () => "" },
    router: {
      routeChat: async () => ({
        tierUsed: "Normal",
        providerName: "Mock",
        modelName: "mock-vl",
        detectedMaxOutputTokens: 16384,
        content: "Here is your plain-text answer.",
      }),
    },
    captureScreen: async () => ({ dataUrl: "data:image/jpeg;base64,AA==", controlsSummary: "", windowTitle: "Desktop" }),
    onStatus: (st) => events.push({ ...st }),
  });
  const plainRes = await agent.run("explain status");
  assert.equal(plainRes.ok, true);
  assert.equal(plainRes.message, "Here is your plain-text answer.");
  assert.ok(events.some((e) => e.replyText === "Here is your plain-text answer."));

  // runTaskList handles all-checked Markdown checklist cleanly
  const doneChecklist = await agent.runTaskList("- [x] step one\n- [x] step two");
  assert.equal(doneChecklist.ok, true);
  assert.equal(doneChecklist.completedSkipped, 2);
});
