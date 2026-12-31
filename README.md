# VOID-X — Windows Desktop AI Agent (`v6.0.3` Latest)

> ℹ️ Latest **`v6.0.3`** source code lives on the default branch [`v6-opensky-fork`](https://github.com/rupakdutta0/VOID-X/tree/v6-opensky-fork). All previous releases (`v6.0.2`, `v6.0.1`, `v6.0.0`, `v5.0.1`, `v5.0.0`, `v4.0.1`, `v4.0.0`, `v3.3.1`) and legacy `main` branch remain completely intact.

---

## ⬇️ Easy 1-Click Windows ZIP Download (All Versions Kept!)

| Option | Direct Download Link | Notes |
| --- | --- | --- |
| **Latest (`v6.0.3` — RikkaHub-Style Thinking Depth Slider & Bulb Icon)** | 👉 **[Download `VOID-X-v6.0.3-win-x64.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v6.0.3)** 👈 | **465.15 MB** ZIP (extracts to **1,080.15 MB / 1.05 GB**) — RikkaHub-style bulb icon button + **Adjust Thinking Depth** discrete pill slider (`off → auto → low → medium → high → xhigh → max`) with morphing hero badge, keyboard & drag support, `Think:` status chip, atomic config persistence, and automatic `xhigh`/`max → high → omit` fallback on unsupported models |
| **Direct ZIP (`v6.0.3`)** | 👉 **[Direct ZIP Download (`v6.0.3`)](https://github.com/rupakdutta0/VOID-X/releases/download/v6.0.3/VOID-X-v6.0.3-win-x64.zip)** 👈 | Instant 1-click download (`VOID-X.exe` **239.17 MB**, `ms-playwright\` **691.2 MB**, C# UIA helper, no Whisper/llama weights) — SHA-256: `61c73759a8fff158cdb06915365146b76585ceb8557399a32fa7dca6c5b2a3d0` |
| **Previous Build (`v6.0.2` — Web Search Toggle, Auto Search, Live View & Fixes)** | 👉 **[`VOID-X-v6.0.2-win-x64.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v6.0.2)** 👈 | **465.15 MB** ZIP (extracts to **1,080.13 MB / 1.05 GB**) — 1-click `🌐` Web Search toggle, built-in DuckDuckGo `web_search` (no key), `🖥` Live View RAM preview + Show/Hide Window toggle, clickable Sources chips in chat, script/comment strip-order & `uddg` fixes, CSP `img-src data:` fix & clean VOID-X branding (kept intact!) |
| **Previous Build (`v6.0.1` — Bug Fixes & Hardening)** | 👉 **[`VOID-X-v6.0.1-win-x64.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v6.0.1)** 👈 | **465.14 MB** ZIP (extracts to **1,080.11 MB / 1.05 GB**) — Fixes `desktopAct` action mapping, double-approval, overlay labels, `520px` BarBounds clip, `ImpVault` path traversal, `smart_wait`, `fetchModels`, Playwright `--headless=new`, RAM-only WAV STT recorder & visible `#voidx-reply` card |
| **Previous Build (`v6.0.0` — Complete PDF Build)** | 👉 **[`VOID-X-v6.0.0-win-x64.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v6.0.0)** 👈 | **465.14 MB** ZIP (extracts to **1,080.10 MB / 1.05 GB**) — Exact 6-step API sequence, full wired UI, DPAPI Secret Vault, Safe Workflows, Banking Auto-Pause |
| **Previous Build (`v5.0.1` — Bug Fixes & Hardening)** | 👉 **[`VOID-X-v5.0.1-win-x64.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v5.0.1)** 👈 | **465.12 MB** ZIP (extracts to **1,080.01 MB / 1.05 GB**) — Electron/JS/C# STT, AI Providers, 12k prompt, updates block, Gatekeeper & Playwright fixes |
| **Previous Build (`v5.0.0` — Electron Fork)** | 👉 **[`VOID-X-v5.0.0-win-x64.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v5.0.0)** 👈 | **465.12 MB** ZIP (extracts to **1,080.00 MB / 1.05 GB**) — Initial Electron + JS + C# build |
| **Previous Build (`v4.0.1` — Python)** | 👉 **[`VOID-X-v4.0.1-windows-onedir.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v4.0.1)** 👈 | **566.79 MB** ZIP (extracts to **1,358.71 MB / 1.33 GB**) — Python/PySide6 Providers & Voice STT Fix |
| **Previous Build (`v4.0.0` — Python)** | 👉 **[`VOID-X-v4.0.0-windows-onedir.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v4.0.0)** 👈 | **566.77 MB** ZIP (extracts to **1,358.70 MB / 1.33 GB**) — Python/PySide6 |
| **Previous Build (`v3.3.1` — Python)** | 👉 **[`VOID-X-v3.3.1-windows-onedir.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v3.3.1)** 👈 | **739.46 MB** ZIP (extracts to **1,679.10 MB / 1.64 GB**) — Python/PySide6 |

### How to Run on Windows (`v6.0.2`)
1. Download **`VOID-X-v6.0.2-win-x64.zip`** from the GitHub links above
2. Right-click → **Extract All**
3. Open the extracted **`VOID-X\`** folder and double-click **`VOID-X.exe`** *(unsigned EXE may show SmartScreen → More info → Run anyway)*
4. Click **`🌐`** to toggle **Auto Web Search ON/OFF**, or **`🖥`** for **Private Browser & Live View**. Click **`⚙`** → Tab **`1. VL Providers`** to connect localhost (Ollama / LM Studio / vLLM) or Cloud API keys *(stored encrypted via Windows DPAPI; Tab `2. STT Pool` is 100% optional for typed chat)*

---

## What's New in `v6.0.2`

- **1-Click Web Search ON/OFF Toggle (`🌐` button)** — glows cyan when ON, persists across restarts (`voidx:setWebSearch`), and shows a live **`Web: ON/OFF`** chip in the Status Bar.
- **Built-in Auto Search (`web_search`, [`app/web-search.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/web-search.js))** — zero API key required (DuckDuckGo HTML/Lite, RAM-only, strict `http/https` validation, ad filter); automatically searches before Round 1 when toggle is ON and packs results strictly inside `<untrusted_external_data>` in Step 4 of the 6-step sequence (now **19 built-in actions**).
- **Full Page Interaction Preserved** — `browser_open`, `browser_read`, and `browser_act` (click, fill, scroll, press) continue to run inside the isolated private Chromium engine.
- **Live View + Clickable Sources in Chat** — new **`🖥` Private Browser & Live View** popover with RAM-only JPEG live preview (`voidx:browserPreview`), **Show/Hide Browser Window** toggle (`voidx:browserSetVisible`), manual Search box, and URL Open box (`Enter` key supported). `#voidx-reply` displays clickable **Sources** chips that open safely externally via validated `voidx:openExternal`.
- **Privacy & Zero-Trust Unchanged** — auto-wipe after every task, immutable 5-task full browser restart, 3-layer Zero-Trust Gatekeeper, banking/password-manager auto-pause (also hides Live View preview on banking pages!), DPAPI Secret Vault, and masked audit logs.
- **Cleaner VOID-X Branding** — updated UI titles, dialogs, status buttons, and package metadata to VOID-X.

### Bugs Fixed in `v6.0.2` (Pre-Upload Audit)
- **Script/comment strip-order bug fixed ([`app/web-search.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/web-search.js))** — `cleanSnippetText()` now runs `stripHiddenInstructions()` *before* stripping generic HTML tags so `<script>alert(1)</script>` payloads never leak inner text into search snippets.
- **DuckDuckGo `uddg` double-decode bug fixed ([`app/web-search.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/web-search.js))** — prevents `URIError` on valid URLs containing percent-encoded query chars.
- **CSP `img-src 'self' data:;` added ([`app/bar.html`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/bar.html))** — allows RAM-only JPEG Live View preview images to render without CSP blocking.
- **Sources emission & bar spacing fixed** — `ask_user`, `done`, and final replies now always emit collected `sources`; floating bar width bumped (`480px` min / `520px` max) for the companion `🖥` button.

## Architecture Overview (`v6.0.2`)

| Module | Responsibility |
| --- | --- |
| [`app/web-search.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/web-search.js) | Built-in zero-key DuckDuckGo HTML/Lite search, safe `uddg` unwrap, ad filter, HTML/script injection stripping, `<untrusted_external_data>` wrapping |
| [`app/browser-engine.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/browser-engine.js) | Isolated Playwright Chromium (`--headless=new`), RAM-only `capturePreview()`, `setVisible()` window toggle, auto-wipe & immutable 5-task full restart |
| [`app/main.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/main.js) | Electron entry point, 35/35 `voidx:*` IPC handlers, banking auto-pause, `Ctrl+Alt+X` Emergency Kill-Switch, 30-day `voidx-temp` cleanup, overlay `mark()` labels |
| [`app/preload.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/preload.js) | Allowlisted `window.voidx` + `window.sky` contextBridge IPC |
| [`app/voidx-agent.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/voidx-agent.js) | 19-action agent orchestrator, auto `web_search` on toggle, deduplicated `sources`, `smartWaitCount` (15s → `T/2`), single-approval `run_workflow` |
| [`app/voidx-action-map.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/voidx-action-map.js) | Safe mapper for desktop actions (`uia_click→click`, `hotkey→press`, `scroll→dy`, `overlay_label→label`, `open` fast-path) |
| [`app/prompts-defaults.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/prompts-defaults.js) | `APP_VERSION = "6.0.2"`, immutable Layer 1 Zero-Trust prefix, 19-action schema, `24,000`-char Master Prompt ceiling |
| [`app/memory.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/memory.js) | Exact 6-step `buildApiCallPayload()`, explicit-trigger `TempScratchpad`, path-contained `ImpVault` (OTP/banking blocked) |
| [`app/secret-vault.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/secret-vault.js) + [`app/voidx-config.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/voidx-config.js) | Windows DPAPI (`safeStorage`) encrypted vault + atomic non-secret config (`webSearchEnabled`, tiers, providers, workflows) |
| [`app/router.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/router.js) + [`app/stt-pool.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/stt-pool.js) | 5-Tier Smart Router (`Auto`–`Max`, 8 presets, `16k–1M`, `<0.1s` failover, `1s→64s` backoff) + optional RAM-only STT pool |
| [`app/gatekeeper.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/gatekeeper.js) + [`app/audit.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/audit.js) + [`app/powershell.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/powershell.js) | Hard-coded Layer 2 & 3 Zero-Trust Gatekeeper, secret-masking audit logs, gatekept PowerShell runner with process-tree kill |
| [`app/bar.html`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/bar.html) + [`app/voidx-ui.js`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/voidx-ui.js) + [`app/voidx-ui.css`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/app/voidx-ui.css) | 4-state animated AI Orb, 5-Tier Pill, `🌐` Web Search toggle, `🖥` Live View popover, Status Bar, `#voidx-reply` + Sources chips, RAM-only WAV Mic, 5-tab Settings |
| [`.github/workflows/build-voidx-v6-0-2.yml`](https://github.com/rupakdutta0/VOID-X/blob/v6-opensky-fork/.github/workflows/build-voidx-v6-0-2.yml) | Windows x64 CI build (Node 24, Playwright Chromium, C# UIA helper, 4× test passes, `7z -mx=7` ZIP, Release `v6.0.2` publisher) |

## Running Tests (`v6.0.2`)

```bash
node --test test/voidx-v5.test.js test/voidx-v6.test.js test/bar-bounds.test.js
```

## License

MIT License — see [`LICENSE`](LICENSE) and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

<sub>Copyright (c) 2026 VOID-X contributors. Includes MIT-licensed code Copyright (c) 2026 Saad Kamal & Opensky contributors.</sub>
