# Third-Party Notices & Fork Attribution

**VOID-X v6.0.1 is built directly on top of OpenSky (NOT built from scratch).**

- **Upstream Repository:** [`saadkamal/opensky`](https://github.com/saadkamal/opensky)
- **Upstream Version:** `0.9.19`
- **Base Commit:** `84ee4f2` (28 Dec 2026)
- **License:** MIT License
- **Upstream Copyright:** Copyright (c) 2026 Saad Kamal and Opensky contributors

### Key VOID-X v6.0.1 Bug Fixes & Enhancements (MIT License)
- Fixed `desktopAct` action mapping bug (`app/voidx-action-map.js`): `uia_click`→`click`, `hotkey`→`press`, `scroll`→`dy`, `overlay_label`→`label`, `open <app>` fast-path, explicit `drag` fallback
- Fixed `showOverlayLabel` to draw on OpenSky's click-through `overlay` window (`mark()`)
- Fixed double Gatekeeper approval prompt inside `act()` and `run_workflow`
- Fixed `BarBounds` max width clamp (`480` → `520`) so the `500px` 5-tab Settings panel never clips
- Fixed `voidxRouter.onStatus` overwriting `orbState` with `undefined`
- Fixed `SmartRouter.fetchModels` non-JSON crash (reads `text()` once before `JSON.parse`)
- Fixed headless Chromium launch in `app/browser-engine.js` when `chromium_headless_shell*` is removed
- Fixed `ImpVault` path traversal check (`_resolveSafeNotePath`) and `TempScratchpad.start()` same-minute collision suffix
- Fixed `smart_wait` initial 15s check with dedicated `smartWaitCount`
- Fixed destructive UI click approval (`delete`, `format`, `install`, `uninstall`, `registry`) even when `reviewMode === "never"`
- Wired RAM-only PCM→16kHz WAV Mic recorder (`voidx:sttTranscribe`) with voice-reactive orb scaling (STT remains 100% optional — typed VL chat always works without STT!)
- Added visible `#voidx-reply` card for VL replies/`ask_user`/errors, inline browser popover errors, Reset-to-Default char counter sync, and preset max-token sync
- Preserved exact 6-step Inbuilt API Call Sequence, DPAPI SecretVault, MIT License, and hard-disabled upstream OpenSky auto-update
