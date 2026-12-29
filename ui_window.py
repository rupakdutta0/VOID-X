"""PySide6 + QML Floating Bar, Custom Provider Modal & 5-Tab Settings UI for VOID-X.

UI Components (100% English):
- Always-on-top compact floating bar:
  * QML Siri-style animated AI Orb (Idle / Listening / Thinking / Speaking)
  * Mic / Push-to-Talk toggle (Ctrl+Space)
  * 5-Tier Pill selector (Auto | Fast | Normal | Moderate | Ultra | Max)
  * Browser Globe icon (isolated Playwright + Chromium status & panel toggle)
  * Command input box + Run button
  * Red Stop button (Emergency Kill-Switch, Ctrl+Alt+X)
  * Status pill (active tier, model, detected/used max output tokens, 1/4-4/4, backoff)
  * Settings Gear icon
- Custom Provider Modal (VL & STT presets, lockable model + Fetch Models,
  keyring-only API key, tier tags, temperature, detected/adjusted max output
  tokens, timeout, custom headers JSON, inline Test Connection with latency)
- 5-Tab Settings Dialog:
  1. VL Pool + Custom Modal + inline 1-click Test (green/red tick + latency)
  2. STT Pool (Cloud + Localhost HTTP) + inline 1-click Test
  3. Dual Master Prompts + permanent unremovable Reset to Default Master Prompt
  4. Imp Vault (Desktop\\voidx-imp\\*.md view/edit/delete + keyring references)
  5. Security & System (read-only Zero-Trust status, built-in 5-Tab Browser
     Relaunch status, DPI/compression, global hotkeys, sanitized log viewer)
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any, Callable

from PySide6.QtCore import QObject, QTimer, QUrl, Qt, Signal, Slot
from PySide6.QtGui import QColor, QFont, QIcon, QKeySequence, QShortcut
from PySide6.QtQuickWidgets import QQuickWidget
from PySide6.QtWidgets import (
    QApplication,
    QCheckBox,
    QComboBox,
    QDialog,
    QDoubleSpinBox,
    QFileDialog,
    QFormLayout,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QListWidget,
    QMainWindow,
    QMessageBox,
    QPlainTextEdit,
    QPushButton,
    QScrollArea,
    QSpinBox,
    QTabWidget,
    QVBoxLayout,
    QWidget,
)

from agent_orchestrator import AgentOrchestrator, TaskStatus
from api_router import (
    PROVIDER_PRESETS,
    SELECTOR_TIERS,
    TIERS,
    build_endpoint_url,
    detect_max_output_tokens,
    normalize_openai_base_url,
)
from browser_engine import RELAUNCH_EVERY_N_TASKS
from config_store import ConfigStore
from memory_manager import ImpVaultManager
from prompts_defaults import APP_VERSION, get_immutable_security_prefix
from vision_agent import UIAFastPathInspector, layout_number_badges
from voice_engine import VoiceEngine
from workflow_manager import compile_workflow

DARK_STYLESHEET = """
QWidget { background-color: #0f172a; color: #e2e8f0; font-family: 'Segoe UI', sans-serif; font-size: 12px; }
QLineEdit, QPlainTextEdit, QComboBox, QSpinBox, QDoubleSpinBox, QListWidget {
    background-color: #1e293b; border: 1px solid #334155; border-radius: 6px; padding: 5px 8px; color: #f8fafc;
}
QPushButton {
    background-color: #1e293b; border: 1px solid #334155; border-radius: 6px; padding: 5px 10px; color: #f8fafc;
}
QPushButton:hover { background-color: #334155; border-color: #38bdf8; }
QPushButton#StopBtn { background-color: #b91c1c; border-color: #ef4444; font-weight: bold; }
QPushButton#StopBtn:hover { background-color: #dc2626; }
QPushButton#RunBtn { background-color: #0284c7; border-color: #38bdf8; font-weight: bold; }
QPushButton#RunBtn:hover { background-color: #0369a1; }
QPushButton#ResetPromptBtn { background-color: #4c1d95; border-color: #a855f7; font-weight: bold; }
QLabel#StatusPill {
    background-color: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 3px 10px; color: #7dd3fc;
}
QTabWidget::pane { border: 1px solid #334155; border-radius: 6px; }
QTabBar::tab { background: #1e293b; padding: 7px 14px; border-top-left-radius: 6px; border-top-right-radius: 6px; margin-right: 2px; }
QTabBar::tab:selected { background: #0284c7; color: #ffffff; font-weight: bold; }
"""


class UIBridge(QObject):
    """Thread-safe signal bridge from background agent threads to Qt main thread."""

    status_updated = Signal(object)
    audio_level_updated = Signal(float)
    ask_user_requested = Signal(str, object)
    approval_requested = Signal(str, object)
    overlay_updated = Signal(dict)
    mic_hotkey_triggered = Signal()
    stop_hotkey_triggered = Signal()


class ScreenOverlayWindow(QWidget):
    """Transparent click-through full-screen QML overlay (overlay.qml)."""

    def __init__(self, qml_path: Path) -> None:
        super().__init__(None)
        self.setWindowFlags(
            Qt.WindowStaysOnTopHint
            | Qt.FramelessWindowHint
            | Qt.Tool
            | Qt.WindowTransparentForInput
        )
        self.setAttribute(Qt.WA_TranslucentBackground, True)
        self.setAttribute(Qt.WA_TransparentForMouseEvents, True)
        self.setAttribute(Qt.WA_ShowWithoutActivating, True)

        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        self.qml_widget = QQuickWidget(self)
        self.qml_widget.setResizeMode(QQuickWidget.SizeRootObjectToView)
        self.qml_widget.setClearColor(Qt.transparent)
        self.qml_widget.setAttribute(Qt.WA_AlwaysStackOnTop, True)
        if qml_path.exists():
            self.qml_widget.setSource(QUrl.fromLocalFile(str(qml_path)))
        layout.addWidget(self.qml_widget)

        self._ttl_timer = QTimer(self)
        self._ttl_timer.setSingleShot(True)
        self._ttl_timer.timeout.connect(self.clear)
        self._active_badges: list[dict[str, Any]] = []

    def _fit_primary_screen(self) -> None:
        screen = QApplication.primaryScreen()
        if screen is not None:
            self.setGeometry(screen.geometry())

    def _set_root_prop(self, name: str, value: Any) -> None:
        root = self.qml_widget.rootObject()
        if root is not None:
            root.setProperty(name, value)

    def show_badges(self, badges: list[dict[str, Any]], ttl_ms: int = 20000) -> None:
        self._fit_primary_screen()
        self._active_badges = list(badges)
        self._set_root_prop("badges", self._active_badges)
        self._set_root_prop("callouts", [])
        self._set_root_prop("overlayVisible", bool(self._active_badges))
        if self._active_badges:
            self.show()
            self._ttl_timer.start(max(1000, min(60000, int(ttl_ms))))
        else:
            self.hide()

    def show_callout(self, payload: dict[str, Any]) -> None:
        self._fit_primary_screen()
        callout = {
            "x": float(payload.get("x", 0)),
            "y": float(payload.get("y", 0)),
            "w": float(payload.get("w", 0)),
            "h": float(payload.get("h", 0)),
            "text": str(payload.get("text", "")),
            "kind": str(payload.get("kind", "label")),
        }
        self._set_root_prop("callouts", [callout])
        self._set_root_prop("overlayVisible", True)
        self.show()
        self._ttl_timer.start(max(1000, min(60000, int(payload.get("ttl_ms", 20000)))))

    def clear(self) -> None:
        self._ttl_timer.stop()
        self._active_badges = []
        self._set_root_prop("badges", [])
        self._set_root_prop("callouts", [])
        self._set_root_prop("overlayVisible", False)
        self.hide()

    @property
    def active_badges(self) -> list[dict[str, Any]]:
        return list(self._active_badges)


class CustomProviderModal(QDialog):
    """Add/edit VL or STT provider with max output detector & inline Test Connection."""

    def __init__(
        self,
        parent: QWidget,
        *,
        pool: str,
        config_store: ConfigStore,
        orchestrator: AgentOrchestrator,
        voice_engine: VoiceEngine,
        existing: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(parent)
        self.pool = pool
        self.config_store = config_store
        self.orchestrator = orchestrator
        self.voice_engine = voice_engine
        self.existing = existing or {}
        self.setWindowTitle(f"Custom {pool.upper()} Provider")
        self.setMinimumWidth(520)

        layout = QVBoxLayout(self)
        form = QFormLayout()

        self.preset_combo = QComboBox()
        pool_presets = [
            name
            for name, meta in PROVIDER_PRESETS.items()
            if pool in meta.get("pools", ["vl", "stt"])
        ]
        # Default STT Pool to Groq Whisper (NOT Ollama VL)
        if pool == "stt" and "Groq" in pool_presets:
            pool_presets.remove("Groq")
            pool_presets.insert(0, "Groq")
        self.preset_combo.addItems(pool_presets or list(PROVIDER_PRESETS.keys()))
        self.preset_combo.currentTextChanged.connect(self._apply_preset)
        form.addRow("Preset:", self.preset_combo)

        self.name_edit = QLineEdit(str(self.existing.get("provider_name", "")))
        form.addRow("Provider Name:", self.name_edit)

        self.protocol_combo = QComboBox()
        self.protocol_combo.addItems(["openai_compatible", "openai_audio"])
        self.protocol_combo.setCurrentText(str(self.existing.get("api_protocol", "openai_audio" if pool == "stt" else "openai_compatible")))
        form.addRow("API Protocol:", self.protocol_combo)

        self.base_url_edit = QLineEdit(str(self.existing.get("base_url", "")))
        self.base_url_edit.setPlaceholderText(
            "e.g. https://api.groq.com/openai/v1 or http://localhost:8000/v1"
            if pool == "stt"
            else "e.g. http://localhost:11434/v1 or https://openrouter.ai/api/v1"
        )
        form.addRow("Base URL:", self.base_url_edit)

        self.endpoints_preview_lbl = QLabel("")
        self.endpoints_preview_lbl.setStyleSheet("color: #7dd3fc; font-size: 11px;")
        self.endpoints_preview_lbl.setWordWrap(True)
        self.base_url_edit.textChanged.connect(self._update_endpoint_preview)
        form.addRow("Active Endpoints:", self.endpoints_preview_lbl)

        model_row = QHBoxLayout()
        self.model_edit = QLineEdit(str(self.existing.get("model_name", "")))
        self.model_lock_cb = QCheckBox("Lock")
        self.model_lock_cb.setChecked(bool(self.existing.get("model_locked", False)))
        self.model_lock_cb.toggled.connect(lambda locked: self.model_edit.setReadOnly(locked))
        self.model_edit.setReadOnly(self.model_lock_cb.isChecked())
        fetch_btn = QPushButton("Fetch Models")
        fetch_btn.clicked.connect(self._fetch_models)
        model_row.addWidget(self.model_edit, 1)
        model_row.addWidget(self.model_lock_cb)
        model_row.addWidget(fetch_btn)
        form.addRow("Model Name:", model_row)

        self._fetched_models: dict[str, int] = {}
        self.fetched_combo = QComboBox()
        self.fetched_combo.setPlaceholderText("Click 'Fetch Models' to load from /v1/models...")
        self.fetched_combo.setVisible(False)
        self.fetched_combo.currentTextChanged.connect(self._on_fetched_model_selected)
        form.addRow("Fetched Models:", self.fetched_combo)

        self.api_key_edit = QLineEdit()
        self.api_key_edit.setEchoMode(QLineEdit.Password)
        existing_ref = str(self.existing.get("api_key_ref", "")).strip()
        has_saved_key = bool(existing_ref and self.config_store.vault.has_secret(existing_ref))
        if has_saved_key:
            self.api_key_edit.setPlaceholderText("•••••• (Saved in keyring — leave blank to keep)")
        else:
            self.api_key_edit.setPlaceholderText("Stored in Windows Credential Manager (keyring); optional for Localhost")
        form.addRow("API Key (keyring):", self.api_key_edit)

        self.tier_boxes: dict[str, QCheckBox] = {}
        if pool == "vl":
            tiers_row = QHBoxLayout()
            existing_tags = set(self.existing.get("tier_tags", ["Normal"]))
            for t in TIERS:
                cb = QCheckBox(t)
                cb.setChecked(t in existing_tags)
                self.tier_boxes[t] = cb
                tiers_row.addWidget(cb)
            form.addRow("Tier Tags:", tiers_row)

        self.temp_spin = QDoubleSpinBox()
        self.temp_spin.setRange(0.0, 2.0)
        self.temp_spin.setSingleStep(0.05)
        self.temp_spin.setValue(float(self.existing.get("temperature", 0.1)))
        if pool == "vl":
            form.addRow("Temperature:", self.temp_spin)

        det_default = int(self.existing.get("detected_max_output_tokens", 16384))
        self.detected_lbl = QLabel(f"{det_default:,} tokens (auto-detected)")
        self.max_out_spin = QSpinBox()
        self.max_out_spin.setRange(256, 1_048_576)
        self.max_out_spin.setValue(int(self.existing.get("max_output_tokens", det_default)))
        if pool == "vl":
            form.addRow("Detected Max Output:", self.detected_lbl)
            form.addRow("Max Output Tokens:", self.max_out_spin)

        self.timeout_spin = QSpinBox()
        self.timeout_spin.setRange(5, 600)
        self.timeout_spin.setValue(int(self.existing.get("timeout_sec", 45 if pool == "stt" else 60)))
        form.addRow("Timeout (sec):", self.timeout_spin)

        self.headers_edit = QPlainTextEdit(json.dumps(self.existing.get("custom_headers", {}), indent=2))
        self.headers_edit.setMaximumHeight(75)
        form.addRow("Custom Headers (JSON):", self.headers_edit)

        self.enabled_cb = QCheckBox("Enabled")
        self.enabled_cb.setChecked(bool(self.existing.get("enabled", True)))
        form.addRow("", self.enabled_cb)

        layout.addLayout(form)

        self.test_result_lbl = QLabel("Not tested yet.")
        self.test_result_lbl.setWordWrap(True)
        layout.addWidget(self.test_result_lbl)

        btn_row = QHBoxLayout()
        test_btn = QPushButton("Test Connection")
        test_btn.clicked.connect(self._test_connection)
        save_btn = QPushButton("Save Provider")
        save_btn.setObjectName("RunBtn")
        save_btn.clicked.connect(self._save)
        cancel_btn = QPushButton("Cancel")
        cancel_btn.clicked.connect(self.reject)
        btn_row.addWidget(test_btn)
        btn_row.addStretch(1)
        btn_row.addWidget(cancel_btn)
        btn_row.addWidget(save_btn)
        layout.addLayout(btn_row)

        if not self.existing:
            self._apply_preset(self.preset_combo.currentText())
        self._update_endpoint_preview(self.base_url_edit.text())

    def _update_endpoint_preview(self, raw_url: str) -> None:
        raw = (raw_url or "").strip()
        if not raw:
            hint = "/audio/transcriptions" if self.pool == "stt" else "/chat/completions"
            self.endpoints_preview_lbl.setText(f"Enter Base URL to preview /models and {hint} endpoints.")
            return
        models_url = build_endpoint_url(raw, "models")
        if self.pool == "vl":
            chat_url = build_endpoint_url(raw, "chat/completions")
            self.endpoints_preview_lbl.setText(f"GET {models_url}\nPOST {chat_url}")
        else:
            stt_url = build_endpoint_url(raw, "audio/transcriptions")
            self.endpoints_preview_lbl.setText(f"GET {models_url}\nPOST {stt_url}")

    def _on_fetched_model_selected(self, model_id: str) -> None:
        mid = (model_id or "").strip()
        if not mid or mid not in self._fetched_models:
            return
        if not self.model_lock_cb.isChecked():
            self.model_edit.setText(mid)
        if self.pool == "vl":
            det = self._fetched_models[mid]
            self.detected_lbl.setText(f"{det:,} tokens (auto-detected)")
            self.max_out_spin.setValue(det)

    def _apply_preset(self, preset_name: str) -> None:
        preset = PROVIDER_PRESETS.get(preset_name)
        if not preset:
            return
        if not self.existing:
            self.name_edit.setText(f"{preset_name} ({self.pool.upper()})" if self.pool == "stt" else preset_name)
            self.base_url_edit.setText(str(preset["base_url"]))
            self.protocol_combo.setCurrentText(
                "openai_audio" if self.pool == "stt" else str(preset["api_protocol"])
            )
            default_model = (
                preset.get("default_stt_model") if self.pool == "stt" else preset.get("default_model")
            ) or ""
            if default_model and not self.model_lock_cb.isChecked():
                self.model_edit.setText(str(default_model))
            if self.pool == "vl":
                tags = set(preset.get("tier_tags", []))
                for t, cb in self.tier_boxes.items():
                    cb.setChecked(t in tags)

    def _build_dict(self, *, require_model: bool = True, reset_status: bool = False) -> dict[str, Any]:
        from urllib.parse import urlparse

        headers = json.loads(self.headers_edit.toPlainText().strip() or "{}")
        if not isinstance(headers, dict):
            raise ValueError("Custom headers must be a JSON object.")
        model_name = self.model_edit.text().strip()
        normalized_url = normalize_openai_base_url(self.base_url_edit.text())
        if not normalized_url:
            raise ValueError("Base URL cannot be empty.")
        if require_model and not model_name:
            raise ValueError("Model Name cannot be empty (type a model or click 'Fetch Models').")
        host = (urlparse(normalized_url).hostname or "").lower()
        is_local = host in ("localhost", "127.0.0.1", "::1", "0.0.0.0")
        detected = detect_max_output_tokens(model_name)
        status = "untested" if reset_status else self.existing.get("status", "untested")
        data: dict[str, Any] = {
            "id": self.existing.get("id", ""),
            "provider_name": self.name_edit.text().strip() or "Custom Provider",
            "api_protocol": self.protocol_combo.currentText(),
            "base_url": normalized_url,
            "model_name": model_name,
            "model_locked": self.model_lock_cb.isChecked(),
            "api_key_ref": self.existing.get("api_key_ref", ""),
            "requires_api_key": not is_local,
            "timeout_sec": self.timeout_spin.value(),
            "custom_headers": headers,
            "enabled": self.enabled_cb.isChecked(),
            "status": status,
        }
        if self.pool == "vl":
            data["tier_tags"] = [t for t, cb in self.tier_boxes.items() if cb.isChecked()] or ["Normal"]
            data["temperature"] = self.temp_spin.value()
            data["detected_max_output_tokens"] = detected
            data["max_output_tokens"] = self.max_out_spin.value()
        return data

    def _fetch_models(self) -> None:
        try:
            data = self._build_dict(require_model=False)
            models_url = build_endpoint_url(data["base_url"], "models")
            models = self.orchestrator.router.fetch_models(data, api_key=self.api_key_edit.text().strip() or None)
            if not models:
                self.fetched_combo.setVisible(False)
                self.test_result_lbl.setText(f"No models returned by {models_url}.")
                return
            self._fetched_models = {m["id"]: int(m["detected_max_output_tokens"]) for m in models}
            current_typed = self.model_edit.text().strip()
            self.fetched_combo.blockSignals(True)
            self.fetched_combo.clear()
            for m in models:
                self.fetched_combo.addItem(m["id"])
            if current_typed in self._fetched_models:
                self.fetched_combo.setCurrentText(current_typed)
                chosen_id = current_typed
            else:
                chosen_id = models[0]["id"]
            self.fetched_combo.setVisible(True)
            self.fetched_combo.blockSignals(False)

            if not self.model_lock_cb.isChecked() and not current_typed:
                self.model_edit.setText(chosen_id)
            if self.pool == "vl":
                det = self._fetched_models[chosen_id]
                self.detected_lbl.setText(f"{det:,} tokens (auto-detected)")
                self.max_out_spin.setValue(det)
            self.test_result_lbl.setText(
                f"✔ Fetched {len(models)} model(s) from {models_url}. Select one in 'Fetched Models'."
            )
        except Exception as exc:
            self.test_result_lbl.setText(f"✘ Fetch failed: {exc}")

    def _test_connection(self) -> None:
        try:
            data = self._build_dict(require_model=True)
            plain_key = self.api_key_edit.text().strip() or None
            if self.pool == "vl":
                res = self.orchestrator.router.test_connection(data, plain_api_key=plain_key)
                det = int(res["detected_max_output_tokens"])
                self.detected_lbl.setText(f"{det:,} tokens (auto-detected)")
                if self.max_out_spin.value() == 16384:
                    self.max_out_spin.setValue(det)
                if res["ok"]:
                    if data.get("id"):
                        self.orchestrator.router.invalid_provider_ids.discard(str(data["id"]))
                    self.test_result_lbl.setText(f"✔ Connected — {res['latency_ms']} ms | Max Output: {det:,}")
                else:
                    self.test_result_lbl.setText(f"✘ Failed (HTTP {res['status_code']}) — {res['error']}")
            else:
                res = self.voice_engine.test_endpoint(data, plain_api_key=plain_key)
                if res["ok"]:
                    if data.get("id"):
                        self.voice_engine.invalid_provider_ids.discard(str(data["id"]))
                    self.test_result_lbl.setText(f"✔ STT Connected — {res['latency_ms']} ms")
                else:
                    self.test_result_lbl.setText(f"✘ Failed (HTTP {res['status_code']}) — {res['error']}")
        except Exception as exc:
            self.test_result_lbl.setText(f"✘ Error: {exc}")

    def _save(self) -> None:
        try:
            plain_key = self.api_key_edit.text().strip() or None
            # Reset invalid_key status when saving/updating a provider so fixed keys recover immediately
            data = self._build_dict(require_model=True, reset_status=True)
            saved = self.config_store.upsert_provider(self.pool, data, plain_api_key=plain_key)
            pid = str(saved.get("id", ""))
            if pid:
                if self.pool == "vl":
                    self.orchestrator.router.reset_invalid_flag(pid)
                else:
                    self.voice_engine.reset_invalid_flag(pid)
            self.accept()
        except Exception as exc:
            QMessageBox.warning(self, "Invalid Provider", str(exc))


class SettingsDialog(QDialog):
    """5-Tab Settings Window matching VOID-X v3.3 blueprint."""

    def __init__(
        self,
        parent: QWidget,
        *,
        config_store: ConfigStore,
        orchestrator: AgentOrchestrator,
        voice_engine: VoiceEngine,
        imp_vault: ImpVaultManager,
    ) -> None:
        super().__init__(parent)
        self.config_store = config_store
        self.orchestrator = orchestrator
        self.voice_engine = voice_engine
        self.imp_vault = imp_vault

        self.setWindowTitle("VOID-X Settings")
        self.setMinimumSize(780, 560)
        self.setStyleSheet(DARK_STYLESHEET)

        root = QVBoxLayout(self)
        tabs = QTabWidget()
        tabs.addTab(self._build_pool_tab("vl"), "1. VL Pool")
        tabs.addTab(self._build_pool_tab("stt"), "2. STT Pool")
        tabs.addTab(self._build_prompts_tab(), "3. Master Prompts")
        tabs.addTab(self._build_imp_vault_tab(), "4. Imp Vault")
        tabs.addTab(self._build_security_tab(), "5. Security & System")
        root.addWidget(tabs)

    def _build_pool_tab(self, pool: str) -> QWidget:
        widget = QWidget()
        layout = QVBoxLayout(widget)
        header = QHBoxLayout()
        header.addWidget(QLabel(f"{'Vision-Language' if pool == 'vl' else 'Speech-to-Text'} Providers (Keys stored in keyring only)"))
        add_btn = QPushButton("+ Add Provider")
        add_btn.setObjectName("RunBtn")
        container = QVBoxLayout()
        scroll = QScrollArea()
        scroll.setWidgetResizable(True)
        inner = QWidget()
        inner.setLayout(container)
        scroll.setWidget(inner)

        def refresh() -> None:
            while container.count():
                item = container.takeAt(0)
                if item.widget():
                    item.widget().deleteLater()
            providers = self.config_store.list_providers(pool)
            if not providers:
                container.addWidget(QLabel("No providers configured yet. Click '+ Add Provider'."))
            for p in providers:
                row = QHBoxLayout()
                status_badge = QLabel("●")
                st = p.get("status", "untested")
                status_badge.setStyleSheet(
                    "color: #22c55e;" if st == "ok" else ("color: #ef4444;" if st == "invalid_key" else "color: #94a3b8;")
                )
                label_text = f"{p.get('provider_name')} — {p.get('model_name')}"
                if pool == "vl":
                    label_text += f" | Tiers: {', '.join(p.get('tier_tags', []))} | MaxOut: {p.get('max_output_tokens', 16384)}"
                if st == "invalid_key":
                    label_text += " [INVALID KEY 401/403]"
                name_lbl = QLabel(label_text)
                latency_lbl = QLabel("")
                test_btn = QPushButton("Test")
                edit_btn = QPushButton("Edit")
                del_btn = QPushButton("Remove")

                def make_test(prov: dict[str, Any], badge: QLabel, lat: QLabel) -> Callable[[], None]:
                    def _run() -> None:
                        if pool == "vl":
                            res = self.orchestrator.router.test_connection(prov)
                        else:
                            res = self.voice_engine.test_endpoint(prov)
                        if res["ok"]:
                            badge.setStyleSheet("color: #22c55e;")
                            lat.setText(f"✔ {res['latency_ms']}ms")
                            self.config_store.set_provider_status(pool, prov["id"], "ok")
                        else:
                            badge.setStyleSheet("color: #ef4444;")
                            lat.setText(f"✘ HTTP {res['status_code']}")
                    return _run

                def make_edit(prov: dict[str, Any]) -> Callable[[], None]:
                    def _run() -> None:
                        dlg = CustomProviderModal(
                            self,
                            pool=pool,
                            config_store=self.config_store,
                            orchestrator=self.orchestrator,
                            voice_engine=self.voice_engine,
                            existing=prov,
                        )
                        if dlg.exec() == QDialog.Accepted:
                            refresh()
                    return _run

                def make_del(pid: str) -> Callable[[], None]:
                    def _run() -> None:
                        self.config_store.remove_provider(pool, pid)
                        refresh()
                    return _run

                test_btn.clicked.connect(make_test(p, status_badge, latency_lbl))
                edit_btn.clicked.connect(make_edit(p))
                del_btn.clicked.connect(make_del(str(p.get("id", ""))))

                row.addWidget(status_badge)
                row.addWidget(name_lbl, 1)
                row.addWidget(latency_lbl)
                row.addWidget(test_btn)
                row.addWidget(edit_btn)
                row.addWidget(del_btn)
                box = QWidget()
                box.setLayout(row)
                container.addWidget(box)
            container.addStretch(1)

        def open_add() -> None:
            dlg = CustomProviderModal(
                self,
                pool=pool,
                config_store=self.config_store,
                orchestrator=self.orchestrator,
                voice_engine=self.voice_engine,
            )
            if dlg.exec() == QDialog.Accepted:
                refresh()

        add_btn.clicked.connect(open_add)
        header.addStretch(1)
        header.addWidget(add_btn)
        layout.addLayout(header)
        layout.addWidget(scroll, 1)
        refresh()
        return widget

    def _build_prompts_tab(self) -> QWidget:
        widget = QWidget()
        layout = QVBoxLayout(widget)
        layout.addWidget(QLabel("Active VL Master System Prompt (immutable Zero-Trust header is always prepended in Python):"))
        self.vl_prompt_edit = QPlainTextEdit(self.config_store.get_vl_prompt())
        layout.addWidget(self.vl_prompt_edit, 2)

        layout.addWidget(QLabel("Active STT Multilingual Prompt Hint:"))
        self.stt_hint_edit = QPlainTextEdit(self.config_store.get_stt_hint())
        self.stt_hint_edit.setMaximumHeight(95)
        layout.addWidget(self.stt_hint_edit, 1)

        btn_row = QHBoxLayout()
        # Permanent, unremovable factory reset button required by blueprint
        reset_btn = QPushButton("Reset to Default Master Prompt")
        reset_btn.setObjectName("ResetPromptBtn")
        save_btn = QPushButton("Save Prompts")
        save_btn.setObjectName("RunBtn")

        def _reset() -> None:
            self.vl_prompt_edit.setPlainText(self.config_store.reset_vl_prompt_to_default())
            self.stt_hint_edit.setPlainText(self.config_store.reset_stt_hint_to_default())
            QMessageBox.information(self, "Prompts Reset", "Factory Default Master Prompts restored.")

        def _save() -> None:
            self.config_store.set_vl_prompt(self.vl_prompt_edit.toPlainText())
            self.config_store.set_stt_hint(self.stt_hint_edit.toPlainText())
            QMessageBox.information(self, "Saved", "Active prompts saved.")

        reset_btn.clicked.connect(_reset)
        save_btn.clicked.connect(_save)
        btn_row.addWidget(reset_btn)
        btn_row.addStretch(1)
        btn_row.addWidget(save_btn)
        layout.addLayout(btn_row)
        return widget

    def _build_imp_vault_tab(self) -> QWidget:
        widget = QWidget()
        layout = QVBoxLayout(widget)
        layout.addWidget(QLabel(f"Imp Vault ({self.imp_vault.vault_dir}) — Never auto-deleted or auto-compacted; secrets live in keyring only."))

        split = QHBoxLayout()
        note_list = QListWidget()
        note_editor = QPlainTextEdit()
        split.addWidget(note_list, 1)
        split.addWidget(note_editor, 2)
        layout.addLayout(split, 1)

        def refresh_list() -> None:
            note_list.clear()
            for p in self.imp_vault.list_notes():
                note_list.addItem(p.name)

        def on_select() -> None:
            item = note_list.currentItem()
            if item:
                note_editor.setPlainText(self.imp_vault.read_note(item.text()))

        def save_note() -> None:
            item = note_list.currentItem()
            if not item:
                return
            try:
                self.imp_vault.update_note(item.text(), note_editor.toPlainText())
                QMessageBox.information(self, "Saved", f"Updated {item.text()}.")
            except Exception as exc:
                QMessageBox.warning(self, "Blocked", str(exc))

        def delete_note() -> None:
            item = note_list.currentItem()
            if not item:
                return
            if QMessageBox.question(self, "Confirm Delete", f"Permanently delete '{item.text()}'?") == QMessageBox.Yes:
                self.imp_vault.delete_note(item.text())
                note_editor.clear()
                refresh_list()

        note_list.itemSelectionChanged.connect(on_select)
        btns = QHBoxLayout()
        ref_btn = QPushButton("Refresh")
        save_btn = QPushButton("Save Note")
        del_btn = QPushButton("Delete Note")
        ref_btn.clicked.connect(refresh_list)
        save_btn.clicked.connect(save_note)
        del_btn.clicked.connect(delete_note)
        btns.addWidget(ref_btn)
        btns.addStretch(1)
        btns.addWidget(del_btn)
        btns.addWidget(save_btn)
        layout.addLayout(btns)
        refresh_list()
        return widget

    def _build_security_tab(self) -> QWidget:
        widget = QWidget()
        layout = QVBoxLayout(widget)
        b_status = self.orchestrator.browser.get_status()
        hotkeys = self.config_store.get("hotkeys", {})
        cap = self.config_store.get("capture", {})

        info = QPlainTextEdit()
        info.setReadOnly(True)
        info.setPlainText(
            "IMMUTABLE SECURITY & SYSTEM STATUS (READ-ONLY — SOURCE CODE ENFORCED)\n"
            "=====================================================================\n"
            "• 3-Layer Zero-Trust Prompt-Injection Defense : ACTIVE (Hardcoded Direct Block)\n"
            "• Secret Storage                              : keyring (service='voidx')\n"
            "• Banking / Password Window Auto-Pause        : ACTIVE\n"
            f"• Built-In 5-Tab Browser Full Relaunch        : LOCKED EVERY {RELAUNCH_EVERY_N_TASKS} TABS/TASKS\n"
            f"  Current Counter                             : {b_status.tasks_since_relaunch}/{b_status.relaunch_limit} (Total relaunches: {b_status.total_relaunches})\n"
            f"• Screen Capture Max Width                    : {cap.get('max_width_px', 1280)}px ({cap.get('image_format', 'JPEG')}, RAM-only)\n"
            f"• Global Wake / Push-to-Talk Hotkey           : {hotkeys.get('wake_ptt', 'Ctrl+Space')}\n"
            f"• Global Emergency Kill-Switch Hotkey         : {hotkeys.get('emergency_stop', 'Ctrl+Alt+X')}\n\n"
            "LAYER 1 IMMUTABLE HEADER:\n"
            f"{get_immutable_security_prefix()}"
        )
        layout.addWidget(info, 1)
        return widget


class VoidXFloatingBar(QMainWindow):
    """Always-on-top compact floating bar hosting the QML animated AI Orb."""

    def __init__(
        self,
        *,
        config_store: ConfigStore,
        orchestrator: AgentOrchestrator,
        voice_engine: VoiceEngine,
        imp_vault: ImpVaultManager,
    ) -> None:
        super().__init__()
        self.config_store = config_store
        self.orchestrator = orchestrator
        self.voice_engine = voice_engine
        self.imp_vault = imp_vault
        self.bridge = UIBridge()
        self._mic_active = False

        def _asset(rel: str) -> Path:
            meipass = getattr(sys, "_MEIPASS", None)
            if meipass:
                cand = Path(meipass) / rel
                if cand.exists():
                    return cand
            return Path(__file__).resolve().parent / rel

        self.setWindowTitle(f"VOID-X v{APP_VERSION}")
        icon_path = _asset("assets/voidx_icon.png")
        if icon_path.exists():
            self.setWindowIcon(QIcon(str(icon_path)))
        self.setWindowFlags(Qt.WindowStaysOnTopHint | Qt.Tool)
        self.setMinimumWidth(920)
        self.setStyleSheet(DARK_STYLESHEET)

        # Transparent click-through QML Screen Overlay (OpenSky-Hybrid)
        self.overlay = ScreenOverlayWindow(_asset("overlay.qml"))

        central = QWidget()
        self.setCentralWidget(central)
        bar = QHBoxLayout(central)
        bar.setContentsMargins(10, 6, 10, 6)
        bar.setSpacing(8)

        # Siri-style Animated AI Orb (QML)
        self.orb_widget = QQuickWidget()
        self.orb_widget.setResizeMode(QQuickWidget.SizeRootObjectToView)
        self.orb_widget.setClearColor(QColor("#0f172a"))
        self.orb_widget.setFixedSize(56, 56)
        qml_path = _asset("orb.qml")
        if qml_path.exists():
            self.orb_widget.setSource(QUrl.fromLocalFile(str(qml_path)))
        bar.addWidget(self.orb_widget)

        # Mic / Push-to-Talk button
        self.mic_btn = QPushButton("Mic")
        self.mic_btn.setToolTip("Toggle Push-to-Talk (Ctrl+Space)")
        self.mic_btn.clicked.connect(self.toggle_mic)
        bar.addWidget(self.mic_btn)

        # 5-Tier Pill Selector
        self.tier_combo = QComboBox()
        self.tier_combo.addItems(list(SELECTOR_TIERS))
        self.tier_combo.setCurrentText(str(self.config_store.get("active_tier", "Auto")))
        self.tier_combo.currentTextChanged.connect(lambda t: self.config_store.set("active_tier", t))
        bar.addWidget(self.tier_combo)

        # UI Automation Numbered Overlay Toggle (OpenSky Numbers pattern)
        self.numbers_btn = QPushButton("#")
        self.numbers_btn.setToolTip("Toggle numbered UI Automation overlay badges")
        self.numbers_btn.setFixedWidth(34)
        self.numbers_btn.clicked.connect(self.toggle_number_overlay)
        bar.addWidget(self.numbers_btn)

        # Isolated Browser Globe Toggle
        self.globe_btn = QPushButton("Browser")
        self.globe_btn.setToolTip("Toggle isolated ephemeral Playwright Chromium panel")
        self.globe_btn.clicked.connect(self._show_browser_status)
        bar.addWidget(self.globe_btn)

        # Command Input
        self.cmd_edit = QLineEdit()
        self.cmd_edit.setPlaceholderText("Ask VOID-X v4.0 anything (English / Hindi / Bengali / Hinglish)...")
        self.cmd_edit.returnPressed.connect(self._run_command)
        bar.addWidget(self.cmd_edit, 1)

        self.run_btn = QPushButton("Run")
        self.run_btn.setObjectName("RunBtn")
        self.run_btn.clicked.connect(self._run_command)
        bar.addWidget(self.run_btn)

        # Red Emergency Stop button
        self.stop_btn = QPushButton("STOP")
        self.stop_btn.setObjectName("StopBtn")
        self.stop_btn.setToolTip("Instant Emergency Kill-Switch (Ctrl+Alt+X / Esc)")
        self.stop_btn.clicked.connect(self.trigger_emergency_stop)
        bar.addWidget(self.stop_btn)

        # Status Pill
        self.status_pill = QLabel("Idle | Auto | e0 | 0/4")
        self.status_pill.setObjectName("StatusPill")
        bar.addWidget(self.status_pill)

        # Settings Gear button
        self.gear_btn = QPushButton("Settings")
        self.gear_btn.clicked.connect(self._open_settings)
        bar.addWidget(self.gear_btn)

        # OpenSky pattern: Esc immediately bumps epoch & clears overlay
        self._esc_shortcut = QShortcut(QKeySequence(Qt.Key_Escape), self)
        self._esc_shortcut.activated.connect(self.trigger_emergency_stop)

        # Bridge connections
        self.bridge.status_updated.connect(self._apply_status)
        self.bridge.audio_level_updated.connect(self._apply_audio_level)
        self.bridge.overlay_updated.connect(self._apply_overlay_payload)
        self.bridge.stt_completed.connect(self._on_stt_completed)
        self.bridge.stt_failed.connect(self._on_stt_failed)
        self.orchestrator.on_status = lambda st: self.bridge.status_updated.emit(st)
        self.orchestrator.set_overlay_callback(lambda payload: self.bridge.overlay_updated.emit(payload))

    def _set_orb_prop(self, name: str, value: Any) -> None:
        root_obj = self.orb_widget.rootObject()
        if root_obj is not None:
            root_obj.setProperty(name, value)

    @Slot(dict)
    def _apply_overlay_payload(self, payload: dict[str, Any]) -> None:
        mode = str(payload.get("mode", "callout")).lower()
        if mode == "clear":
            self.overlay.clear()
        elif mode == "numbers":
            self.toggle_number_overlay(force_show=True)
        else:
            self.overlay.show_callout(payload)

    def clear_overlay(self) -> None:
        self.overlay.clear()

    def toggle_number_overlay(self, force_show: bool = False) -> None:
        if not force_show and self.overlay.active_badges:
            self.overlay.clear()
            return
        controls = self.orchestrator.uia_inspector.snapshot_controls()
        screen = QApplication.primaryScreen()
        geo = screen.geometry() if screen is not None else None
        vw = geo.width() if geo is not None else 1920
        vh = geo.height() if geo is not None else 1080
        vl = geo.left() if geo is not None else 0
        vt = geo.top() if geo is not None else 0
        badges = layout_number_badges(
            controls,
            viewport_left=vl,
            viewport_top=vt,
            viewport_width=vw,
            viewport_height=vh,
        )
        if badges:
            self.overlay.show_badges(badges, ttl_ms=20000)
            self.status_pill.setText(f"Overlay: {len(badges)} UI controls numbered")
        else:
            self.overlay.clear()
            self.status_pill.setText("No UIA controls in foreground")

    @Slot(object)
    def _apply_status(self, st: TaskStatus) -> None:
        orb_state = st.state if st.state in ("idle", "listening", "thinking", "speaking", "paused", "error") else "idle"
        self._set_orb_prop("orbState", orb_state)
        tok_badge = f" {st.used_max_output:,}/{st.detected_max_output:,}" if st.detected_max_output else ""
        backoff = f" | 429:{st.backoff_sec}s" if st.backoff_sec else ""
        counter = f"{st.temp_call_counter}/4" if st.temp_call_counter else f"Step {st.step_counter}"
        uia_tag = f" | UIA:{st.uia_control_count}" if st.uia_control_count else ""
        self.status_pill.setText(f"{st.tier} | {st.model or 'Ready'}{tok_badge} | e{st.epoch_id} | {counter}{uia_tag}{backoff}")

    @Slot(float)
    def _apply_audio_level(self, level: float) -> None:
        self._set_orb_prop("audioLevel", float(level))

    @Slot(str, dict)
    def _on_stt_completed(self, text: str, meta: dict[str, Any]) -> None:
        clean = (text or "").strip()
        if not clean:
            self._set_orb_prop("orbState", "idle")
            self.status_pill.setText("STT: No speech detected")
            return
        self.cmd_edit.setText(clean)
        self._run_command()

    @Slot(str)
    def _on_stt_failed(self, err: str) -> None:
        self._set_orb_prop("orbState", "idle")
        self.status_pill.setText("STT Error")
        if "Emergency Stop" not in err and "Epoch bump" not in err:
            QMessageBox.warning(self, "STT Error", err)

    def _run_command(self) -> None:
        text = self.cmd_edit.text().strip()
        if not text:
            return
        enabled_vl = [
            p for p in self.config_store.list_providers("vl")
            if p.get("enabled", False) and p.get("status") != "invalid_key"
        ]
        if not enabled_vl:
            reply = QMessageBox.question(
                self,
                "No Provider Configured",
                "No enabled valid VL API provider found yet.\n"
                "Would you like to open Add Provider (/v1/models & /chat/completions) now?",
            )
            if reply == QMessageBox.Yes:
                dlg = CustomProviderModal(
                    self,
                    pool="vl",
                    config_store=self.config_store,
                    orchestrator=self.orchestrator,
                    voice_engine=self.voice_engine,
                )
                if dlg.exec() != QDialog.Accepted:
                    return
                enabled_vl = [
                    p for p in self.config_store.list_providers("vl")
                    if p.get("enabled", False) and p.get("status") != "invalid_key"
                ]
                if not enabled_vl:
                    return
            else:
                return
        self.cmd_edit.clear()
        self.orchestrator.start_task_async(text)

    def toggle_mic(self) -> None:
        if not self._mic_active:
            if not self.voice_engine.has_enabled_provider():
                reply = QMessageBox.question(
                    self,
                    "No Voice (STT) Provider",
                    "No enabled valid STT provider found yet (e.g. Groq Whisper or Localhost Whisper).\n"
                    "Would you like to open Add STT Provider now?",
                )
                if reply == QMessageBox.Yes:
                    dlg = CustomProviderModal(
                        self,
                        pool="stt",
                        config_store=self.config_store,
                        orchestrator=self.orchestrator,
                        voice_engine=self.voice_engine,
                    )
                    if dlg.exec() != QDialog.Accepted or not self.voice_engine.has_enabled_provider():
                        return
                else:
                    return
            try:
                self.voice_engine.level_callback = lambda lv: self.bridge.audio_level_updated.emit(lv)
                self.voice_engine.start_recording()
                self._mic_active = True
                self.mic_btn.setText("Stop Mic")
                self._set_orb_prop("orbState", "listening")
                self.status_pill.setText("Listening... (press Mic / Ctrl+Space to send)")
            except Exception as exc:
                self._set_orb_prop("orbState", "idle")
                QMessageBox.warning(self, "Microphone Error", str(exc))
        else:
            import threading

            wav_bytes = self.voice_engine.stop_recording()
            self._mic_active = False
            self.mic_btn.setText("Mic")
            if not wav_bytes:
                self._set_orb_prop("orbState", "idle")
                self.status_pill.setText("No audio captured")
                return
            self._set_orb_prop("orbState", "thinking")
            self.status_pill.setText("Transcribing voice...")
            epoch_token = self.orchestrator.epoch_manager.capture()

            def _worker() -> None:
                try:
                    text, meta = self.voice_engine.transcribe(
                        wav_bytes,
                        self.orchestrator.stop_event,
                        epoch_manager=self.orchestrator.epoch_manager,
                        epoch_token=epoch_token,
                    )
                    self.bridge.stt_completed.emit(text, meta)
                except Exception as exc:
                    self.bridge.stt_failed.emit(str(exc))

            threading.Thread(target=_worker, daemon=True, name="voidx-stt-worker").start()

    def trigger_emergency_stop(self) -> None:
        if self._mic_active:
            try:
                self.voice_engine.stop_recording()
            except Exception:
                pass
            self._mic_active = False
            self.mic_btn.setText("Mic")
        self.overlay.clear()
        self.orchestrator.emergency_stop("emergency_stop")
        self._set_orb_prop("orbState", "error")
        self.status_pill.setText(f"STOPPED | epoch #{self.orchestrator.epoch_manager.current_id}")

    def _show_browser_status(self) -> None:
        b = self.orchestrator.browser.get_status()
        QMessageBox.information(
            self,
            "Isolated Playwright Chromium",
            f"Running: {b.is_running}\n"
            f"URL: {b.current_url or '(none)'}\n"
            f"Built-In 5-Tab Relaunch Counter: {b.tasks_since_relaunch}/{b.relaunch_limit}\n"
            f"Total Full Relaunches: {b.total_relaunches}\n"
            f"Personal browser profile is NEVER accessed.",
        )

    def _open_settings(self) -> None:
        dlg = SettingsDialog(
            self,
            config_store=self.config_store,
            orchestrator=self.orchestrator,
            voice_engine=self.voice_engine,
            imp_vault=self.imp_vault,
        )
        dlg.exec()

    def prompt_crash_resume(self) -> None:
        """User-triggered crash recovery picker (never auto-resumes)."""
        path, _ = QFileDialog.getOpenFileName(
            self, "Select voidx-temp File to Resume", str(Path.home() / "Desktop" / "voidx-temp"), "Markdown (*.md)"
        )
        if path:
            try:
                rec = self.orchestrator.resume_from_temp_file(path)
                QMessageBox.information(
                    self,
                    "Recovery Loaded",
                    f"Project: {rec['slug']}\nDoing: {rec['doing']}\nNext: {rec['next']}\n\n"
                    "Press Run when you are ready to continue.",
                )
            except Exception as exc:
                QMessageBox.warning(self, "Recovery Error", str(exc))
