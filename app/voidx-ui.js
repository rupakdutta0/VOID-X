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
    version: "6.0.0",
    selectedTier: "Auto",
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
    browser: { running: false, tasksSinceRestart: 0, restartLimit: 5, totalRestarts: 0, currentUrl: "" },
    security: { zeroTrustLayers: 3, bankingAutoPause: true, autoUpdateDisabled: true, dpapiReady: false },
    tempFiles: [],
    impNotes: [],
    shortcuts: { wake: "Ctrl+Space", kill: "Ctrl+Alt+X / Esc" },
    status: { orbState: "idle", tier: "Auto", model: "Ready", tokenLimit: 0, tempStep: "off", backoffSec: 0 },
  };

  let activeTab = "vl";
  let selectedImpName = "";
  let selectedImpContent = "";
  let toastMsg = "";
  let toastErr = false;
  let backoffTimer = null;
  let backoffRemaining = 0;

  const byId = (id) => document.getElementById(id);
  const orbEl = byId("voidx-orb");
  const tierBtn = byId("voidx-tier-pill");
  const browserBtn = byId("voidx-browser-btn");
  const settingsBtn = byId("voidx-settings-btn");
  const panelEl = byId("voidx-panel");
  const modalEl = byId("voidx-modal");
  const browserPopEl = byId("voidx-browser-pop");
  const approvalEl = byId("voidx-approval");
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
    const titleIn = el("input", { class: "vx-input", placeholder: "Note name (e.g. server-settings)", value: selectedImpName });
    const bodyArea = el("textarea", { class: "vx-textarea", placeholder: "Permanent note content (OTP/banking blocked; secrets as references only)…" });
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
        }, "Open OpenSky Base Settings"),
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
        el("strong", {}, `VOID-X v${state.version || "6.0.0"} Settings`),
        el("button", { type: "button", class: "vx-btn", onclick: closeAllOverlays }, "Close"),
      ),
      bar,
      ...body,
      toast,
    );
    requestResize();
  }

  function renderBrowserPopover() {
    const br = state.browser || {};
    const urlIn = el("input", { class: "vx-input", placeholder: "https://example.com" });
    browserPopEl.replaceChildren(
      el("div", { class: "vx-head-row" },
        el("strong", {}, "Private Playwright Chromium"),
        el("button", { type: "button", class: "vx-btn", onclick: () => { browserPopEl.hidden = true; requestResize(); } }, "Close"),
      ),
      el("div", { class: "vx-sub" },
        `Status: ${br.running ? "Running" : "Idle"} · Tasks: ${br.tasksSinceRestart || 0}/${br.restartLimit || 5} · Restarts: ${br.totalRestarts || 0}`,
      ),
      el("div", { class: "vx-sub" }, br.currentUrl ? `Current: ${br.currentUrl}` : "Personal Chrome/Edge profile never touched."),
      el("div", { class: "vx-row", style: "margin-top:6px" },
        urlIn,
        el("button", {
          type: "button",
          class: "vx-btn pri",
          onclick: async () => {
            try {
              await vx.invoke("voidx:browserOpen", urlIn.value);
              await refreshState();
              renderBrowserPopover();
            } catch (err) {
              setToast(err.message || String(err), true);
            }
          },
        }, "Open"),
      ),
      el("div", { class: "vx-row", style: "margin-top:6px" },
        el("button", { type: "button", class: "vx-btn", onclick: async () => { await vx.invoke("voidx:browserRestart"); await refreshState(); renderBrowserPopover(); } }, "Restart Process"),
        el("button", { type: "button", class: "vx-btn bad", onclick: async () => { await vx.invoke("voidx:browserClose"); await refreshState(); renderBrowserPopover(); } }, "Wipe & Close"),
      ),
    );
    requestResize();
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

  if (browserBtn) {
    browserBtn.addEventListener("click", async () => {
      panelEl.hidden = true;
      modalEl.hidden = true;
      browserPopEl.hidden = !browserPopEl.hidden;
      if (!browserPopEl.hidden) {
        await refreshState();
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

  // Hook Stop button to also abort VOID-X agent + PowerShell immediately
  const stopBtn = byId("stop");
  if (stopBtn) {
    stopBtn.addEventListener("click", () => {
      vx.invoke("voidx:stop").catch(() => {});
    });
  }

  // Route command form submit to VOID-X Agent ONLY when custom VL providers are enabled;
  // otherwise seamlessly let OpenSky's native command pipeline handle it.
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
            updateStatusBar({ orbState: "idle", message: err.message || String(err) });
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
