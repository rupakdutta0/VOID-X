# Third-Party Notices & Fork Attribution

**VOID-X v5.0.0 is NOT built from scratch.**

It is a direct Windows-focused fork of:

- **Upstream Repository:** [`saadkamal/opensky`](https://github.com/saadkamal/opensky)
- **Upstream Version:** `0.9.19`
- **Base Commit:** `84ee4f2` (28 Dec 2026)
- **License:** MIT License
- **Upstream Copyright:** Copyright (c) 2026 Saad Kamal and Opensky contributors

### Key VOID-X v5.0 Modifications (MIT License)
- Renamed `productName`, `appId`, tray text, and user-data folder to `VOID-X`
- Disabled official OpenSky auto-update (`app/updates.js` and removed `build.publish`)
- Added hard-coded 3-Layer Zero-Trust Security (`app/gatekeeper.js`, `app/prompts-defaults.js`, `app/audit.js`)
- Added gatekept PowerShell runner with process-tree kill (`app/powershell.js`)
- Added 5-Tier Smart Router + `<0.1s` failover + `1s–64s` backoff (`app/router.js`)
- Added API-based STT failover pool (`app/stt-pool.js`); excluded bundled Whisper/llama weights from Windows release
- Added explicit-trigger `voidx-temp` scratchpad, smart `voidx-imp` vault & crash recovery (`app/memory.js`)
- Added isolated Playwright + Chromium engine with immutable 5-tab full server restart (`app/browser-engine.js`)
- Raised Master Prompt limit to 12,000 chars and added global `Ctrl+Alt+X` Emergency Stop
- Added VOID-X v5.0 Settings panel & orb state enhancements
