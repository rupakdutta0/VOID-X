"""Automated tests for VOID-X v4.0 (OpenSky-Hybrid) upgrades."""

from __future__ import annotations

import threading
import time
from pathlib import Path

import pytest

from action_executor import ActionExecutor, ActionGatekeeper
from agent_orchestrator import AgentOrchestrator
from api_router import APIRouter, ProviderCallResponse, RouterAbortedError
from browser_engine import RELAUNCH_EVERY_N_TASKS, validate_browser_url
from config_store import ConfigStore, InMemoryKeyringBackend, SecretVault
from epoch_manager import EpochCancelledError, EpochManager
from memory_manager import build_messages_payload
from prompts_defaults import ALLOWED_ACTIONS, APP_VERSION, get_default_vl_prompt
from vision_agent import (
    MonitorGeometry,
    UIControl,
    UIAFastPathInspector,
    VisionAgent,
    clamp_callout_position,
    clean_control_name,
    find_control_by_label,
    format_uia_summary,
    hit_test_controls,
    layout_number_badges,
)
from workflow_manager import bind_workflow_inputs, compile_workflow


def _make_store(tmp_path: Path) -> ConfigStore:
    vault = SecretVault(backend=InMemoryKeyringBackend())
    return ConfigStore(config_path=tmp_path / "config.json", vault=vault)


def test_version_and_allowed_actions() -> None:
    assert APP_VERSION == "4.0.1"
    assert RELAUNCH_EVERY_N_TASKS == 5
    for act in ("uia_click", "overlay_label", "run_workflow", "click", "powershell", "browser_open", "done"):
        assert act in ALLOWED_ACTIONS
    prompt = get_default_vl_prompt()
    assert "uia_click" in prompt and "overlay_label" in prompt and "run_workflow" in prompt


def test_epoch_manager_race_safety_and_mid_sleep_abort() -> None:
    em = EpochManager()
    t0 = em.capture()
    assert not em.is_stale(t0)

    # Concurrent bumps must always produce strictly increasing unique epoch IDs
    ids: list[int] = []
    lock = threading.Lock()

    def _bumper() -> None:
        for i in range(25):
            tok = em.bump(f"race-{i}")
            with lock:
                ids.append(tok.epoch_id)

    threads = [threading.Thread(target=_bumper) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert len(set(ids)) == 100
    assert em.current_id == 100
    assert em.is_stale(t0)
    with pytest.raises(EpochCancelledError):
        em.assert_current(t0, "click")

    # Mid-sleep interrupt must wake in well under 0.5s (not full 5s)
    t_sleep = em.capture()
    timer = threading.Timer(0.08, lambda: em.bump("esc"))
    timer.start()
    start = time.monotonic()
    interrupted = em.wait_interruptible(5.0, t_sleep)
    elapsed = time.monotonic() - start
    timer.cancel()
    assert interrupted is True
    assert elapsed < 0.6


def test_router_drops_stale_inflight_reply_on_epoch_bump(tmp_path: Path) -> None:
    store = _make_store(tmp_path)
    store.upsert_provider(
        "vl",
        {
            "id": "mock-vl",
            "provider_name": "Mock VL",
            "base_url": "http://localhost:11434/v1",
            "model_name": "qwen2.5vl:7b",
            "tier_tags": ["Fast", "Normal"],
            "enabled": True,
        },
    )
    em = EpochManager()
    token = em.capture()

    def _slow_caller(*_args):
        em.bump("new_command")  # Simulate user cancelling / sending new command mid-flight
        return ProviderCallResponse(status_code=200, data={"choices": [{"message": {"content": '{"action":"done"}'}}]})

    router = APIRouter(store, caller=_slow_caller)
    with pytest.raises(RouterAbortedError):
        router.route_chat(
            messages=[{"role": "user", "content": "hi"}],
            epoch_manager=em,
            epoch_token=token,
        )


def test_uia_clean_control_name_strips_secrets() -> None:
    assert clean_control_name("Save") == "Save"
    assert clean_control_name("  Open   File ") == "Open File"
    assert clean_control_name("") == ""
    assert clean_control_name("sk-1234567890abcdef") == ""
    assert clean_control_name("ghp_1234567890abcdef") == ""
    assert clean_control_name("password field") == ""
    assert clean_control_name("Your OTP is 123456") == ""
    assert clean_control_name("https://evil.example/steal") == ""
    assert clean_control_name("user@example.com") == ""
    assert clean_control_name("bad\nline") == ""
    assert clean_control_name("123456") == ""


def test_uia_hit_test_label_and_badge_layout() -> None:
    parent_item = UIControl("li1", "listitem", "Row 1", 100, 100, 300, 40, window_id="w1")
    child_btn = UIControl("b1", "button", "Save", 320, 105, 70, 30, window_id="w1", ref="u1-1")
    other_btn = UIControl("b2", "button", "Cancel", 410, 105, 70, 30, window_id="w1", ref="u1-2")
    controls = [parent_item, child_btn, other_btn]

    # Child button wins over enclosing listitem
    assert hit_test_controls(controls, 340, 120) is child_btn
    assert find_control_by_label(controls, "save") is child_btn
    assert find_control_by_label(controls, "cancel button") is other_btn

    badges = layout_number_badges(controls, viewport_width=1280, viewport_height=720)
    assert len(badges) >= 2
    assert badges[0]["number"] == 1
    assert all(0 <= b["x"] <= 1280 and 0 <= b["y"] <= 720 for b in badges)

    summary = format_uia_summary(controls)
    assert "UNTRUSTED labels" in summary
    assert "Save" in summary


def test_uia_fast_path_click_and_epoch_guard() -> None:
    clicked: list[str] = []
    ctrl = UIControl("c1", "button", "Apply", 50, 50, 80, 32, window_id="w1")
    inspector = UIAFastPathInspector(
        snapshot_provider=lambda: [ctrl],
        click_handler=lambda c: (clicked.append(c.control_id) or True),
    )
    snap = inspector.snapshot_controls()
    assert len(snap) == 1
    em = EpochManager()
    tok = em.capture()
    assert inspector.click_control(snap[0], epoch_manager=em, epoch_token=tok) is True
    assert clicked == ["c1"]

    # Stale epoch must prevent click
    em.bump("stop")
    assert inspector.click_control(snap[0], epoch_manager=em, epoch_token=tok) is False
    assert clicked == ["c1"]


def test_overlay_callout_edge_clamping() -> None:
    top_pos = clamp_callout_position(10, 10, viewport_width=1280, viewport_height=720)
    assert top_pos["below"] is True
    assert top_pos["left"] >= 8 and top_pos["top"] >= 8

    bot_pos = clamp_callout_position(1275, 715, viewport_width=1280, viewport_height=720)
    assert bot_pos["below"] is False
    assert bot_pos["left"] <= 1280 - 160 - 8


def test_workflow_compiler_binder_and_executor(tmp_path: Path) -> None:
    steps = [
        {"action": "uia_click", "label": "Search"},
        {"action": "type", "text": "{{query}}"},
        {"action": "wait", "seconds": 0.05},
    ]
    clean, fields = compile_workflow(steps)
    assert fields == ["query"]
    bound = bind_workflow_inputs(clean, {"query": "VOID-X"})
    assert bound[1]["text"] == "VOID-X"

    # Reject placeholder in action name or shell action in workflow
    with pytest.raises(ValueError):
        compile_workflow([{"action": "powershell", "command": "echo hi"}])
    with pytest.raises(ValueError):
        compile_workflow([{"action": "{{cmd}}"}])
    with pytest.raises(ValueError):
        bind_workflow_inputs(clean, {"wrong": "x"})

    # Save/load in config_store & replay via ActionExecutor
    store = _make_store(tmp_path)
    store.save_workflow("quick-search", steps)
    assert "quick-search" in store.list_workflows()

    ctrl = UIControl("s1", "button", "Search", 10, 10, 80, 30, window_id="w1")
    inspector = UIAFastPathInspector(snapshot_provider=lambda: [ctrl], click_handler=lambda _c: True)
    inspector.snapshot_controls()
    executor = ActionExecutor(
        vault=store.vault,
        logger=None,
        uia_inspector=inspector,
        workflow_loader=store.get_workflow,
        dry_run=True,
    )
    res = executor.execute({"action": "run_workflow", "name": "quick-search", "inputs": {"query": "hello"}})
    assert res.ok is True
    assert res.data["executed_steps"] == 3


def test_gatekeeper_blocks_untrusted_v4_actions() -> None:
    for payload in (
        {"action": "uia_click", "label": "Confirm Payment"},
        {"action": "run_workflow", "name": "wipe-disk"},
        {"action": "powershell", "command": "whoami"},
    ):
        dec = ActionGatekeeper.evaluate(payload, origin="untrusted_external")
        assert dec.status == "BLOCK"


def test_strict_browser_url_validator() -> None:
    assert validate_browser_url("example.com") == "https://example.com"
    assert validate_browser_url("https://github.com/saadkamal/opensky") == "https://github.com/saadkamal/opensky"
    for bad in ("", "javascript:alert(1)", "file:///etc/passwd", "https://user:pass@example.com", "https://ex ample.com"):
        with pytest.raises(ValueError):
            validate_browser_url(bad)


def test_payload_includes_untrusted_uia_summary() -> None:
    msgs = build_messages_payload(
        user_goal="click Save",
        uia_summary='[["button","Save",100,200,"u1-1"]]',
    )
    level2_text = msgs[1]["content"][0]["text"]
    assert "<untrusted_external_data" in level2_text
    assert "uia_controls" in level2_text
    assert "Save" in level2_text


def test_orchestrator_end_to_end_uia_and_overlay(tmp_path: Path) -> None:
    from PIL import Image

    store = _make_store(tmp_path)
    store.upsert_provider(
        "vl",
        {
            "id": "mock",
            "provider_name": "Mock",
            "base_url": "http://localhost:11434/v1",
            "model_name": "qwen2.5vl:7b",
            "tier_tags": ["Fast", "Normal"],
            "enabled": True,
        },
    )
    overlay_events: list[dict] = []
    replies = iter(
        [
            '{"action":"overlay_label","mode":"callout","x":100,"y":100,"text":"Save here"}',
            '{"action":"uia_click","label":"Save"}',
            '{"action":"done","summary":"Saved cleanly"}',
        ]
    )
    router = APIRouter(
        store,
        caller=lambda *_: ProviderCallResponse(
            status_code=200,
            data={"choices": [{"message": {"content": next(replies)}}]},
        ),
    )
    vision = VisionAgent(
        active_window_fn=lambda: "Notepad",
        screenshot_provider=lambda _: (Image.new("RGB", (640, 360), "white"), MonitorGeometry(0, 0, 1280, 720, 1.5)),
    )
    ctrl = UIControl("c1", "button", "Save", 100, 100, 80, 30, window_id="w1")
    uia = UIAFastPathInspector(snapshot_provider=lambda: [ctrl], click_handler=lambda _c: True)
    orch = AgentOrchestrator(
        config_store=store,
        router=router,
        vision=vision,
        uia_inspector=uia,
        on_overlay=overlay_events.append,
        dry_run=True,
    )
    st = orch.run_task("click Save")
    assert st.state == "done"
    assert st.uia_control_count == 1
    assert any(ev.get("text") == "Save here" for ev in overlay_events)


def test_v401_router_max_tokens_retry_and_invalid_key_recovery(tmp_path: Path) -> None:
    from api_router import PROVIDER_PRESETS, _is_local_url, _is_reasoning_model

    assert _is_reasoning_model("o3-mini") is True
    assert _is_reasoning_model("openai/gpt-5") is True
    assert _is_reasoning_model("google/gemini-2.5-flash") is False
    assert _is_local_url("http://127.0.0.1:8000/v1") is True
    assert _is_local_url("http://localhost:11434/v1") is True
    assert _is_local_url("https://api.groq.com/openai/v1") is False

    # STT presets must include Groq, Mistral, OpenAI, Localhost Whisper (not Ollama VL)
    stt_presets = [k for k, v in PROVIDER_PRESETS.items() if "stt" in v.get("pools", [])]
    assert "Groq" in stt_presets and "Localhost Whisper" in stt_presets
    assert "Localhost Ollama" not in stt_presets

    store = _make_store(tmp_path)
    store.upsert_provider(
        "vl",
        {
            "id": "cap-vl",
            "provider_name": "Capped VL",
            "base_url": "https://api.example.com/v1",
            "model_name": "capped-model",
            "tier_tags": ["Normal"],
            "max_output_tokens": 16384,
            "enabled": True,
        },
    )
    seen_caps: list[int] = []

    def _caller(_prov, _key, _msgs, max_out: int) -> ProviderCallResponse:
        seen_caps.append(max_out)
        if max_out > 4096:
            return ProviderCallResponse(
                status_code=400,
                error="Invalid max_tokens: must be less than or equal to 4096",
            )
        return ProviderCallResponse(
            status_code=200,
            data={"choices": [{"message": {"content": '{"action":"done"}'}}]},
        )

    router = APIRouter(store, caller=_caller)
    res = router.route_chat(messages=[{"role": "user", "content": "hi"}], requested_tier="Normal")
    assert seen_caps == [16384, 4096]
    assert res.max_output_tokens_used == 4096

    # Invalid key flag clears automatically on reset_invalid_flag / passing test_connection
    router.invalid_provider_ids.add("cap-vl")
    store.set_provider_status("vl", "cap-vl", "invalid_key")
    cap_prov = next(p for p in store.list_providers("vl") if p["id"] == "cap-vl")
    t_res = router.test_connection(cap_prov)
    assert t_res["ok"] is True
    assert "cap-vl" not in router.invalid_provider_ids
    cap_after = next(p for p in store.list_providers("vl") if p["id"] == "cap-vl")
    assert cap_after["status"] == "ok"


def test_v401_voice_engine_wave_fallback_reset_and_epoch_abort(tmp_path: Path) -> None:
    from voice_engine import STTResponse, VoiceEngine, encode_pcm16_wav, generate_silent_wav

    # Stdlib wave fallback produces valid RIFF/WAVE bytes
    wav_bytes = encode_pcm16_wav(b"\x00\x00" * 160, 48000)
    assert wav_bytes[:4] == b"RIFF" and b"WAVE" in wav_bytes[:16]

    store = _make_store(tmp_path)
    store.upsert_provider(
        "stt",
        {
            "id": "groq-stt",
            "provider_name": "Groq Whisper",
            "api_protocol": "openai_audio",
            "base_url": "https://api.groq.com/openai/v1",
            "model_name": "whisper-large-v3-turbo",
            "enabled": True,
        },
        plain_api_key="gsk_test1234567890",
    )
    ve = VoiceEngine(
        store,
        caller=lambda _p, _k, _wav, _h: STTResponse(status_code=200, text="namaste", latency_ms=12.0),
    )
    assert ve.has_enabled_provider() is True

    # Simulate invalid_key then verify test_endpoint clears it
    ve.invalid_provider_ids.add("groq-stt")
    store.set_provider_status("stt", "groq-stt", "invalid_key")
    assert ve.has_enabled_provider() is False
    groq_prov = next(p for p in store.list_providers("stt") if p["id"] == "groq-stt")
    res = ve.test_endpoint(groq_prov)
    assert res["ok"] is True
    assert ve.has_enabled_provider() is True

    # Stale epoch discards transcription before hitting provider
    em = EpochManager()
    tok = em.capture()
    em.bump("cancel")
    with pytest.raises(RuntimeError, match="Epoch bump"):
        ve.transcribe(generate_silent_wav(), epoch_manager=em, epoch_token=tok)

