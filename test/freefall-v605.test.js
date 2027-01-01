// VOID-X v6.0.5 — Tests for Double-Esc, Run Doctor, Per-App Notes, Error Classifier,
// Expanded Secret Redaction, and Instant Local Shortcuts (no Obscura).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { sanitizeSecrets, redactErrorText } = require("../app/audit");
const { classifyProviderFailure, runSystemDoctor } = require("../app/freefall-helpers");
const { AppNotesStore } = require("../app/app-notes");
const { mapVoidXActionToOpenSky, stripPolitePrefix } = require("../app/voidx-action-map");
const { shouldSkipModelForLocalUI } = require("../app/router");

const ROOT = path.resolve(__dirname, "..");

test("v6.0.5 enhanced secret redaction: vendor tokens, JWT, signed URLs, redactErrorText", () => {
  const sample = [
    "github_pat_11ABCDEFG0123456789xyz",
    "GOCSPX-abcdef1234567890",
    "ASIAIOSFODNN7EXAMPLE",
    "npm_1234567890abcdef1234",
    "pypi-AgEIcHlwaS5vcmcCJDEyMzQ1Njc4",
    "dckr_pat_abcdefghijklmnop",
    "vck_abcdefghijklmnop",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    "https://s3.example.com/file?x-amz-signature=deadbeef1234&sig=secret999&safe=ok",
  ].join(" ");
  const out = sanitizeSecrets(sample);
  assert.ok(!out.includes("11ABCDEFG0123456789xyz"));
  assert.ok(!out.includes("GOCSPX-abcdef1234567890"));
  assert.ok(!out.includes("ASIAIOSFODNN7EXAMPLE"));
  assert.ok(!out.includes("1234567890abcdef1234"));
  assert.ok(!out.includes("AgEIcHlwaS5vcmcCJDEyMzQ1Njc4"));
  assert.ok(!out.includes("dckr_pat_abcdefghijklmnop"));
  assert.ok(!out.includes("vck_abcdefghijklmnop"));
  assert.ok(!out.includes("dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"));
  assert.ok(!out.includes("deadbeef1234"));
  assert.ok(!out.includes("secret999"));
  assert.ok(out.includes("safe=ok"));
  assert.ok(redactErrorText("Bearer sk-testsecret1234567890").includes("[REDACTED]"));
});

test("v6.0.5 classifyProviderFailure maps credit, sign-in, network, timeout, service, other", () => {
  assert.equal(classifyProviderFailure("insufficient_quota exceeded", 402).category, "credit");
  assert.equal(classifyProviderFailure("invalid_api_key", 401).category, "sign-in");
  assert.equal(classifyProviderFailure("ECONNREFUSED 127.0.0.1:11434").category, "network");
  assert.equal(classifyProviderFailure("request timed out", 504).category, "timeout");
  assert.equal(classifyProviderFailure("rate limit reached", 429).category, "service");
  assert.equal(classifyProviderFailure("weird glitch", 418).category, "other");
});

test("v6.0.5 runSystemDoctor writes secret-free readiness.json without Obscura", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voidx-doc-"));
  try {
    const report = runSystemDoctor({
      version: "6.0.5",
      secretVault: { isEncryptedStoreReady: () => true },
      configStore: {
        data: {
          vlProviders: [{ enabled: true, status: "ok", base_url: "http://localhost:11434/v1" }],
          sttProviders: [],
        },
      },
      browser: { getStatus: () => ({ running: false, tasksSinceRestart: 0, restartLimit: 5 }) },
      userDataDir: dir,
      writeFile: true,
    });
    assert.equal(report.ok, true);
    assert.equal(report.dpapiReady, true);
    assert.equal(report.screenStaysLocal, true);
    assert.equal(report.activeVlCount, 1);
    assert.ok(fs.existsSync(path.join(dir, "readiness.json")));
    const raw = fs.readFileSync(path.join(dir, "readiness.json"), "utf8");
    assert.ok(!raw.toLowerCase().includes("obscura"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v6.0.5 AppNotesStore enforces limits, blocks OTP/banking, scrubs secrets", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voidx-notes-"));
  try {
    const store = new AppNotesStore({ filePath: path.join(dir, "notes.json") });
    store.save("Notepad", "Use monospace font");
    store.save("Chrome", "Token is sk-testsecret1234567890");
    assert.throws(() => store.save("Bank", "My OTP is 123456"));
    const chromeNotes = store.notesForWindow("Google Chrome - Docs");
    assert.equal(chromeNotes.length, 1);
    assert.ok(!chromeNotes[0].notes[0].includes("sk-testsecret1234567890"));
    store.remove("Notepad");
    assert.equal(store.list().Notepad, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v6.0.5 expanded zero-model local shortcuts & polite prefix stripping", () => {
  assert.equal(stripPolitePrefix("Please could you next tab!"), "next tab");
  assert.equal(shouldSkipModelForLocalUI("please scroll down"), true);
  assert.equal(shouldSkipModelForLocalUI("can you next tab"), true);
  assert.equal(shouldSkipModelForLocalUI("zoom in"), true);
  assert.equal(shouldSkipModelForLocalUI("undo"), true);

  assert.deepEqual(
    mapVoidXActionToOpenSky({ action: "uia_click", target: "please next tab", localFastPath: true }),
    { action: "press", text: "Ctrl+Tab" },
  );
  assert.deepEqual(
    mapVoidXActionToOpenSky({ action: "uia_click", target: "scroll up", localFastPath: true }),
    { action: "scroll", dy: -450 },
  );
  assert.deepEqual(
    mapVoidXActionToOpenSky({ action: "uia_click", target: "close tab", localFastPath: true }),
    { action: "press", text: "Ctrl+W" },
  );
  assert.deepEqual(
    mapVoidXActionToOpenSky({ action: "uia_click", target: "find", localFastPath: true }),
    { action: "press", text: "Ctrl+F" },
  );
});

test("v6.0.5 UI & IPC wiring for Double-Esc, Doctor, and App Notes (no Obscura)", () => {
  const preload = fs.readFileSync(path.join(ROOT, "app", "preload.js"), "utf8");
  const mainJs = fs.readFileSync(path.join(ROOT, "app", "main.js"), "utf8");
  const uiJs = fs.readFileSync(path.join(ROOT, "app", "voidx-ui.js"), "utf8");

  for (const ch of ["voidx:readiness", "voidx:appNotesList", "voidx:appNotesSave", "voidx:appNotesRemove"]) {
    assert.ok(preload.includes(`"${ch}"`), `preload missing ${ch}`);
    assert.ok(mainJs.includes(`ipcMain.handle("${ch}"`), `main missing ${ch}`);
  }
  assert.ok(uiJs.includes("Double-Esc"));
  assert.ok(uiJs.includes("Run Doctor"));
  assert.ok(uiJs.includes("Per-App Context Notes"));
});
