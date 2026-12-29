# Third-Party Notices & Fork Attribution

**VOID-X v6.0.0 is built directly on top of OpenSky (NOT built from scratch).**

- **Upstream Repository:** [`saadkamal/opensky`](https://github.com/saadkamal/opensky)
- **Upstream Version:** `0.9.19`
- **Base Commit:** `84ee4f2` (28 Dec 2026)
- **License:** MIT License
- **Upstream Copyright:** Copyright (c) 2026 Saad Kamal and Opensky contributors

### VOID-X v6.0.0 Modifications (MIT License)
- Preserved OpenSky MIT License, copyright notice, Electron + JS + C# (`opensky-controls.exe`) base, and click-through overlay
- Kept official OpenSky auto-update HARD-DISABLED (`app/updates.js`) so upstream updates cannot overwrite VOID-X
- **No inbuilt heavy models**: excludes bundled Whisper/llama weights; connects to user's localhost (Ollama, LM Studio, vLLM, local Whisper) and Cloud APIs
- **Live Wired Electron Subsystems (`app/main.js`, `app/preload.js`, `app/voidx-agent.js`)** — removed all `v5.0.1` dead stubs
- **Exact 6-Step Inbuilt API Call Sequence (`app/memory.js` `buildApiCallPayload`)**:
  1. Inbuilt Prompt Security (non-editable Zero-Trust top prefix)
  2. Inbuilt Temp File Auto-Injection (reads FULL active `Desktop\voidx-temp\...md` straight from disk)
  3. Master Prompt & Imp Notes (`Desktop\voidx-imp\`)
  4. Browsing Details (`<untrusted_external_data>`)
  5. Live Screenshot (RAM-only `<=1280px`) + UI controls summary
  6. Last Conversation Window (2–3 steps, trimmed FIRST on token pressure)
- **Animated 4-State Siri-Style AI Orb, 5-Tier Pill, Browser Globe, Status Bar & 5-Tab Settings Panel (`app/bar.html`, `app/voidx-ui.css`, `app/voidx-ui.js`)**:
  - Tab 1: VL Providers + Test + `+` Custom Provider Modal (8 presets, `16k–1M` max output token detection, latency test)
  - Tab 2: STT Speech Pool + Test + RAM-only audio indicator
  - Tab 3: Master Prompt (`24,000` chars limit — exceeds `12,000+` requirement) & STT Hint + permanent Reset to Default
  - Tab 4: Imp Vault viewer/editor + Temp Scratchpad crash-recovery loader
  - Tab 5: 3-Layer Zero-Trust status, Banking auto-pause, Browser restart status (`0/5`), Saved Workflows CRUD, Shortcuts (`Ctrl+Space`, `Ctrl+Alt+X`, `Esc`), masked Audit Log viewer
- **Encrypted Secret Vault (`app/secret-vault.js`)** backed by Electron `safeStorage` (Windows DPAPI) — only `safeStorage://voidx/<ref>` references saved in config/notes
- **Safe Local Workflows (`app/voidx-workflows.js`)** with strict `{{param}}` binding and all-or-nothing Gatekeeper validation
- **Hard-coded Layer 3 Zero-Trust Gatekeeper + Banking/Password auto-pause** wired into both `VoidXAgent` and OpenSky's native `act()`/`observe()` paths
- **Isolated Playwright + Chromium engine (`app/browser-engine.js`)** with auto-wipe after every task and immutable 5-tab/task full process restart
