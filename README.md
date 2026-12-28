# VOID-X v3.3 — Windows Desktop AI Agent (Option B Lightweight)

100% clean-room, English-language implementation of the **VOID-X v3.3 (Option B Lightweight — Anti-Gravity Edition)** blueprint.

## Architecture Overview

| Module | Responsibility |
| --- | --- |
| `main.py` | Entry point, single-instance lock, system tray, 30-day `voidx-temp` startup cleanup, native Windows global hotkeys (`Ctrl+Space` Mic/PTT, `Ctrl+Alt+X` Emergency Stop), `--self-test` |
| `config_store.py` | Thread-safe atomic `config.json` (non-secret metadata only — rejects raw API keys), OS Credential Manager (`keyring` under service `voidx`), permanent prompt reset helpers |
| `prompts_defaults.py` | Immutable Layer 1 Zero-Trust security prefix, factory default VL Master System Prompt, factory default STT multilingual hint |
| `api_router.py` | 5-Tier Smart Router (`Auto`, `Fast`, `Normal`, `Moderate`, `Ultra`, `Max`), max output token detector (`16k`–`1M`), `<0.1s` failover, `401/403` invalid-key skip, abortable `1s→2s→4s→8s→16s→31s→64s` 429 backoff |
| `vision_agent.py` | RAM-only `mss` capture (`<=1280px`, zero disk writes), banking/password window auto-pause, DPI & multi-monitor negative/offset coordinate scaling, post-action diff check, strict JSON action parser |
| `voice_engine.py` | Lightweight API-based STT pool (RAM WAV buffer via `sounddevice` + `scipy`), Cloud & Localhost HTTP failover, audio RMS level emitter (no bundled CUDA/Whisper weights) |
| `action_executor.py` | Hardcoded Layer 3 Zero-Trust `ActionGatekeeper` (direct block on untrusted-origin actions, NO approval prompt), user-initiated approval gates, interruptible mouse/keyboard/PowerShell runner, sanitized audit logger |
| `browser_engine.py` | Isolated ephemeral Playwright + Chromium engine (never touches user's personal profile), Layer 2 `<untrusted_external_data>` DOM isolation, post-task cookie/cache/temp wipe, **immutable 5-tab full browser process relaunch** |
| `memory_manager.py` | Layer 2 hidden-instruction stripping, explicit-trigger `Desktop\voidx-temp` scratchpad (`1st–3rd`, `4th` compacts & resets, smart `T/2` wait `15s–600s`, user-triggered crash recovery, 30-day cleanup), independent smart `Desktop\voidx-imp` vault (keyring-only secret refs, OTP/banking rejection, no auto-delete/compaction), hardcoded 5-level `build_messages_payload()` |
| `agent_orchestrator.py` | Unbounded multi-hour execution loop (no 30-step or 3-fail cutoff), post-action verification, login/2FA/CAPTCHA pause |
| `ui_window.py` + `orb.qml` | PySide6 + QML always-on-top floating bar, Siri-style animated AI Orb (`Idle`, `Listening`, `Thinking`, `Speaking`), Custom Provider Modal, 5-tab Settings with inline `Test` buttons & permanent `Reset to Default Master Prompt` |
| `build_exe.ps1` | Windows PyInstaller `--noconsole --onedir --name VOID-X` packaging script bundling `_internal\`, `orb.qml`, `assets\`, Playwright Chromium, and `config.json` |
| `.github/workflows/build-windows.yml` | Ready-to-run GitHub Actions `windows-latest` workflow that builds `VOID-X.exe` automatically |

## Running Tests

```bash
pip install -r requirements.txt
pytest -v
python main.py --self-test
```

## Building `VOID-X.exe` on Windows

PyInstaller does **not** cross-compile native Windows `.exe` binaries from Linux. Build the final `dist\VOID-X\VOID-X.exe` folder using either method:

1. **Directly on Windows (PowerShell):**
   ```powershell
   .\build_exe.ps1
   ```
   Output folder: `dist\VOID-X\` containing `VOID-X.exe`, `_internal\`, `orb.qml`, `assets\`, `ms-playwright\`, and `config.json`.

2. **Via GitHub Actions (no local Windows Python setup required):**
   Push this folder to a GitHub repository and run the **Build VOID-X Windows EXE** workflow (`.github/workflows/build-windows.yml`). Download `VOID-X-windows-exe` (`VOID-X-windows-onedir.zip`), extract it, and run `VOID-X.exe`.

## Running From Source

```bash
python main.py
```

## License

MIT License — see [LICENSE](LICENSE).
