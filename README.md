# VOID-X — Windows Desktop AI Agent (`v5.0.1` Latest · OpenSky Fork)

> 🔒 **Private Repository:** Only accessible to you (`rupakdutta0`).
>
> ⚠️ **Attribution (`v5.0.1` / `v5.0.0` — NOT Built From Scratch):**
> **VOID-X `v5.0.1`** (on branch [`v5-opensky-fork`](https://github.com/rupakdutta0/VOID-X/tree/v5-opensky-fork)) is a **direct Electron + JavaScript + C# fork** of [`saadkamal/opensky`](https://github.com/saadkamal/opensky) **v0.9.19** (commit `84ee4f2`, 28 Dec 2026, MIT License). Copyright (c) 2026 **Saad Kamal and Opensky contributors**; VOID-X modifications are also MIT licensed. See [`THIRD_PARTY_NOTICES.md`](https://github.com/rupakdutta0/VOID-X/blob/v5-opensky-fork/THIRD_PARTY_NOTICES.md).
> *(Previous versions `v4.0.1`, `v4.0.0`, and `v3.3.1` remain intact on `main` and GitHub Releases as Python + PySide6 + QML builds.)*

---

## ⬇️ Easy 1-Click Windows ZIP Download (All Versions Kept!)

| Option | Direct Download Link | Notes |
| --- | --- | --- |
| **Latest (`v5.0.1` — Bug Fixes & Hardening)** | 👉 **[Download `VOID-X-v5.0.1-win-x64.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v5.0.1)** 👈 | **465.12 MB** ZIP (extracts to **1,080.01 MB / 1.05 GB**) — STT, AI Providers, 12k prompt, updates block, Gatekeeper & Playwright fixes (**NOT built from scratch**) |
| **Direct ZIP (`v5.0.1`)** | 👉 **[Direct ZIP Download (`v5.0.1`)](https://github.com/rupakdutta0/VOID-X/releases/download/v5.0.1/VOID-X-v5.0.1-win-x64.zip)** 👈 | Instant 1-click download (`VOID-X.exe` **239.17 MB**, `ms-playwright\` **691.20 MB**, C# helper `opensky-controls.exe` included, no Whisper/llama weights) |
| **Previous Build (`v5.0.0` — OpenSky Fork)** | 👉 **[`VOID-X-v5.0.0-win-x64.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v5.0.0)** 👈 | **465.12 MB** ZIP (extracts to **1,080.00 MB / 1.05 GB**) — Initial Electron + JS + C# OpenSky `84ee4f2` fork |
| **Previous Build (`v4.0.1` — Python)** | 👉 **[`VOID-X-v4.0.1-windows-onedir.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v4.0.1)** 👈 | **566.79 MB** ZIP (extracts to **1,358.71 MB / 1.33 GB**) — Python/PySide6 Providers & Voice STT Fix |
| **Previous Build (`v4.0.0` — Python)** | 👉 **[`VOID-X-v4.0.0-windows-onedir.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v4.0.0)** 👈 | **566.77 MB** ZIP (extracts to **1,358.70 MB / 1.33 GB**) — Python/PySide6 OpenSky-Hybrid |
| **Previous Build (`v3.3.1` — Python)** | 👉 **[`VOID-X-v3.3.1-windows-onedir.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v3.3.1)** 👈 | **739.46 MB** ZIP (extracts to **1,679.10 MB / 1.64 GB**) — Python/PySide6 |

### How to Run on Windows (`v5.0.1`)
1. Download **`VOID-X-v5.0.1-win-x64.zip`** from the GitHub links above
2. Right-click → **Extract All**
3. Open the extracted **`VOID-X\`** folder and double-click **`VOID-X.exe`** *(unsigned EXE may show SmartScreen → More info → Run anyway)*
4. Add your AI/STT provider API keys in **Settings** *(stored encrypted via Electron `safeStorage` / Windows DPAPI, never in plain text)*

---

## What's New in v4.0.0 (OpenSky-Hybrid Edition)

- **Atomic `EpochManager` ([`epoch_manager.py`](epoch_manager.py))** — bumps `epoch_id` on Emergency Stop (`Ctrl+Alt+X`), `Esc`, Stop button, or any new command so stale in-flight model replies, queued actions, waits, backoff countdowns, and PowerShell commands abort immediately.
- **Windows UI Automation Fast-Path ([`vision_agent.py`](vision_agent.py))** — `UIAFastPathInspector` resolves foreground buttons/inputs locally without screenshot round-trips, with OpenSky-style secret-stripping label sanitization (`clean_control_name`), overlap hit-testing, and `uia_click` action.
- **Transparent Click-Through QML Screen Overlay ([`overlay.qml`](overlay.qml))** — full-screen always-on-top click-through overlay supporting numbered element badges (`#` button, 1–48) and edge-clamped callout labels (`overlay_label`).
- **Safe Local Workflows ([`workflow_manager.py`](workflow_manager.py))** — OpenSky-style multi-step macro compiler (`run_workflow`) with strict `{{param}}` field binding, all-or-nothing Gatekeeper validation before step 1, and CRUD editor inside **Settings Tab 5**.
- **Hardened Zero-Trust & Browser URL Validation** — blocks untrusted `uia_click`/`run_workflow` without prompting, rejects `javascript:`/`file:`/`data:` URLs, and preserves the immutable **5-tab full Chromium process relaunch**.
- **Optimized Windows Packaging** — strips unused Qt modules and duplicate `chromium_headless_shell` while keeping full Chromium (`--headless=new` + headed capable).

## Architecture Overview

| Module | Responsibility |
| --- | --- |
| `main.py` | Entry point, single-instance lock, `EpochManager` export, system tray, 30-day `voidx-temp` cleanup, global hotkeys (`Ctrl+Space`, `Ctrl+Alt+X`, `Esc`), `--self-test` |
| `epoch_manager.py` | Atomic monotonic `epoch_id` cancellation engine with deadline-preserving interruptible waits |
| `config_store.py` | Thread-safe atomic `config.json` (non-secret metadata + `saved_workflows`), OS Credential Manager (`keyring` under `voidx`), permanent prompt reset |
| `prompts_defaults.py` | `APP_VERSION = "4.0.0"`, immutable Layer 1 Zero-Trust security prefix, 18-action schema (`uia_click`, `overlay_label`, `run_workflow`, …), factory default VL/STT prompts |
| `api_router.py` | 5-Tier Smart Router (`Auto`–`Max`), URL normalization, max output token detector (`16k`–`1M`), `<0.1s` failover, `401/403` skip, epoch-abortable `1s→64s` 429 backoff |
| `vision_agent.py` | Windows `uiautomation` fast-path + OpenSky control sanitization/hit-testing/badge layout + RAM-only `mss` capture + banking auto-pause + DPI/multi-monitor scaler |
| `voice_engine.py` | Lightweight API-based STT pool (RAM WAV buffer via `sounddevice` + `scipy`), Cloud & Localhost HTTP failover |
| `action_executor.py` | Hardcoded Layer 3 Zero-Trust `ActionGatekeeper` (direct block on untrusted-origin actions incl. `uia_click`/`run_workflow`), approval gates, epoch-checked runner, sanitized audit logger |
| `workflow_manager.py` | Safe local workflow compiler & strict `{{param}}` binder (max 16 steps, no shell injection) |
| `browser_engine.py` | Isolated ephemeral Playwright + Chromium engine, strict URL validator, Layer 2 `<untrusted_external_data>` isolation, **immutable 5-tab full browser process relaunch** |
| `memory_manager.py` | Layer 2 hidden-instruction strip, explicit-trigger `voidx-temp`, smart `voidx-imp` vault, hardcoded 5-level `build_messages_payload()` with untrusted UIA summary |
| `agent_orchestrator.py` | Unbounded multi-hour execution loop with epoch guard, UIA fast-path snapshot, overlay dispatch, post-action verification |
| `ui_window.py` + `orb.qml` + `overlay.qml` | PySide6 + QML floating bar, Siri-style animated AI Orb, transparent click-through Screen Overlay, `#` Numbers toggle, `Esc` cancel, Provider Modal, 5-tab Settings w/ Workflows |
| `build_exe.ps1` | Windows PyInstaller `--noconsole --onedir --name VOID-X` packaging script with Qt bloat & headless_shell exclusions |
| `.github/workflows/build-windows.yml` | GitHub Actions `windows-latest` build, exact size reporting, `-mx=7` ZIP, and Release `v4.0.0` publisher |

## Running Tests

```bash
pip install -r requirements.txt
pytest -v
python main.py --self-test
```

## License

MIT License — see [LICENSE](LICENSE).
