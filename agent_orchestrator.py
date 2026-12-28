"""Unbounded Multi-Hour Agent Orchestrator for VOID-X v4.0 (OpenSky-Hybrid).

Coordinates:
- Atomic EpochManager (drops stale in-flight replies/actions instantly on Stop/Esc/new command)
- Windows UI Automation (UIAFastPathInspector) fast-path control tree + uia_click
- RAM-only VisionAgent capture + sensitive window auto-pause
- Hardcoded 5-level build_messages_payload() assembler (with untrusted UIA summary)
- 5-Tier APIRouter with <0.1s failover and 1s-64s abortable backoff
- ActionExecutor (hardcoded Layer 3 Zero-Trust direct block + approval gates + workflows)
- BrowserEngine (ephemeral cleanup + hardcoded 5-tab full relaunch)
- Explicit-trigger TempScratchpadManager (no 30-step or 3-fail cutoff!)
- Smart ImpVaultManager (reads notes only when relevant to current step)
"""

from __future__ import annotations

import threading
from dataclasses import dataclass, field
from typing import Any, Callable

from action_executor import ActionExecutor
from api_router import APIRouter, RouterAbortedError
from browser_engine import BrowserEngine
from config_store import ConfigStore
from epoch_manager import EpochManager, EpochToken
from memory_manager import (
    ImpVaultManager,
    TempScratchpadManager,
    build_messages_payload,
    should_activate_temp_mode,
    wrap_untrusted_data,
)
from vision_agent import (
    CaptureFrame,
    UIAFastPathInspector,
    VisionAgent,
    format_uia_summary,
    parse_action_json,
    scale_coordinates,
)


@dataclass
class TaskStatus:
    state: str = "idle"  # idle | listening | thinking | speaking | paused | stopped | error | done
    message: str = "Ready"
    tier: str = "Auto"
    model: str = ""
    detected_max_output: int = 0
    used_max_output: int = 0
    step_counter: int = 0
    temp_call_counter: int = 0
    backoff_sec: int = 0
    epoch_id: int = 0
    uia_control_count: int = 0
    uia_elapsed_ms: float = 0.0
    recent_steps: list[dict[str, str]] = field(default_factory=list)


class AgentOrchestrator:
    """Runs VOID-X's unbounded execution loop with atomic Epoch cancellation."""

    def __init__(
        self,
        *,
        config_store: ConfigStore,
        router: APIRouter | None = None,
        vision: VisionAgent | None = None,
        uia_inspector: UIAFastPathInspector | None = None,
        executor: ActionExecutor | None = None,
        browser: BrowserEngine | None = None,
        temp_manager: TempScratchpadManager | None = None,
        imp_vault: ImpVaultManager | None = None,
        epoch_manager: EpochManager | None = None,
        on_status: Callable[[TaskStatus], None] | None = None,
        on_ask_user: Callable[[str], str] | None = None,
        on_approval: Callable[[str], bool] | None = None,
        on_overlay: Callable[[dict[str, Any]], None] | None = None,
        dry_run: bool = False,
    ) -> None:
        self.config_store = config_store
        self.epoch_manager = epoch_manager or EpochManager()
        self.stop_event = threading.Event()
        self.browser = browser or BrowserEngine(stop_event=self.stop_event)
        self.router = router or APIRouter(config_store=config_store)
        self.vision = vision or VisionAgent(
            max_width_px=int(config_store.get("capture", {}).get("max_width_px", 1280)),
            image_format=str(config_store.get("capture", {}).get("image_format", "JPEG")),
            jpeg_quality=int(config_store.get("capture", {}).get("jpeg_quality", 82)),
        )
        self.uia_inspector = uia_inspector or UIAFastPathInspector()
        self.temp_manager = temp_manager or TempScratchpadManager()
        self.imp_vault = imp_vault or ImpVaultManager(secret_vault=config_store.vault)
        self.on_overlay = on_overlay
        self.executor = executor or ActionExecutor(
            vault=config_store.vault,
            approval_callback=on_approval,
            browser_engine=self.browser,
            stop_event=self.stop_event,
            epoch_manager=self.epoch_manager,
            uia_inspector=self.uia_inspector,
            overlay_callback=on_overlay,
            workflow_loader=config_store.get_workflow,
            dry_run=dry_run,
        )
        self.on_status = on_status
        self.on_ask_user = on_ask_user
        self.status = TaskStatus(
            tier=str(config_store.get("active_tier", "Auto")),
            epoch_id=self.epoch_manager.current_id,
        )
        self._running_thread: threading.Thread | None = None
        self._paused_state: dict[str, Any] | None = None

    def set_overlay_callback(self, callback: Callable[[dict[str, Any]], None] | None) -> None:
        self.on_overlay = callback
        self.executor.overlay_callback = callback

    def _emit(self, **kwargs: Any) -> None:
        for k, v in kwargs.items():
            if hasattr(self.status, k):
                setattr(self.status, k, v)
        self.status.epoch_id = self.epoch_manager.current_id
        if self.on_status:
            try:
                self.on_status(self.status)
            except Exception:
                pass

    def emergency_stop(self, reason: str = "emergency_stop") -> None:
        """Atomically bump epoch_id and halt loop, waits, backoff, overlay & subprocesses."""
        self.epoch_manager.bump(reason)
        self.stop_event.set()
        self.executor.abort_now()
        self._emit(
            state="stopped",
            message=f"Stopped ({reason} | epoch #{self.epoch_manager.current_id})",
            backoff_sec=0,
        )

    def clear_stop(self) -> None:
        self.stop_event.clear()

    def start_task_async(self, user_goal: str) -> EpochToken:
        # OpenSky rule: starting a new command bumps epoch_id so stale replies drop
        token = self.epoch_manager.bump("new_command")
        self.clear_stop()
        self._running_thread = threading.Thread(
            target=self.run_task,
            args=(user_goal,),
            kwargs={"epoch_token": token},
            daemon=True,
            name=f"voidx-agent-e{token.epoch_id}",
        )
        self._running_thread.start()
        return token

    def resume_from_temp_file(self, file_path: str) -> dict[str, Any]:
        """User-triggered crash recovery ONLY (never called automatically on startup)."""
        recovered = self.temp_manager.load_crash_recovery_file(file_path)
        self._paused_state = recovered
        self._emit(
            state="paused",
            message=f"Loaded crash recovery file: {recovered['slug']} (waiting for user Start/Continue)",
        )
        return recovered

    def run_task(
        self,
        user_goal: str,
        max_steps_override: int | None = None,
        epoch_token: EpochToken | None = None,
    ) -> TaskStatus:
        """Execute an unbounded multi-hour loop until 'done', pause, or Stop/Epoch bump.

        NOTE: By design (blueprint Addendum #4), NO 30-step limit and NO 3-failure
        cutoff is imposed unless max_steps_override is explicitly passed by a test.
        """
        self.clear_stop()
        token = epoch_token if epoch_token is not None else self.epoch_manager.bump("run_task")
        goal = user_goal.strip()
        if not goal:
            self._emit(state="error", message="Empty command.")
            return self.status

        use_temp = should_activate_temp_mode(goal)
        if use_temp:
            self.temp_manager.start_session(goal[:40], goal_plan=goal)
            self._emit(temp_call_counter=1)

        recent_steps: list[dict[str, str]] = []
        step_idx = 0
        self._emit(state="thinking", message=f"Running: {goal[:60]}", step_counter=0, backoff_sec=0)

        try:
            while not self.stop_event.is_set() and not self.epoch_manager.is_stale(token):
                if max_steps_override is not None and step_idx >= max_steps_override:
                    self._emit(state="paused", message=f"Test step cap reached ({max_steps_override}).")
                    break

                step_idx += 1
                browser_status = self.browser.get_status()
                frame: CaptureFrame = self.vision.capture_ram(current_url=browser_status.current_url)
                if frame.paused:
                    self._emit(state="paused", message=frame.pause_reason)
                    if self.on_ask_user:
                        self.on_ask_user(f"{frame.pause_reason}\nClick Continue after leaving the sensitive window.")
                    break

                # OpenSky-Hybrid UIA Fast-Path snapshot (sanitized labels, <15ms typical)
                uia_enabled = bool(self.config_store.get("capture", {}).get("uia_fast_path", True))
                uia_controls = self.uia_inspector.snapshot_controls() if uia_enabled else []
                uia_summary = format_uia_summary(uia_controls) if uia_controls else ""
                if uia_controls:
                    self._emit(
                        uia_control_count=len(uia_controls),
                        uia_elapsed_ms=self.uia_inspector.last_elapsed_ms,
                    )

                temp_summary = self.temp_manager.get_summary_text() if use_temp else ""
                relevant_imp = self.imp_vault.find_relevant_notes(goal)
                dpi_meta = {
                    "left": frame.monitor.left,
                    "top": frame.monitor.top,
                    "width": frame.monitor.width,
                    "height": frame.monitor.height,
                    "dpi_scale": frame.monitor.dpi_scale,
                    "captured_width": frame.captured_width,
                    "captured_height": frame.captured_height,
                }

                # Hardcoded 5-level priority context payload (with untrusted UIA summary)
                messages = build_messages_payload(
                    user_goal=goal,
                    master_prompt=self.config_store.get_vl_prompt(),
                    screenshot_bytes=frame.image_bytes,
                    screenshot_mime=frame.mime_type,
                    dpi_metadata=dpi_meta,
                    uia_summary=uia_summary,
                    temp_summary=temp_summary,
                    imp_notes=relevant_imp,
                    recent_steps=recent_steps,
                )

                route_res = self.router.route_chat(
                    messages=messages,
                    user_command=goal,
                    screen_hint=browser_status.current_url,
                    requested_tier=str(self.config_store.get("active_tier", "Auto")),
                    stop_event=self.stop_event,
                    epoch_manager=self.epoch_manager,
                    epoch_token=token,
                )

                # Guard against stale replies arriving after Stop/Esc/new command
                if self.epoch_manager.is_stale(token):
                    self._emit(state="stopped", message="Dropped stale model reply after epoch bump.")
                    break

                self._emit(
                    state="thinking",
                    tier=route_res.tier_used,
                    model=route_res.model_name,
                    detected_max_output=route_res.detected_max_output_tokens,
                    used_max_output=route_res.max_output_tokens_used,
                    step_counter=step_idx,
                )

                try:
                    action = parse_action_json(route_res.content)
                except ValueError as parse_err:
                    # Do NOT shut down after 3 failures — log and continue debugging loop
                    err_note = f"Invalid JSON at step {step_idx}: {parse_err}"
                    if use_temp:
                        self.temp_manager.log_problem_fix(err_note, "Requesting strict JSON retry")
                    recent_steps.append({"role": "assistant", "content": route_res.content[:400]})
                    recent_steps.append({"role": "user", "content": f"ERROR: {err_note}. Output strict JSON only."})
                    continue

                # Scale normalized/resized coords to physical multi-monitor pixels for UI clicks
                if action.get("action") in ("click", "double_click", "right_click") and "x" in action and "y" in action:
                    coord_space = str(action.get("coord_space", "resized"))
                    px, py = scale_coordinates(
                        float(action["x"]),
                        float(action["y"]),
                        monitor=frame.monitor,
                        coord_space=coord_space,
                        image_width=frame.captured_width or 1280,
                        image_height=frame.captured_height or 720,
                    )
                    action["x"], action["y"] = px, py

                result = self.executor.execute(action, origin="user", epoch_token=token)
                self._emit(message=f"Step {step_idx}: {result.status} — {result.message[:90]}")

                # Post-action screenshot verification
                if result.status == "ok" and action.get("action") not in (
                    "done",
                    "ask_user",
                    "wait",
                    "smart_wait",
                    "overlay_label",
                ):
                    _, delta = self.vision.verify_post_action(frame, current_url=self.browser.get_status().current_url)
                    obs_note = f"Action {action['action']} executed (screen delta={delta:.4f})."
                else:
                    obs_note = f"Action {action['action']} -> {result.status}: {result.message[:500]}"

                # Ephemeral browser cleanup + 5-tab full relaunch check on browser_read/done
                if action.get("action") == "browser_open" and result.data and result.data.get("needs_user_login_or_captcha"):
                    self._emit(state="paused", message="Login / 2FA / CAPTCHA detected — paused for user.")
                    if self.on_ask_user:
                        self.on_ask_user("Manual login, 2FA/OTP, or CAPTCHA detected. Resume when ready.")
                    break

                if use_temp:
                    disp, _ = self.temp_manager.record_step(
                        summary_line=obs_note,
                        done_item=obs_note if result.ok else None,
                        doing_item=f"Step {step_idx}: {action['action']}",
                        problem_fix=(f"{action['action']} failed: {result.message[:120]}" if not result.ok else None),
                    )
                    self._emit(temp_call_counter=disp)

                # Wrap any external observation safely
                recent_steps.append({"role": "assistant", "content": str(action)})
                if action.get("action") == "browser_read" and result.ok:
                    recent_steps.append({"role": "user", "content": result.message})
                else:
                    recent_steps.append({"role": "user", "content": wrap_untrusted_data(obs_note, source="step_result")})
                recent_steps = recent_steps[-6:]

                if result.status == "done":
                    if self.browser.get_status().is_running:
                        self.browser.finish_browsing_task()
                    self._emit(state="done", message=result.message)
                    break
                if result.status == "ask_user":
                    self._emit(state="paused", message=result.message)
                    if self.on_ask_user:
                        reply = self.on_ask_user(result.message)
                        if not reply or self.stop_event.is_set() or self.epoch_manager.is_stale(token):
                            break
                        recent_steps.append({"role": "user", "content": f"User reply: {reply}"})
                        continue
                    break
                if result.status == "aborted":
                    self._emit(state="stopped", message=result.message)
                    break

        except RouterAbortedError:
            self._emit(state="stopped", message="Emergency Stop / Epoch bump aborted API call or backoff.")
        except Exception as exc:
            self._emit(state="error", message=str(exc))
            if use_temp:
                self.temp_manager.log_problem_fix(str(exc), "Logged for retry/inspection")

        return self.status
