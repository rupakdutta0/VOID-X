// VOID-X v6.0.0 — Floating Bar Orb, Tier Pill, Status Bar, Browser Popover & 5-Tab Settings
// Uses safe DOM element builders (no raw innerHTML with untrusted text).

(() => {
  const vx = window.voidx;
  if (!vx) return;

  const TIERS = ["Auto", "Fast", "Normal", "Moderate", "Ultra", "Max"];
  const VL_PRESETS = [
    "Ollama",
    "LM Studio",
    "vLLM",
    "NVIDIA NIM",
    "Groq",
    "OpenRouter",
    "Mistral",
    "OpenAI-compatible",
  ];
  const STT_PRESETS = ["Groq", "Mistral", "OpenAI-compatible", "Localhost Whisper"];

  let state = {
    version: "6.0.2",
    selectedTier: "Auto",
    webSearchEnabled: false,
    vlProviders: [],
    sttProviders: [],
    masterPrompt: "",
    factoryMasterPrompt: "",
    immutableSecurityPrefix: "",
    maxMasterPromptChars: 24000,
    sttHint: "",
    factorySttHint: "",
    savedWorkflows: [],
    presets: {},
    browser: { running: false, visible: false, tasksSinceRestart: 0, restartLimit: 5, totalRestarts: 0, currentUrl: "" },
    security: { zeroTrustLayers: 3, bankingAutoPause: true, autoUpdateDisabled: true, dpapiReady: false },
    tempFiles: [],
    impNotes: [],
    shortcuts: { wake: "Ctrl+Space", kill: "Ctrl+Alt+X / Esc" },
    status: { orbState: "idle", tier: "Auto", model: "Ready", tokenLimit: 0, tempStep: "off", backoffSec: 0, sources: [] },
  };

  let activeTab = "vl";
  let selectedImpName = "";
  let selectedImpContent = "";
  let toastMsg = "";
  let toastErr = false;
  let backoffTimer = null;
  let backoffRemaining = 0;
  let browserErrMsg = "";
  let browserPreviewUrl = "";
  let browserSearchResults = [];
  let latestSources = [];
  let sttRec = null;

  const byId = (id) => document.getElementById(id);
  const orbEl = byId("voidx-orb");
  const tierBtn = byId("voidx-tier-pill");
  const browserBtn = byId("voidx-browser-btn");
  const liveBtn = byId("voidx-live-btn");
  const settingsBtn = byId("voidx-settings-btn");
  const panelEl = byId("voidx-panel");
  const modalEl = byId("voidx-modal");
  const browserPopEl = byId("voidx-browser-pop");
  const approvalEl = byId("voidx-approval");
  const replyEl = byId("voidx-reply");
  const promptInput = byId("prompt");

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") node.className = v;
      else if (k.startsWith("on") && typeof v === "function")
        node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === "value") node.value = v;
      else if (k === "checked") node.checked = Boolean(v);
      else node.setAttribute(k, v === true ? "" : String(v));
    }
    for (const child of children.flat()) {
      if (child == null || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  function formatTokens(num) {
    const n = Number(num || 0);
    if (!n) return "—";
    if (n >= 1048576) return "1M";
    if (n >= 1024) return `${Math.round(n / 1024)}k`;
    return String(n);
  }

  function setToast(msg, isErr = false) {
    toastMsg = msg;
    toastErr = isErr;
    renderPanel();
    setTimeout(() => {
      if (toastMsg === msg) {
        toastMsg = "";
        if (!panelEl.hidden) renderPanel();
      }
    }, 5000);
  }

  function requestResize() {
    if (typeof fit === "function") {
      try {
        fit();
        return;
      } catch {}
    }
    const bar = byId("bar");
    if (bar && window.sky?.send) {
      const w = !panelEl.hidden || !modalEl.hidden ? 500 : 480;
      bar.style.width = w + "px";
      window.sky.send("resize", w, Math.max(66, bar.offsetHeight + 4));
    }
  }

  function updateStatusBar(patch = {}) {
    const st = { ...(state.status || {}), ...patch };
    state.status = st;
    if (orbEl) orbEl.dataset.state = st.orbState || "idle";
    if (tierBtn) tierBtn.textContent = st.tier || state.selectedTier || "Auto";
    const tEl = byId("vx-st-tier");
    const mEl = byId("vx-st-model");
    const cEl = byId("vx-st-tokens");
    const sEl = byId("vx-st-step");
    const bEl = byId("vx-st-backoff");
    if (tEl) tEl.textContent = `Tier: ${st.tier || state.selectedTier || "Auto"}`;
    if (mEl) {
      mEl.textContent = `Model: ${st.model || st.message || "Ready"}`;
      mEl.title = st.message || st.model || "";
    }
    if (cEl) cEl.textContent = `Cap: ${formatTokens(st.tokenLimit)}`;
    if (sEl) sEl.textContent = `Temp: ${st.tempStep || "off"}`;
    if (bEl) {
      const sec = Number(st.backoffSec || 0);
      if (sec > 0) {
        startBackoffCountdown(sec);
      } else if (backoffRemaining <= 0) {
        bEl.hidden = true;
      }
    }
    if (Array.isArray(st.sources)) {
      latestSources = st.sources;
    }
    syncWebToggle();
    if (st.replyText !== undefined) {
      showReplyCard(st.replyText, latestSources);
    }
  }

  function syncWebToggle() {
    const on = Boolean(state.webSearchEnabled);
    if (browserBtn) {
      browserBtn.classList.toggle("active", on);
      browserBtn.setAttribute("aria-pressed", on ? "true" : "false");
      browserBtn.title = on
        ? "Web Search: ON (click to turn OFF)"
        : "Web Search: OFF (click to toggle 1-click Auto Web Search)";
    }
    const wEl = byId("vx-st-web");
    if (wEl) {
      wEl.textContent = on ? "Web: ON" : "Web: OFF";
      wEl.classList.toggle("vx-web-on", on);
    }
  }

  function openExternalSafe(url) {
    if (!url || !/^https?:\/\//i.test(url)) return;
    vx.invoke("voidx:openExternal", url).catch(() => {});
  }

  function showReplyCard(text, sources = []) {
    if (!replyEl) return;
    const msg = String(text || "").trim();
    if (!msg && (!Array.isArray(sources) || !sources.length)) {
      replyEl.hidden = true;
      replyEl.replaceChildren();
      requestResize();
      return;
    }
    const sourceRow =
      Array.isArray(sources) && sources.length
        ? el(
            "div",
            { class: "vx-sources" },
            el("span", { class: "vx-sub", style: "margin:0" }, "Sources:"),
            ...sources.slice(0, 8).map((s) =>
              el(
                "button",
                {
                  type: "button",
                  class: "vx-source-link",
                  title: s.url || "",
                  onclick: () => openExternalSafe(s.url),
                },
                s.title || s.url,
              ),
            ),
          )
        : null;
    replyEl.replaceChildren(
      el(
        "div",
        { class: "vx-head-row" },
        el("strong", {}, msg.startsWith("Error:") ? "VOID-X Error" : "VOID-X"),
        el(
          "button",
          {
            type: "button",
            class: "vx-btn",
            onclick: () => {
              replyEl.hidden = true;
              requestResize();
            },
          },
          "Dismiss",
        ),
      ),
      el("div", { class: "vx-reply-text" }, msg),
      sourceRow,
    );
    replyEl.hidden = false;
    requestResize();
  }

  function guessPresetMaxTokens(modelName) {
    const ml = String(modelName || "").toLowerCase();
    if (/(1m|gemini-2\.5|gemini-2\.0|claude-3\.7|claude-4|o3|o4|deepseek-r1)/.test(ml))
      return 65536;
    if (/(gpt-4\.1|gpt-5|sonnet|opus|qwen3|mistral-large)/.test(ml)) return 32768;
    return 16384;
  }

  function startBackoffCountdown(sec) {
    clearInterval(backoffTimer);
    backoffRemaining = sec;
    const bEl = byId("vx-st-backoff");
    const tick = () => {
      if (!bEl) return;
      if (backoffRemaining <= 0) {
        clearInterval(backoffTimer);
        bEl.hidden = true;
        return;
      }
      bEl.hidden = false;
      bEl.textContent = `Backoff: ${backoffRemaining}s`;
      backoffRemaining -= 1;
    };
    tick();
    backoffTimer = setInterval(tick, 1000);
  }

  // Sync orb state when OpenSky's bar mode changes (listening/working/done/idle)
  function hookOrbState() {
    if (!orbEl) return;
    const mo = new MutationObserver(() => {
      const bar = byId("bar");
      if (!bar) return;
      if (bar.classList.contains("listening")) {
        orbEl.dataset.state = "listening";
      } else if (state.status?.orbState && state.status.orbState !== "idle") {
        orbEl.dataset.state = state.status.orbState;
      } else {
        orbEl.dataset.state = "idle";
      }
    });
    const bar = byId("bar");
    if (bar) mo.observe(bar, { attributes: true, attributeFilter: ["class"] });
  }

  async function refreshState() {
    try {
      const next = await vx.invoke("voidx:state");
      if (next && typeof next === "object") {
        state = { ...state, ...next };
        updateStatusBar(state.status || { tier: state.selectedTier });
      }
    } catch {}
  }

  function closeAllOverlays() {
    panelEl.hidden = true;
    modalEl.hidden = true;
    browserPopEl.hidden = true;
    requestResize();
  }

  // ---------- Custom Provider Modal (+ Icon) ----------
  function openProviderModal(pool = "vl") {
    const presetNames = pool === "stt" ? STT_PRESETS : VL_PRESETS;
    const presetSel = el(
      "select",
      { class: "vx-select" },
      presetNames.map((n) => el("option", { value: n }, n)),
    );
    const nameIn = el("input", { class: "vx-input", placeholder: "Provider display name" });
    const urlIn = el("input", { class: "vx-input", placeholder: "http://localhost:11434/v1" });
    const modelIn = el("input", { class: "vx-input", placeholder: "model-name" });
    const keyIn = el("input", {
      class: "vx-input",
      type: "password",
      placeholder: "API key (stored encrypted in DPAPI; blank for localhost)",
    });
    const tiersIn = el("input", {
      class: "vx-input",
      value: pool === "stt" ? "Fast" : "Fast,Normal",
      placeholder: "Fast,Normal,Moderate,Ultra,Max",
    });
    const maxTokIn = el("input", {
      class: "vx-input",
      type: "number",
      value: "16384",
      min: "16384",
      max: "1048576",
    });
    const statusLine = el("div", { class: "vx-sub" }, "");
    const modelList = el("select", { class: "vx-select", hidden: true });
    modelList.addEventListener("change", () => {
      if (modelList.value) {
        modelIn.value = modelList.value;
        const opt = modelList.selectedOptions[0];
        if (opt?.dataset?.maxOut) maxTokIn.value = opt.dataset.maxOut;
      }
    });

    const applyPreset = () => {
      const p = state.presets?.[presetSel.value] || {};
      nameIn.value = presetSel.value;
      urlIn.value = p.base_url || "";
      modelIn.value = pool === "stt" ? p.default_stt_model || "whisper-1" : p.default_model || "";
      maxTokIn.value = String(guessPresetMaxTokens(modelIn.value));
      if (Array.isArray(p.tier_tags)) tiersIn.value = p.tier_tags.join(",");
    };
    presetSel.addEventListener("change", applyPreset);
    applyPreset();

    const fetchBtn = el(
      "button",
      {
        type: "button",
        class: "vx-btn",
        onclick: async () => {
          statusLine.textContent = "Fetching models…";
          try {
            const list = await vx.invoke("voidx:providerFetchModels", {
              pool,
              provider: { base_url: urlIn.value, model_name: modelIn.value },
              apiKey: keyIn.value,
            });
            modelList.replaceChildren();
            for (const m of list || []) {
              const o = el("option", { value: m.id }, `${m.id} (${formatTokens(m.detected_max_output_tokens)})`);
              o.dataset.maxOut = String(m.detected_max_output_tokens || 16384);
              modelList.append(o);
            }
            modelList.hidden = !list?.length;
            statusLine.textContent = `Found ${list?.length || 0} models.`;
          } catch (err) {
            statusLine.textContent = `Fetch failed: ${err.message || err}`;
          }
        },
      },
      "Fetch Models",
    );

    const testBtn = el(
      "button",
      {
        type: "button",
        class: "vx-btn",
        onclick: async () => {
          statusLine.textContent = "Testing latency…";
          try {
            const res = await vx.invoke("voidx:providerTest", {
              pool,
              provider: {
                preset: presetSel.value,
                provider_name: nameIn.value,
                base_url: urlIn.value,
                model_name: modelIn.value,
              },
              apiKey: keyIn.value,
            });
            if (res.ok) {
              if (res.detectedMaxOutputTokens) maxTokIn.value = String(res.detectedMaxOutputTokens);
              statusLine.textContent = `OK (${res.latencyMs}ms, max ${formatTokens(res.detectedMaxOutputTokens)})`;
            } else {
              statusLine.textContent = `Failed (HTTP ${res.statusCode}): ${res.error}`;
            }
          } catch (err) {
            statusLine.textContent = `Error: ${err.message || err}`;
          }
        },
      },
      "Test Latency",
    );

    const saveBtn = el(
      "button",
      {
        type: "button",
        class: "vx-btn pri",
        onclick: async () => {
          try {
            const tier_tags = tiersIn.value
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
            await vx.invoke("voidx:providerSave", {
              pool,
              provider: {
                preset: presetSel.value,
                provider_name: nameIn.value || presetSel.value,
                base_url: urlIn.value,
                model_name: modelIn.value,
                tier_tags,
                max_output_tokens: Number(maxTokIn.value) || 16384,
                detected_max_output_tokens: Number(maxTokIn.value) || 16384,
                enabled: true,
              },
              apiKey: keyIn.value,
            });
            modalEl.hidden = true;
            await refreshState();
            setToast(`Saved ${pool.toUpperCase()} provider '${nameIn.value}'.`);
          } catch (err) {
            statusLine.textContent = `Save failed: ${err.message || err}`;
          }
        },
      },
      "Save (Encrypted)",
    );

    modalEl.replaceChildren(
      el(
        "div",
        { class: "vx-head-row" },
        el("strong", {}, pool === "stt" ? "Add STT Speech Provider" : "Add Custom VL Provider"),
        el("button", { type: "button", class: "vx-btn", onclick: () => { modalEl.hidden = true; requestResize(); } }, "Close"),
      ),
      el("label", { class: "vx-field" }, "Preset", presetSel),
      el("div", { class: "vx-grid-2" },
        el("label", { class: "vx-field" }, "Name", nameIn),
        el("label", { class: "vx-field" }, "Max Output Tokens (16k–1M)", maxTokIn),
      ),
      el("label", { class: "vx-field" }, "Base URL", urlIn),
      el("label", { class: "vx-field" }, "Model", modelIn),
      modelList,
      el("label", { class: "vx-field" }, "Tiers", tiersIn),
      el("label", { class: "vx-field" }, "API Key (DPAPI encrypted, never plain text)", keyIn),
      el("div", { class: "vx-row" },
        el("div", { class: "vx-row" }, fetchBtn, testBtn),
        saveBtn,
      ),
      statusLine,
    );
    modalEl.hidden = false;
    requestResize();
  }

  // ---------- 5 Settings Tabs ----------
  function renderProvidersTab(pool) {
    const list = pool === "stt" ? state.sttProviders : state.vlProviders;
    const head = el(
      "div",
      { class: "vx-head-row" },
      el(
        "div",
        {},
        el("strong", {}, pool === "stt" ? "External STT Speech Pool" : "VL AI Providers (Localhost + Cloud)"),
        el(
          "div",
          { class: "vx-sub" },
          pool === "stt"
            ? "Audio stays in RAM only (zero disk writes). No inbuilt Whisper bundled."
            : "No inbuilt heavy VL weights bundled. Connect Ollama, LM Studio, vLLM, or Cloud APIs.",
        ),
      ),
      el("button", { type: "button", class: "vx-btn pri", onclick: () => openProviderModal(pool) }, "+ Add"),
    );

    const cards = (list || []).map((p) => {
      const statusBadge = el(
        "span",
        { class: p.status === "invalid_key" ? "vx-badge-bad" : "vx-badge-ok" },
        p.status === "invalid_key" ? "invalid_key" : "ok",
      );
      return el(
        "div",
        { class: "vx-card" },
        el(
          "div",
          { class: "vx-row" },
          el("strong", {}, `${p.provider_name} (${p.preset})`),
          statusBadge,
        ),
        el(
          "div",
          { class: "vx-sub" },
          `${p.model_name} · ${p.base_url} · Max ${formatTokens(p.detected_max_output_tokens)} · ${(p.tier_tags || []).join("/")}` +
            (p.last_latency_ms != null ? ` · ${p.last_latency_ms}ms` : ""),
        ),
        el(
          "div",
          { class: "vx-row", style: "margin-top:6px" },
          el(
            "label",
            { style: "font-size:11px;display:flex;align-items:center;gap:4px" },
            el("input", {
              type: "checkbox",
              checked: p.enabled,
              onchange: async (e) => {
                await vx.invoke("voidx:providerToggle", { pool, id: p.id, enabled: e.target.checked });
                await refreshState();
                renderPanel();
              },
            }),
            "Enabled",
          ),
          el(
            "div",
            { class: "vx-row" },
            el(
              "button",
              {
                type: "button",
                class: "vx-btn",
                onclick: async () => {
                  const res = await vx.invoke("voidx:providerTest", { pool, provider: p });
                  await refreshState();
                  setToast(
                    res.ok
                      ? `${p.provider_name}: OK (${res.latencyMs}ms)`
                      : `${p.provider_name}: Failed HTTP ${res.statusCode} ${res.error}`,
                    !res.ok,
                  );
                },
              },
              "Test",
            ),
            el(
              "button",
              {
                type: "button",
                class: "vx-btn bad",
                onclick: async () => {
                  await vx.invoke("voidx:providerDelete", { pool, id: p.id });
                  await refreshState();
                  setToast(`Removed ${p.provider_name}.`);
                },
              },
              "Delete",
            ),
          ),
        ),
      );
    });

    if (!cards.length) {
      cards.push(
        el("div", { class: "vx-card vx-sub" }, "No providers added yet. Click '+ Add' to connect localhost or a Cloud API."),
      );
    }
    return [head, ...cards];
  }

  function renderPromptsTab() {
    const promptArea = el("textarea", {
      class: "vx-textarea",
      maxlength: String(state.maxMasterPromptChars || 24000),
      placeholder: "Custom Master Prompt (12,000+ chars supported)…",
    });
    promptArea.value = state.masterPrompt || state.factoryMasterPrompt || "";

    const countEl = el(
      "span",
      { class: "vx-sub" },
      `${promptArea.value.length} / ${state.maxMasterPromptChars || 24000} chars`,
    );
    promptArea.addEventListener("input", () => {
      countEl.textContent = `${promptArea.value.length} / ${state.maxMasterPromptChars || 24000} chars`;
    });

    const sttArea = el("textarea", {
      class: "vx-textarea",
      style: "min-height:54px",
      maxlength: "1200",
    });
    sttArea.value = state.sttHint || state.factorySttHint || "";

    const secPreview = el(
      "div",
      { class: "vx-log-box" },
      state.immutableSecurityPrefix || "[IMMUTABLE ZERO-TRUST SECURITY POLICY]",
    );

    return [
      el("div", { class: "vx-card" },
        el("strong", {}, "Step 1 — Inbuilt Prompt Security (Non-Editable Top Prefix)"),
        el("div", { class: "vx-sub", style: "margin-bottom:4px" }, "Always injected above every API call in code."),
        secPreview,
      ),
      el("div", { class: "vx-card" },
        el("div", { class: "vx-row" }, el("strong", {}, "Master Prompt (12,000+ chars limit)"), countEl),
        promptArea,
        el("div", { class: "vx-row", style: "margin-top:6px" },
          el("button", {
            type: "button",
            class: "vx-btn pri",
            onclick: async () => {
              await vx.invoke("voidx:promptSave", promptArea.value);
              await refreshState();
              setToast("Master Prompt saved.");
            },
          }, "Save Prompt"),
          el("button", {
            type: "button",
            class: "vx-btn",
            onclick: async () => {
              const def = await vx.invoke("voidx:promptReset");
              promptArea.value = def;
              countEl.textContent = `${def.length} / ${state.maxMasterPromptChars || 24000} chars`;
              await refreshState();
              setToast("Master Prompt reset to factory default.");
            },
          }, "Reset to Default"),
        ),
      ),
      el("div", { class: "vx-card" },
        el("strong", {}, "STT Multilingual Hint (EN / HI / BN / Hinglish)"),
        sttArea,
        el("div", { class: "vx-row", style: "margin-top:6px" },
          el("button", {
            type: "button",
            class: "vx-btn pri",
            onclick: async () => {
              await vx.invoke("voidx:sttHintSave", sttArea.value);
              await refreshState();
              setToast("STT Hint saved.");
            },
          }, "Save Hint"),
          el("button", {
            type: "button",
            class: "vx-btn",
            onclick: async () => {
              const def = await vx.invoke("voidx:sttHintReset");
              sttArea.value = def;
              await refreshState();
              setToast("STT Hint reset to default.");
            },
          }, "Reset Hint"),
        ),
      ),
    ];
  }

  function renderImpVaultTab() {
    const titleIn = el("input", {
      class: "vx-input",
      placeholder: "Note name (e.g. server-settings)",
      value: selectedImpName,
      oninput: (e) => {
        selectedImpName = e.target.value;
      },
    });
    const bodyArea = el("textarea", {
      class: "vx-textarea",
      placeholder: "Permanent note content (OTP/banking blocked; secrets as references only)…",
      oninput: (e) => {
        selectedImpContent = e.target.value;
      },
    });
    bodyArea.value = selectedImpContent;

    const noteItems = (state.impNotes || []).map((n) =>
      el("div", { class: "vx-row", style: "margin-bottom:4px" },
        el("button", {
          type: "button",
          class: "vx-btn",
          style: "flex:1;text-align:left",
          onclick: async () => {
            const text = await vx.invoke("voidx:impRead", n.name);
            selectedImpName = n.name;
            selectedImpContent = text;
            renderPanel();
          },
        }, n.name),
        el("button", {
          type: "button",
          class: "vx-btn bad",
          onclick: async () => {
            await vx.invoke("voidx:impDelete", n.name);
            if (selectedImpName === n.name) { selectedImpName = ""; selectedImpContent = ""; }
            await refreshState();
            setToast(`Deleted ${n.name}.`);
          },
        }, "×"),
      ),
    );

    const resumeIn = el("input", { class: "vx-input", placeholder: "Temp file name to resume after crash…" });
    return [
      el("div", { class: "vx-card" },
        el("strong", {}, "Imp Vault (Desktop\\voidx-imp\\ — Never Auto-Deleted)"),
        el("div", { style: "margin-top:6px" }, noteItems.length ? noteItems : el("div", { class: "vx-sub" }, "No Imp Vault notes yet.")),
        titleIn,
        bodyArea,
        el("div", { class: "vx-row", style: "margin-top:6px" },
          el("button", {
            type: "button",
            class: "vx-btn pri",
            onclick: async () => {
              try {
                await vx.invoke("voidx:impSave", { name: titleIn.value, content: bodyArea.value });
                await refreshState();
                setToast("Imp Vault note saved.");
              } catch (err) {
                setToast(err.message || String(err), true);
              }
            },
          }, "Save Note"),
        ),
      ),
      el("div", { class: "vx-card" },
        el("strong", {}, "Temp Scratchpad (Desktop\\voidx-temp\\ — 30-day auto-delete)"),
        el("div", { class: "vx-sub" }, `${(state.tempFiles || []).length} temp file(s). Created only on explicit trigger phrases.`),
        el("div", { class: "vx-row", style: "margin-top:6px" },
          resumeIn,
          el("button", {
            type: "button",
            class: "vx-btn",
            onclick: async () => {
              try {
                const res = await vx.invoke("voidx:tempResume", resumeIn.value);
                setToast(`Resumed temp file: ${res.slug}`);
              } catch (err) {
                setToast(err.message || String(err), true);
              }
            },
          }, "Resume"),
        ),
      ),
    ];
  }

  function renderSecurityTab() {
    const br = state.browser || {};
    const sec = state.security || {};
    const wfName = el("input", { class: "vx-input", placeholder: "Workflow name" });
    const wfSteps = el("textarea", {
      class: "vx-textarea",
      style: "min-height:60px",
      placeholder: '[{"action":"browser_open","url":"https://{{site}}"}]',
    });
    const logBox = el("div", { class: "vx-log-box" }, "Click 'Load Logs' to inspect masked audit logs.");

    return [
      el("div", { class: "vx-card" },
        el("strong", {}, "Hard-Coded 3-Layer Zero-Trust Security"),
        el("div", { class: "vx-sub" },
          `Layers: ${sec.zeroTrustLayers || 3} (NON-EDITABLE) · Banking Auto-Pause: ON · Auto-Update: ${sec.autoUpdateDisabled ? "HARD-OFF" : "ON"} · DPAPI Vault: ${sec.dpapiReady ? "READY" : "UNAVAILABLE"}`,
        ),
      ),
      el("div", { class: "vx-card" },
        el("strong", {}, "Private Playwright Chromium Status"),
        el("div", { class: "vx-sub" },
          `Tasks: ${br.tasksSinceRestart || 0}/${br.restartLimit || 5} before full process restart · Total restarts: ${br.totalRestarts || 0} · Running: ${br.running ? "Yes" : "No"}`,
        ),
        el("div", { class: "vx-row", style: "margin-top:6px" },
          el("button", {
            type: "button",
            class: "vx-btn",
            onclick: async () => {
              await vx.invoke("voidx:browserRestart");
              await refreshState();
              setToast("Private browser restarted cleanly.");
            },
          }, "Restart Now"),
          el("button", {
            type: "button",
            class: "vx-btn bad",
            onclick: async () => {
              await vx.invoke("voidx:browserClose");
              await refreshState();
              setToast("Private browser wiped & closed.");
            },
          }, "Wipe & Close"),
        ),
      ),
      el("div", { class: "vx-card" },
        el("strong", {}, `Saved Workflows (${(state.savedWorkflows || []).length})`),
        ...(state.savedWorkflows || []).map((w) =>
          el("div", { class: "vx-row", style: "margin-top:4px" },
            el("span", {}, `${w.name} (${(w.steps || []).length} steps)`),
            el("button", {
              type: "button",
              class: "vx-btn bad",
              onclick: async () => {
                await vx.invoke("voidx:workflowDelete", w.id);
                await refreshState();
                setToast(`Deleted workflow '${w.name}'.`);
              },
            }, "Delete"),
          ),
        ),
        wfName,
        wfSteps,
        el("button", {
          type: "button",
          class: "vx-btn pri",
          style: "margin-top:4px",
          onclick: async () => {
            try {
              const steps = JSON.parse(wfSteps.value || "[]");
              await vx.invoke("voidx:workflowSave", { name: wfName.value, steps });
              await refreshState();
              setToast(`Saved workflow '${wfName.value}'.`);
            } catch (err) {
              setToast(err.message || String(err), true);
            }
          },
        }, "Save Workflow"),
      ),
      el("div", { class: "vx-card" },
        el("div", { class: "vx-row" },
          el("strong", {}, "Shortcuts & Audit Log"),
          el("button", {
            type: "button",
            class: "vx-btn",
            onclick: async () => {
              const lines = await vx.invoke("voidx:auditRecent", 20);
              logBox.textContent = lines?.length ? lines.join("\n") : "(empty)";
            },
          }, "Load Logs"),
        ),
        el("div", { class: "vx-sub", style: "margin:4px 0" },
          `Wake/Voice: ${state.shortcuts?.wake || "Ctrl+Space"} · Emergency Stop: ${state.shortcuts?.kill || "Ctrl+Alt+X / Esc"}`,
        ),
        logBox,
        el("button", {
          type: "button",
          class: "vx-btn",
          style: "margin-top:6px",
          onclick: () => {
            panelEl.hidden = true;
            byId("gear")?.click();
          },
        }, "Open Base Settings"),
      ),
    ];
  }

  function renderPanel() {
    if (panelEl.hidden) return;
    const tabs = [
      ["vl", "1. VL Providers"],
      ["stt", "2. STT Pool"],
      ["prompts", "3. Prompts"],
      ["imp", "4. Imp Vault"],
      ["security", "5. Security"],
    ];
    const bar = el(
      "div",
      { class: "vx-tabs" },
      tabs.map(([id, label]) =>
        el(
          "button",
          {
            type: "button",
            class: `vx-tab ${activeTab === id ? "active" : ""}`,
            onclick: () => {
              activeTab = id;
              renderPanel();
            },
          },
          label,
        ),
      ),
    );
    let body = [];
    if (activeTab === "vl") body = renderProvidersTab("vl");
    else if (activeTab === "stt") body = renderProvidersTab("stt");
    else if (activeTab === "prompts") body = renderPromptsTab();
    else if (activeTab === "imp") body = renderImpVaultTab();
    else body = renderSecurityTab();

    const toast = toastMsg ? el("div", { class: `vx-toast ${toastErr ? "err" : ""}` }, toastMsg) : null;
    panelEl.replaceChildren(
      el("div", { class: "vx-head-row" },
        el("strong", {}, `VOID-X v${state.version || "6.0.2"} Settings`),
        el("button", { type: "button", class: "vx-btn", onclick: closeAllOverlays }, "Close"),
      ),
      bar,
      ...body,
      toast,
    );
    requestResize();
  }

  async function refreshBrowserPreview() {
    try {
      const dataUrl = await vx.invoke("voidx:browserPreview");
      browserPreviewUrl = typeof dataUrl === "string" ? dataUrl : "";
    } catch {
      browserPreviewUrl = "";
    }
  }

  function renderBrowserPopover() {
    const br = state.browser || {};
    const searchIn = el("input", { class: "vx-input", placeholder: "Search the web (DuckDuckGo, no key)…" });
    const urlIn = el("input", { class: "vx-input", placeholder: "https://example.com" });
    const previewImg = browserPreviewUrl
      ? el("img", { class: "vx-live-preview", src: browserPreviewUrl, alt: "Live Browser View" })
      : null;
    const searchList = browserSearchResults.length
      ? el(
          "div",
          { class: "vx-sources" },
          el("span", { class: "vx-sub", style: "margin:0" }, "Results:"),
          ...browserSearchResults.map((r) =>
            el(
              "button",
              {
                type: "button",
                class: "vx-source-link",
                title: r.url || "",
                onclick: () => openExternalSafe(r.url),
              },
              r.title || r.url,
            ),
          ),
        )
      : null;

    const searchBtn = el("button", {
      type: "button",
      class: "vx-btn pri",
      onclick: async () => {
        try {
          browserErrMsg = "";
          const res = await vx.invoke("voidx:webSearch", searchIn.value, { maxResults: 5 });
          browserSearchResults = Array.isArray(res?.results) ? res.results : [];
          renderBrowserPopover();
        } catch (err) {
          browserErrMsg = err.message || String(err);
          renderBrowserPopover();
        }
      },
    }, "Search");
    searchIn.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        searchBtn.click();
      }
    });
    const openUrlBtn = el("button", {
      type: "button",
      class: "vx-btn pri",
      onclick: async () => {
        try {
          browserErrMsg = "";
          await vx.invoke("voidx:browserOpen", urlIn.value);
          await refreshState();
          await refreshBrowserPreview();
          renderBrowserPopover();
        } catch (err) {
          browserErrMsg = err.message || String(err);
          renderBrowserPopover();
        }
      },
    }, "Open");
    urlIn.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        openUrlBtn.click();
      }
    });

    browserPopEl.replaceChildren(
      el("div", { class: "vx-head-row" },
        el("strong", {}, "Private Browser & Live View"),
        el("button", { type: "button", class: "vx-btn", onclick: () => { browserErrMsg = ""; browserPopEl.hidden = true; requestResize(); } }, "Close"),
      ),
      el("div", { class: "vx-sub" },
        `Status: ${br.running ? "Running" : "Idle"} · Mode: ${br.visible ? "Visible Window" : "Headless"} · Tasks: ${br.tasksSinceRestart || 0}/${br.restartLimit || 5} · Restarts: ${br.totalRestarts || 0}`,
      ),
      el("div", { class: "vx-sub" }, br.currentUrl ? `Current: ${br.currentUrl}` : "Personal Chrome/Edge profile never touched."),
      browserErrMsg ? el("div", { class: "vx-toast err" }, browserErrMsg) : null,
      el("div", { class: "vx-row", style: "margin-top:6px" }, searchIn, searchBtn),
      searchList,
      el("div", { class: "vx-row", style: "margin-top:6px" }, urlIn, openUrlBtn),
      previewImg,
      el("div", { class: "vx-row", style: "margin-top:6px;flex-wrap:wrap" },
        el("button", {
          type: "button",
          class: "vx-btn",
          onclick: async () => {
            await refreshBrowserPreview();
            renderBrowserPopover();
          },
        }, "Refresh View"),
        el("button", {
          type: "button",
          class: "vx-btn",
          onclick: async () => {
            try {
              browserErrMsg = "";
              await vx.invoke("voidx:browserSetVisible", !br.visible);
              await refreshState();
              await refreshBrowserPreview();
              renderBrowserPopover();
            } catch (err) {
              browserErrMsg = err.message || String(err);
              renderBrowserPopover();
            }
          },
        }, br.visible ? "Hide Window" : "Show Window"),
        el("button", {
          type: "button",
          class: "vx-btn",
          onclick: async () => {
            browserErrMsg = "";
            browserPreviewUrl = "";
            await vx.invoke("voidx:browserRestart");
            await refreshState();
            renderBrowserPopover();
          },
        }, "Restart"),
        el("button", {
          type: "button",
          class: "vx-btn bad",
          onclick: async () => {
            browserErrMsg = "";
            browserPreviewUrl = "";
            browserSearchResults = [];
            await vx.invoke("voidx:browserClose");
            await refreshState();
            renderBrowserPopover();
          },
        }, "Wipe & Close"),
      ),
    );
    requestResize();
  }

  // ---------- RAM-only PCM -> 16-bit Mono WAV Recorder for External STT Pool ----------
  function encodePcmToWav(floatChunks, sampleRate) {
    let totalLen = 0;
    for (const c of floatChunks) totalLen += c.length;
    const pcm = new Float32Array(totalLen);
    let offset = 0;
    for (const c of floatChunks) {
      pcm.set(c, offset);
      offset += c.length;
    }
    const targetRate = 16000;
    const ratio = sampleRate / targetRate;
    const outLen = Math.max(1, Math.floor(pcm.length / ratio));
    const buf = new ArrayBuffer(44 + outLen * 2);
    const view = new DataView(buf);
    const writeStr = (pos, s) => {
      for (let i = 0; i < s.length; i++) view.setUint8(pos + i, s.charCodeAt(i));
    };
    writeStr(0, "RIFF");
    view.setUint32(4, 36 + outLen * 2, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, targetRate, true);
    view.setUint32(28, targetRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, "data");
    view.setUint32(40, outLen * 2, true);
    for (let i = 0; i < outLen; i++) {
      const idx = Math.min(pcm.length - 1, Math.floor(i * ratio));
      const s = Math.max(-1, Math.min(1, pcm[idx]));
      view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return new Uint8Array(buf);
  }

  async function stopSttRecording(transcribe = true) {
    if (!sttRec) return;
    const rec = sttRec;
    sttRec = null;
    try { rec.node?.disconnect(); } catch {}
    try { rec.source?.disconnect(); } catch {}
    try { rec.stream?.getTracks().forEach((t) => t.stop()); } catch {}
    try { await rec.ctx?.close(); } catch {}
    if (orbEl) {
      orbEl.style.setProperty("--orb-scale", "1");
      orbEl.dataset.state = "idle";
    }
    if (!transcribe || !rec.chunks.length) return;
    try {
      updateStatusBar({ orbState: "thinking", message: "Transcribing (RAM WAV)…" });
      const wav = encodePcmToWav(rec.chunks, rec.sampleRate || 16000);
      const res = await vx.invoke("voidx:sttTranscribe", wav);
      const text = String(res?.text || "").trim();
      if (text && promptInput) {
        promptInput.value = text;
        const hasEnabledVL = (state.vlProviders || []).some((p) => p.enabled && p.status !== "invalid_key");
        if (hasEnabledVL) {
          promptInput.value = "";
          vx.invoke("voidx:run", text).catch((err) => {
            updateStatusBar({ orbState: "idle", message: err.message || String(err), replyText: `Error: ${err.message || err}` });
          });
        } else {
          updateStatusBar({ orbState: "idle", message: "Transcribed — add a VL provider to run" });
        }
      } else {
        updateStatusBar({ orbState: "idle", message: "No speech detected" });
      }
    } catch (err) {
      updateStatusBar({
        orbState: "idle",
        message: "STT failed",
        replyText: `Error: ${err.message || err}`,
      });
    }
  }

  async function toggleSttRecording() {
    if (sttRec) {
      await stopSttRecording(true);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      let ctx;
      try {
        ctx = new AudioContext({ sampleRate: 16000 });
      } catch {
        // Bluetooth/USB headsets on Windows may reject fixed 16k sample rates.
        ctx = new AudioContext();
      }
      const source = ctx.createMediaStreamSource(stream);
      const node = ctx.createScriptProcessor(4096, 1, 1);
      const chunks = [];
      node.onaudioprocess = (ev) => {
        const inputData = ev.inputBuffer.getChannelData(0);
        chunks.push(new Float32Array(inputData));
        let sum = 0;
        for (let i = 0; i < inputData.length; i += 8) sum += inputData[i] * inputData[i];
        const rms = Math.sqrt(sum / Math.max(1, inputData.length / 8));
        if (orbEl) {
          orbEl.style.setProperty("--orb-scale", String(Math.min(1.28, 1 + rms * 2.2)));
        }
      };
      source.connect(node);
      node.connect(ctx.destination);
      sttRec = { stream, ctx, source, node, chunks, sampleRate: ctx.sampleRate || 16000 };
      updateStatusBar({ orbState: "listening", message: "Listening (RAM WAV)… click Mic to stop" });
    } catch (err) {
      updateStatusBar({
        orbState: "idle",
        message: "Mic unavailable",
        replyText: `Error: Microphone failed — ${err.message || err}`,
      });
    }
  }

  // Event bindings
  if (tierBtn) {
    tierBtn.addEventListener("click", async () => {
      const idx = TIERS.indexOf(state.selectedTier || "Auto");
      const nextTier = TIERS[(idx + 1) % TIERS.length];
      try {
        await vx.invoke("voidx:setTier", nextTier);
        state.selectedTier = nextTier;
        updateStatusBar({ tier: nextTier });
      } catch {}
    });
  }

  // 1-Click Web Search ON/OFF Toggle (🌐) — Hermes / Ollama / LM Studio style
  if (browserBtn) {
    browserBtn.addEventListener("click", async () => {
      const nextOn = !Boolean(state.webSearchEnabled);
      try {
        await vx.invoke("voidx:setWebSearch", nextOn);
        state.webSearchEnabled = nextOn;
        syncWebToggle();
        updateStatusBar({
          message: nextOn ? "Web Search ON" : "Web Search OFF",
        });
      } catch {}
    });
  }

  // Private Browser & Live View Popover (🖥)
  if (liveBtn) {
    liveBtn.addEventListener("click", async () => {
      panelEl.hidden = true;
      modalEl.hidden = true;
      browserPopEl.hidden = !browserPopEl.hidden;
      if (!browserPopEl.hidden) {
        browserErrMsg = "";
        await refreshState();
        await refreshBrowserPreview();
        renderBrowserPopover();
      } else {
        requestResize();
      }
    });
  }

  if (settingsBtn) {
    settingsBtn.addEventListener("click", async () => {
      browserPopEl.hidden = true;
      modalEl.hidden = true;
      const openSettings = byId("settings");
      if (openSettings && !openSettings.hidden) {
        byId("gear")?.click();
      }
      panelEl.hidden = !panelEl.hidden;
      if (!panelEl.hidden) {
        await refreshState();
        renderPanel();
      } else {
        requestResize();
      }
    });
  }

  // Wire Mic button (#go) to external STT Pool ONLY when enabled & input box is empty;
  // typed chat ALWAYS works even when STT Pool is completely empty!
  const goBtn = byId("go");
  if (goBtn && promptInput) {
    goBtn.addEventListener(
      "click",
      (ev) => {
        const hasText = Boolean(promptInput.value.trim());
        const hasEnabledSTT = (state.sttProviders || []).some(
          (p) => p.enabled && p.status !== "invalid_key",
        );
        if (!hasText && (sttRec || hasEnabledSTT)) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
          toggleSttRecording();
        }
      },
      true,
    );
  }

  // Hook Stop button to abort VOID-X agent, PowerShell & active RAM STT recording immediately
  const stopBtn = byId("stop");
  if (stopBtn) {
    stopBtn.addEventListener("click", () => {
      stopSttRecording(false).catch(() => {});
      vx.invoke("voidx:stop").catch(() => {});
    });
  }

  // Route command form submit to VOID-X Agent ONLY when custom VL providers are enabled;
  // STT is 100% optional — typed chat ALWAYS goes straight to VL!
  const cmdForm = byId("command");
  if (cmdForm && promptInput) {
    cmdForm.addEventListener(
      "submit",
      (ev) => {
        const text = promptInput.value.trim();
        const hasEnabledVL = (state.vlProviders || []).some((p) => p.enabled && p.status !== "invalid_key");
        if (text && hasEnabledVL) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
          promptInput.value = "";
          vx.invoke("voidx:run", text).catch((err) => {
            updateStatusBar({
              orbState: "idle",
              message: err.message || String(err),
              replyText: `Error: ${err.message || err}`,
            });
          });
        }
      },
      true,
    );
  }

  // Push events from main process
  vx.on("voidx:status", (patch) => {
    updateStatusBar(patch || {});
  });

  vx.on("voidx:approval", ({ id, reason }) => {
    approvalEl.replaceChildren(
      el("div", { class: "vx-card" },
        el("strong", {}, "⚠ VOID-X Approval Required"),
        el("div", { class: "vx-sub", style: "margin:4px 0" }, reason || "Sensitive action requested."),
        el("div", { class: "vx-row" },
          el("button", {
            type: "button",
            class: "vx-btn pri",
            onclick: () => {
              approvalEl.hidden = true;
              vx.invoke("voidx:approvalReply", { id, approved: true });
              requestResize();
            },
          }, "Approve"),
          el("button", {
            type: "button",
            class: "vx-btn bad",
            onclick: () => {
              approvalEl.hidden = true;
              vx.invoke("voidx:approvalReply", { id, approved: false });
              requestResize();
            },
          }, "Deny"),
        ),
      ),
    );
    approvalEl.hidden = false;
    requestResize();
  });

  hookOrbState();
  refreshState();
})();
