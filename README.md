# VOID-X v3.3 — Windows Desktop AI Agent (Option B Lightweight)

> 🔒 **Private Repository:** Only accessible to you (`rupakdutta0`).

---

## ⬇️ Easy 1-Click Windows ZIP Download 👇👇

| Option | Direct Download Link | Notes |
| --- | --- | --- |
| **GitHub Release — Latest (`v3.3.1`)** | 👉 **[Download `VOID-X-v3.3.1-windows-onedir.zip`](https://github.com/rupakdutta0/VOID-X/releases/tag/v3.3.1)** 👈 | Includes `/v1/models` & `/chat/completions` normalization, live preview, model dropdown |
| **Direct Release Asset (`v3.3.1`)** | 👉 **[Direct ZIP Download (`v3.3.1`)](https://github.com/rupakdutta0/VOID-X/releases/download/v3.3.1/VOID-X-v3.3.1-windows-onedir.zip)** 👈 | Instant 1-click download while signed into GitHub |
| **Google Drive — Older Build (`v3.3.0`)** | 👉 **[Download `VOID-X-v3.3.0-windows-onedir.zip`](https://drive.google.com/file/d/1ueku62NC2bj2kQQaCksPsz6Y9bsiPRbp/view)** 👈 | **739.5 MB** ZIP (extracts to **1.68 GB** `VOID-X\` folder) |

### How to Run on Windows 👇👇
1. Download **`VOID-X-v3.3.1-windows-onedir.zip`** from the GitHub links above ⬆️
2. Right-click → **Extract All**
3. Open the extracted **`VOID-X\`** folder and double-click **`VOID-X.exe`** *(keep `_internal\`, `ms-playwright\`, and `config.json` together inside the same folder)*
4. On first launch, open **Settings → VL Pool / STT Pool** and add your provider & API key *(keys are stored securely in Windows Credential Manager via `keyring`, never in plain text)*

---

## Architecture Overview

100% clean-room, English-language implementation of the **VOID-X v3.3 (Option B Lightweight — Anti-Gravity Edition)** blueprint.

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
| `.github/workflows/build-windows.yml` | GitHub Actions `windows-latest` workflow that builds `VOID-X.exe` and publishes the 1-click ZIP to Releases |

## Running Tests

```bash
pip install -r requirements.txt
pytest -v
python main.py --self-test
```

## License

MIT License — see [LICENSE](LICENSE).
