// Regression tests for RikkaHub-style Bulb Icon & Adjust Thinking Depth Slider
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  THINKING_LEVELS,
  normalizeThinkingDepth,
  shouldDropReasoning,
  SmartRouter,
} = require("../app/router");
const { VoidXConfigStore, defaultConfig } = require("../app/voidx-config");

const ROOT = path.resolve(__dirname, "..");

test("THINKING_LEVELS matches exact RikkaHub 7-step order", () => {
  assert.deepEqual(
    [...THINKING_LEVELS],
    ["off", "auto", "low", "medium", "high", "xhigh", "max"],
  );
});

test("normalizeThinkingDepth handles valid, mixed-case, and invalid values", () => {
  for (const lvl of THINKING_LEVELS) {
    assert.equal(normalizeThinkingDepth(lvl), lvl);
    assert.equal(normalizeThinkingDepth(lvl.toUpperCase()), lvl);
    assert.equal(normalizeThinkingDepth(`  ${lvl}  `), lvl);
  }
  assert.equal(normalizeThinkingDepth(""), "auto");
  assert.equal(normalizeThinkingDepth(null), "auto");
  assert.equal(normalizeThinkingDepth("ultra"), "auto");
  assert.equal(normalizeThinkingDepth("bogus"), "auto");
});

test("shouldDropReasoning detects unsupported reasoning errors", () => {
  assert.equal(
    shouldDropReasoning("Unknown parameter: 'reasoning_effort'"),
    true,
  );
  assert.equal(
    shouldDropReasoning("reasoning_effort 'xhigh' is not supported by this model"),
    true,
  );
  assert.equal(
    shouldDropReasoning("Invalid thinking parameter"),
    true,
  );
  assert.equal(shouldDropReasoning("Rate limit exceeded"), false);
});

test("VoidXConfigStore persists thinkingDepth atomically and rejects invalid input", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voidx-think-"));
  try {
    const filePath = path.join(dir, "voidx-config.json");
    assert.equal(defaultConfig().thinkingDepth, "auto");

    const store = new VoidXConfigStore({ filePath });
    assert.equal(store.data.thinkingDepth, "auto");

    for (const lvl of THINKING_LEVELS) {
      assert.equal(store.setThinkingDepth(lvl), lvl);
      const reloaded = new VoidXConfigStore({ filePath });
      assert.equal(reloaded.data.thinkingDepth, lvl);
    }

    assert.throws(() => store.setThinkingDepth("extreme"), /Invalid thinking depth/);
    assert.equal(store.data.thinkingDepth, "max");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("SmartRouter.routeChat passes thinkingDepth and downgrades max/xhigh -> high -> omit on 400", async () => {
  const calls = [];
  const provider = {
    id: "p1",
    provider_name: "FakeVL",
    base_url: "https://example.invalid/v1",
    model_name: "gpt-test",
    tier_tags: ["Normal"],
    enabled: true,
    status: "ok",
    max_output_tokens: 16384,
    detected_max_output_tokens: 16384,
  };

  const router = new SmartRouter({
    getProviders: () => [provider],
    caller: async (_p, _k, _m, _max, _sig, opts) => {
      calls.push({ ...opts });
      if (!opts.omitReasoning && opts.thinkingDepth === "max") {
        return {
          status: 400,
          error: "reasoning_effort 'max' is not supported",
          latencyMs: 5,
        };
      }
      if (!opts.omitReasoning && opts.thinkingDepth === "high") {
        return {
          status: 400,
          error: "Unknown parameter: 'reasoning_effort'",
          latencyMs: 5,
        };
      }
      return {
        status: 200,
        latencyMs: 10,
        data: { choices: [{ message: { content: "OK" } }] },
      };
    },
  });

  const res = await router.routeChat({
    messages: [{ role: "user", content: "hi" }],
    requestedTier: "Normal",
    thinkingDepth: "max",
  });

  assert.equal(res.content, "OK");
  assert.equal(res.thinkingDepthUsed, "auto");
  assert.equal(calls.length, 3);
  assert.equal(calls[0].thinkingDepth, "max");
  assert.equal(calls[0].omitReasoning, false);
  assert.equal(calls[1].thinkingDepth, "high");
  assert.equal(calls[1].omitReasoning, false);
  assert.equal(calls[2].omitReasoning, true);
});

test("UI wires bulb button, Adjust Thinking Depth slider, status chip, and IPC allowlist", () => {
  const barHtml = fs.readFileSync(path.join(ROOT, "app/bar.html"), "utf8");
  const preloadJs = fs.readFileSync(path.join(ROOT, "app/preload.js"), "utf8");
  const mainJs = fs.readFileSync(path.join(ROOT, "app/main.js"), "utf8");
  const uiJs = fs.readFileSync(path.join(ROOT, "app/voidx-ui.js"), "utf8");
  const uiCss = fs.readFileSync(path.join(ROOT, "app/voidx-ui.css"), "utf8");

  assert.match(barHtml, /id="voidx-think-btn"/);
  assert.match(barHtml, /id="vx-st-think"/);
  assert.match(barHtml, /id="voidx-think-pop"/);
  assert.match(preloadJs, /"voidx:setThinkingDepth"/);
  assert.match(mainJs, /ipcMain\.handle\("voidx:setThinkingDepth"/);
  assert.match(uiJs, /Adjust Thinking Depth/);
  assert.match(
    uiJs,
    /Not all models support depth adjustment\. Refer to the model and provider documentation\./,
  );
  assert.match(uiJs, /\["off", "auto", "low", "medium", "high", "xhigh", "max"\]/);
  assert.match(uiCss, /\.voidx-think-pop/);
  assert.match(uiCss, /\.vx-think-slider/);
  assert.match(uiCss, /\.vx-think-hero/);
});
