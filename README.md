# VOID-X — Windows Desktop AI Agent (`v6.0.1` Latest · OpenSky Fork)

> ℹ️ **Note:** Latest source code (**`v6.0.1`**) lives on branch [`v6-opensky-fork`](https://github.com/rupakdutta0/VOID-X/tree/v6-opensky-fork) (legacy Python `v3.3.1`–`v4.0.1` files are kept untouched on `main`).
>
> ⚠️ **Attribution (`v6.0.1` / `v6.0.0` / `v5.0.1` / `v5.0.0` — Built on OpenSky, NOT From Scratch):**
> **VOID-X `v6.0.1`** (on branch [`v6-opensky-fork`](https://github.com/rupakdutta0/VOID-X/tree/v6-opensky-fork)) is a **direct Electron + JavaScript + C# fork** of [`saadkamal/opensky`](https://github.com/saadkamal/opensky) **v0.9.19** (commit `84ee4f2`, 28 Dec 2026, MIT License). Copyright (c) 2026 **Saad Kamal and Opensky contributors**; VOID-X modifications are also MIT licensed. See [`THIRD_PARTY_NOTICES.md`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/THIRD_PARTY_NOTICES.md).
> *(All previous versions `v6.0.0`, `v5.0.1`, `v5.0.0`, `v4.0.1`, `v4.0.0`, and `v3.3.1` remain completely intact on GitHub branches and Releases.)*

---

## ⬇️ Easy 1-Click Windows ZIP Download (All Versions Kept!)

| Option | Direct Download Link | Notes |
| --- | --- | --- |
| **Latest (`v6.0.1` — Bug Fixes & Hardening)** | 👉 **[Download `VOID-X-v6.0.1-win-x64.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v6.0.1)** 👈 | **465.14 MB** ZIP (extracts to **1,080.11 MB / 1.05 GB**) — Fixes `desktopAct` action mapping, double-approval, overlay labels, `520px` BarBounds clip, `ImpVault` path traversal, `smart_wait`, `fetchModels`, Playwright `--headless=new`, RAM-only WAV STT recorder & visible `#voidx-reply` card (**4× test-verified**) |
| **Direct ZIP (`v6.0.1`)** | 👉 **[Direct ZIP Download (`v6.0.1`)](https://github.com/rupakdutta0/VOID-X/releases/download/v6.0.1/VOID-X-v6.0.1-win-x64.zip)** 👈 | Instant 1-click download (`VOID-X.exe` **239.17 MB**, `ms-playwright\` **691.20 MB**, C# helper `opensky-controls.exe`, no Whisper/llama weights) — SHA-256: `2cb03c43257c90c6497d9b1b2eaf7f1344be6373a6bb85d99bff7b9a985c08af` |
| **Previous Build (`v6.0.0` — Complete PDF Build)** | 👉 **[`VOID-X-v6.0.0-win-x64.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v6.0.0)** 👈 | **465.14 MB** ZIP (extracts to **1,080.10 MB / 1.05 GB**) — Exact 6-step API sequence, full wired UI, DPAPI Secret Vault, Safe Workflows, Banking Auto-Pause |
| **Previous Build (`v5.0.1` — Bug Fixes & Hardening)** | 👉 **[`VOID-X-v5.0.1-win-x64.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v5.0.1)** 👈 | **465.12 MB** ZIP (extracts to **1,080.01 MB / 1.05 GB**) — Electron/JS/C# STT, AI Providers, 12k prompt, updates block, Gatekeeper & Playwright fixes |
| **Previous Build (`v5.0.0` — OpenSky Fork)** | 👉 **[`VOID-X-v5.0.0-win-x64.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v5.0.0)** 👈 | **465.12 MB** ZIP (extracts to **1,080.00 MB / 1.05 GB**) — Initial Electron + JS + C# OpenSky `84ee4f2` fork |
| **Previous Build (`v4.0.1` — Python)** | 👉 **[`VOID-X-v4.0.1-windows-onedir.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v4.0.1)** 👈 | **566.79 MB** ZIP (extracts to **1,358.71 MB / 1.33 GB**) — Python/PySide6 Providers & Voice STT Fix |
| **Previous Build (`v4.0.0` — Python)** | 👉 **[`VOID-X-v4.0.0-windows-onedir.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v4.0.0)** 👈 | **566.77 MB** ZIP (extracts to **1,358.70 MB / 1.33 GB**) — Python/PySide6 OpenSky-Hybrid |
| **Previous Build (`v3.3.1` — Python)** | 👉 **[`VOID-X-v3.3.1-windows-onedir.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v3.3.1)** 👈 | **739.46 MB** ZIP (extracts to **1,679.10 MB / 1.64 GB**) — Python/PySide6 |

### How to Run on Windows (`v6.0.1`)
1. Download **`VOID-X-v6.0.1-win-x64.zip`** from the GitHub links above
2. Right-click → **Extract All**
3. Open the extracted **`VOID-X\`** folder and double-click **`VOID-X.exe`** *(unsigned EXE may show SmartScreen → More info → Run anyway)*
4. Click the **Settings Gear (⚙)** → Tab **`1. VL Providers`** to connect localhost (Ollama / LM Studio / vLLM) or Cloud API keys *(stored encrypted via Windows DPAPI; Tab `2. STT Pool` is 100% optional for typed chat)*

---

## What's New in `v6.0.1` (Latest · OpenSky `v0.9.19` Fork)

- **Exact 6-Step Inbuilt API Call Sequence ([`app/memory.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/memory.js))** — automatically packs (1) immutable Zero-Trust security prefix → (2) full active `Desktop\voidx-temp\...md` read straight from disk → (3) Master Prompt & relevant `Desktop\voidx-imp\` notes → (4) extracted browsing DOM wrapped in `<untrusted_external_data>` → (5) single RAM-only JPEG screenshot (`<=1280px`) + controls → (6) last 2–3 conversation steps (trimmed first under token pressure).
- **Live Electron Wiring & Safe Action Mapper ([`app/main.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/main.js), [`app/voidx-action-map.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/voidx-action-map.js), [`app/voidx-agent.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/voidx-agent.js))** — 30/30 allowlisted `window.voidx` IPC channels wired; fixed `uia_click → click`, `hotkey → press`, `scroll → dy`, `overlay_label → label`, `open <app>` fast-path, click-through overlay label drawing (`mark()`), and eliminated double Gatekeeper approval prompts.
- **Animated 4-State Siri-Style AI Orb & 5-Tab Settings UI ([`app/bar.html`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/bar.html), [`app/voidx-ui.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/voidx-ui.js), [`app/voidx-ui.css`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/voidx-ui.css))** — `idle`/`listening`/`thinking`/`speaking` Orb, 5-Tier Pill (`Auto`–`Max`), Private Browser Globe popover with inline errors, Red Stop button, Status Bar (tier, model, token cap, `1/4` temp step, live backoff countdown), visible `#voidx-reply` card, and fixed `520px` `BarBounds` clamp so Settings never clips.
- **Optional External STT Pool & RAM-Only WAV Recorder ([`app/stt-pool.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/stt-pool.js), [`app/voidx-ui.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/voidx-ui.js))** — records 16kHz mono PCM WAV in RAM only (zero disk writes) with voice-reactive orb scaling; **STT is 100% optional** (typed VL chat works with zero STT keys configured).
- **Hardened Security & DPAPI Vault ([`app/secret-vault.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/secret-vault.js), [`app/gatekeeper.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/gatekeeper.js), [`app/audit.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/audit.js))** — real API keys/tokens encrypted via Windows DPAPI (`safeStorage://voidx/<ref>` refs only), `ImpVault` path-traversal protection, `TempScratchpad` same-minute collision suffix, destructive UI click approval (`delete`/`format`/`install`/`uninstall`/`registry`) even under `reviewMode: "never"`, banking/password-manager auto-pause (`GetWindowTextW` + process name), and masked audit logs.
- **Isolated Playwright Chromium & Smart Loop ([`app/browser-engine.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/browser-engine.js), [`app/router.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/router.js))** — `--headless=new` launch when `chromium_headless_shell*` is removed, auto-wipe after every task, immutable 5-task full process restart, `fetchModels` safe single-read JSON parsing, `1s→64s` backoff, `smart_wait` initial 15s check (`smartWaitCount`), and hard-disabled upstream OpenSky auto-update.

## Architecture Overview (`v6.0.1` — Branch [`v6-opensky-fork`](https://github.com/rupakdutta0/VOID-X/tree/v6-opensky-fork))

| Module | Responsibility |
| --- | --- |
| [`app/main.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/main.js) | Electron entry point, live VOID-X subsystem wiring, 30/30 `voidx:*` IPC handlers, banking auto-pause (`GetWindowTextW` + process), `Ctrl+Alt+X` Emergency Kill-Switch, 30-day `voidx-temp` cleanup, overlay `mark()` labels |
| [`app/preload.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/preload.js) | Allowlisted `window.voidx` + `window.sky` contextBridge IPC |
| [`app/voidx-agent.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/voidx-agent.js) | 18-action agent orchestrator, `smartWaitCount` (15s initial → `T/2`), single-approval `run_workflow`, visible `replyText` emission, 3-same-error hint |
| [`app/voidx-action-map.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/voidx-action-map.js) | Safe mapper from VOID-X 18 actions to OpenSky `validate(steps)` (`uia_click→click`, `hotkey→press`, `scroll→dy`, `overlay_label→label`, `open` fast-path) |
| [`app/prompts-defaults.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/prompts-defaults.js) | `APP_VERSION = "6.0.1"`, immutable Layer 1 Zero-Trust prefix, 18-action schema, `24,000`-char Master Prompt ceiling (`12,000+`), factory defaults |
| [`app/memory.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/memory.js) | Exact 6-step `buildApiCallPayload()`, explicit-trigger `TempScratchpad` (4th-call compaction, unique filenames, crash recovery by name), path-contained `ImpVault` (OTP/banking blocked) |
| [`app/secret-vault.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/secret-vault.js) | Windows DPAPI (`safeStorage`) encrypted vault; only `safeStorage://voidx/<ref>` stored in configs/notes |
| [`app/voidx-config.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/voidx-config.js) | Atomic non-secret `voidx-config.json` (selected tier, VL/STT provider metadata, prompts, saved workflows) |
| [`app/voidx-workflows.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/voidx-workflows.js) | Safe local workflow validator & strict `{{param}}` compiler (max 16 steps, all-or-nothing Gatekeeper) |
| [`app/router.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/router.js) | 5-Tier Smart Router (`Auto`–`Max`), 8 presets, `16k–1M` max output token detection, `<0.1s` failover, `401/403` skip, `1s→64s` backoff, safe `fetchModels` parsing |
| [`app/stt-pool.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/stt-pool.js) | External STT failover pool (Groq, Mistral, OpenAI-compatible, Localhost Whisper), RAM-only WAV buffers |
| [`app/gatekeeper.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/gatekeeper.js) + [`app/audit.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/audit.js) | Hard-coded Layer 2 & 3 Zero-Trust Gatekeeper, banking/password window detector, secret-masking audit logger |
| [`app/browser-engine.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/browser-engine.js) + [`app/powershell.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/powershell.js) | Isolated Playwright Chromium (`--headless=new`, auto-wipe, immutable 5-task full restart) + gatekept PowerShell runner with process-tree kill |
| [`app/bar.html`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/bar.html) + [`app/voidx-ui.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/voidx-ui.js) + [`app/voidx-ui.css`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/voidx-ui.css) | 4-state animated Siri-style AI Orb, 5-Tier Pill, Browser Globe popover, Status Bar, `#voidx-reply` card, RAM-only WAV Mic recorder, 5-tab Settings Panel |
| [`app/bar-bounds.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/bar-bounds.js) + [`app/updates.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/updates.js) | `520px` max bar width (no panel clipping) + hard-disabled upstream OpenSky auto-update |
| [`.github/workflows/build-voidx-v6-0-1.yml`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/.github/workflows/build-voidx-v6-0-1.yml) | Windows x64 CI build (Node 24, C# `opensky-controls.exe`, Playwright Chromium, 4× test passes, `7z -mx=7` ZIP, Release `v6.0.1` publisher) |

## Running Tests (`v6.0.1`)

```bash
git checkout v6-opensky-fork
node --test test/voidx-v5.test.js test/voidx-v6.test.js test/bar-bounds.test.js
```

> *Note: Legacy Python + PySide6 source code for `v3.3.1`, `v4.0.0`, and `v4.0.1` remains preserved untouched on branch `main` (and all older Releases remain intact).*

## License & Attribution

MIT License — see [`LICENSE`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/LICENSE) and [`THIRD_PARTY_NOTICES.md`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/THIRD_PARTY_NOTICES.md).
Copyright (c) 2026 **Saad Kamal and Opensky contributors**; VOID-X modifications Copyright (c) 2026 **VOID-X contributors**.
