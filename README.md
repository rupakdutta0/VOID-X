# VOID-X v5.0.1 — Direct OpenSky Fork (Electron + JavaScript + C#)

> ⚠️ **Important Attribution — NOT Built From Scratch**
>
> **VOID-X `v5.0.1`** is a **direct fork** of [`saadkamal/opensky`](https://github.com/saadkamal/opensky) **v0.9.19** (commit `84ee4f2`, 28 Dec 2026), licensed under the **MIT License**.
> Copyright (c) 2026 **Saad Kamal and Opensky contributors**. VOID-X v5.0 modifications are also MIT licensed — see [`LICENSE`](LICENSE) and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

---

## ⬇️ Easy 1-Click Windows ZIP Download (`v5.0.1` — Latest)

- **GitHub Release (`v5.0.1`):** **[Download `VOID-X-v5.0.1-win-x64.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v5.0.1)**
- **Direct ZIP Asset:** **[`VOID-X-v5.0.1-win-x64.zip`](https://github.com/rupakdutta0/VOID-X/releases/download/v5.0.1/VOID-X-v5.0.1-win-x64.zip)**

| Metric | Exact Measured Size (`v5.0.1`) |
| --- | --- |
| **Download ZIP (`VOID-X-v5.0.1-win-x64.zip`)** | **465.12 MB** (`487,711,167` bytes) |
| **Unzipped Folder (`VOID-X\`)** | **1,080.01 MB (1.05 GB)** (`1,132,470,495` bytes) |
| `VOID-X.exe` (Electron 45.7.0) | **239.17 MB** |
| `resources\ms-playwright\` (Chromium, no `headless_shell`) | **691.20 MB** |
| Remainder (runtime, `app.asar`, C# UIA helper, playwright JS) | **~149.64 MB** |

### Previous Releases (All Kept Intact!)
- [`v5.0.0`](https://github.com/rupakdutta0/VOID-X/releases/tag/v5.0.0) — Electron/JS/C# (Initial OpenSky `84ee4f2` fork, 465.12 MB ZIP / 1,080.00 MB unzipped)
- [`v4.0.1`](https://github.com/rupakdutta0/VOID-X/releases/tag/v4.0.1) — Python/PySide6 (Windows Providers & Voice STT fix)
- [`v4.0.0`](https://github.com/rupakdutta0/VOID-X/releases/tag/v4.0.0) — Python/PySide6 (OpenSky-Hybrid)
- [`v3.3.1`](https://github.com/rupakdutta0/VOID-X/releases/tag/v3.3.1) — Python/PySide6

---

## What VOID-X v5.0.0 Adds on Top of OpenSky `84ee4f2`

- Renamed `productName`, `appId`, tray tooltip, and bar labels to **VOID-X**
- Disabled official OpenSky auto-update (`app/updates.js` + removed `build.publish`)
- **Hard-coded 3-Layer Zero-Trust Security** (`app/prompts-defaults.js`, `app/gatekeeper.js`, `app/audit.js`) — `reviewMode: "never"` cannot bypass mandatory approvals
- **Gatekept PowerShell runner** (`app/powershell.js`) with process-tree kill on Stop / global `Ctrl+Alt+X`
- **5-Tier Smart Router** (`app/router.js`) + `<0.1s` failover + `401/403` skip + `1s–64s` backoff + `max_tokens` retry
- **API STT Failover Pool** (`app/stt-pool.js`) — RAM-only WAV, **excludes bundled Whisper/llama weights** to keep package smaller
- **Temp Scratchpad + Imp Vault + Crash Recovery** (`app/memory.js`) — explicit triggers, 4th-call compaction, 30-day temp cleanup, OTP/banking rejection
- **Playwright Chromium Engine** (`app/browser-engine.js`) — `chromium.launchServer()` PID tracking, post-task wipe, **immutable 5-tab full restart**
- Raised Master Prompt character limit from `3000` → **`12000`**
- Retains OpenSky's Electron + JS core and C# Windows UI Automation helper (`opensky-controls.exe`)

## How to Run (Windows 10/11 x64)
1. Download `VOID-X-v5.0.0-win-x64.zip`
2. Right-click → **Extract All**
3. Open `VOID-X\` and run **`VOID-X.exe`** *(unsigned EXE may show SmartScreen → More info → Run anyway)*
