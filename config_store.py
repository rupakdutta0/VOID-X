"""Thread-safe configuration store and OS keyring vault for VOID-X.

- Stores ONLY non-secret metadata in config.json (rejects raw API keys/secrets).
- Stores API keys, passwords, and tokens securely via keyring under service
  namespace 'voidx' (Windows Credential Manager on Windows).
- Provides permanent Reset to Default Master Prompt restoration from
  prompts_defaults.py.
"""

from __future__ import annotations

import copy
import json
import os
import re
import tempfile
import threading
from pathlib import Path
from typing import Any, Protocol

from prompts_defaults import get_default_stt_hint, get_default_vl_prompt

KEYRING_SERVICE = "voidx"
KEYRING_REF_PREFIX = "keyring://voidx/"

# Keys forbidden inside config.json (must live in keyring instead).
FORBIDDEN_CONFIG_SECRET_KEYS = frozenset(
    {
        "api_key",
        "apikey",
        "password",
        "passwd",
        "secret",
        "client_secret",
        "access_token",
        "refresh_token",
        "auth_token",
        "private_key",
    }
)

# Value patterns that look like raw API secrets (defensive check).
RAW_SECRET_VALUE_RE = re.compile(
    r"^(sk-[A-Za-z0-9_\-]{12,}|gsk_[A-Za-z0-9_\-]{12,}|nvapi-[A-Za-z0-9_\-]{12,}|"
    r"AIza[A-Za-z0-9_\-]{20,}|xox[baprs]-[A-Za-z0-9_\-]{10,})$"
)


class KeyringBackend(Protocol):
    """Minimal protocol compatible with the keyring library."""

    def set_password(self, service_name: str, username: str, password: str) -> None: ...
    def get_password(self, service_name: str, username: str) -> str | None: ...
    def delete_password(self, service_name: str, username: str) -> None: ...


class InMemoryKeyringBackend:
    """Thread-safe in-memory keyring backend for automated tests and CI."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._store: dict[tuple[str, str], str] = {}

    def set_password(self, service_name: str, username: str, password: str) -> None:
        with self._lock:
            self._store[(service_name, username)] = password

    def get_password(self, service_name: str, username: str) -> str | None:
        with self._lock:
            return self._store.get((service_name, username))

    def delete_password(self, service_name: str, username: str) -> None:
        with self._lock:
            self._store.pop((service_name, username), None)


def make_secret_ref(ref_name: str) -> str:
    """Format a safe keyring reference URI for config.json and Imp Vault notes."""
    clean = re.sub(r"[^A-Za-z0-9_.\-]", "_", ref_name.strip())
    if not clean:
        raise ValueError("Secret reference name cannot be empty.")
    return f"{KEYRING_REF_PREFIX}{clean}"


def parse_secret_ref(ref: str) -> str:
    """Extract keyring account/key name from a reference URI or bare name."""
    raw = ref.strip()
    if raw.startswith(KEYRING_REF_PREFIX):
        return raw[len(KEYRING_REF_PREFIX) :]
    return raw


class SecretVault:
    """Wrapper around Windows Credential Manager (via keyring) under 'voidx'."""

    def __init__(self, backend: KeyringBackend | None = None, service: str = KEYRING_SERVICE) -> None:
        self.service = service
        self._backend = backend
        self._known_secrets_lock = threading.Lock()
        self._known_secrets: set[str] = set()

    def _get_backend(self) -> KeyringBackend:
        if self._backend is not None:
            return self._backend
        import keyring  # Local import keeps startup fast and testable

        return keyring

    def set_secret(self, ref_name: str, secret_value: str) -> str:
        """Store secret in keyring and return its non-secret reference URI."""
        key = parse_secret_ref(ref_name)
        if not key:
            raise ValueError("Secret reference name cannot be empty.")
        if not secret_value:
            raise ValueError("Secret value cannot be empty.")
        self._get_backend().set_password(self.service, key, secret_value)
        with self._known_secrets_lock:
            self._known_secrets.add(secret_value)
        return make_secret_ref(key)

    def get_secret(self, ref_or_name: str) -> str | None:
        """Retrieve a secret from keyring using its reference URI or name."""
        key = parse_secret_ref(ref_or_name)
        if not key:
            return None
        val = self._get_backend().get_password(self.service, key)
        if val:
            with self._known_secrets_lock:
                self._known_secrets.add(val)
        return val

    def delete_secret(self, ref_or_name: str) -> None:
        """Remove a stored secret from keyring (no-op if missing)."""
        key = parse_secret_ref(ref_or_name)
        if not key:
            return
        backend = self._get_backend()
        try:
            old = backend.get_password(self.service, key)
            backend.delete_password(self.service, key)
            if old:
                with self._known_secrets_lock:
                    self._known_secrets.discard(old)
        except Exception:
            # Missing entry on platform backends raises PasswordDeleteError.
            pass

    def has_secret(self, ref_or_name: str) -> bool:
        """Return True if a non-empty secret exists for this reference."""
        return bool(self.get_secret(ref_or_name))

    def get_known_secret_values(self) -> tuple[str, ...]:
        """Return cached secret values strictly for log redaction."""
        with self._known_secrets_lock:
            return tuple(self._known_secrets)


def assert_no_plain_secrets(obj: Any, path: str = "root") -> None:
    """Recursively reject any plain secret keys or raw API key strings."""
    if isinstance(obj, dict):
        for k, v in obj.items():
            kl = str(k).lower()
            if kl in FORBIDDEN_CONFIG_SECRET_KEYS and v not in ("", None):
                raise ValueError(
                    f"Refusing to store plain secret key '{path}.{k}' in config.json. "
                    "Use SecretVault (keyring under 'voidx') and store only api_key_ref."
                )
            assert_no_plain_secrets(v, f"{path}.{k}")
    elif isinstance(obj, list):
        for idx, item in enumerate(obj):
            assert_no_plain_secrets(item, f"{path}[{idx}]")
    elif isinstance(obj, str):
        if RAW_SECRET_VALUE_RE.match(obj.strip()):
            raise ValueError(
                f"Refusing to store what appears to be a raw API key at '{path}' in config.json."
            )


def default_config() -> dict[str, Any]:
    """Return a clean default configuration dictionary (no secrets)."""
    return {
        "app_version": "4.0.1",
        "language": "en",
        "active_tier": "Auto",
        "vl_providers": [],
        "stt_providers": [],
        "saved_workflows": {},
        "prompts": {
            "vl_master_prompt": get_default_vl_prompt(),
            "stt_hint": get_default_stt_hint(),
        },
        "capture": {
            "max_width_px": 1280,
            "image_format": "JPEG",
            "jpeg_quality": 82,
            "dpi_scaling_enabled": True,
            "uia_fast_path": True,
        },
        "hotkeys": {
            "wake_ptt": "Ctrl+Space",
            "emergency_stop": "Ctrl+Alt+X",
            "cancel_esc": "Esc",
        },
        "ui": {
            "always_on_top": True,
            "opacity": 0.96,
            "show_browser_panel": False,
            "overlay_enabled": True,
        },
    }


def _ensure_prompt_defaults(cfg: dict[str, Any]) -> dict[str, Any]:
    prompts = cfg.setdefault("prompts", {})
    if not str(prompts.get("vl_master_prompt", "")).strip():
        prompts["vl_master_prompt"] = get_default_vl_prompt()
    if not str(prompts.get("stt_hint", "")).strip():
        prompts["stt_hint"] = get_default_stt_hint()
    return cfg


class ConfigStore:
    """Thread-safe atomic JSON config manager paired with SecretVault."""

    def __init__(
        self,
        config_path: str | Path | None = None,
        example_path: str | Path | None = None,
        vault: SecretVault | None = None,
    ) -> None:
        import sys

        if getattr(sys, "frozen", False):
            base_dir = Path(sys.executable).resolve().parent
        else:
            base_dir = Path(__file__).resolve().parent
        self.config_path = Path(config_path) if config_path else base_dir / "config.json"
        self.example_path = Path(example_path) if example_path else base_dir / "config.example.json"
        self.vault = vault if vault is not None else SecretVault()
        self._lock = threading.RLock()
        self._data: dict[str, Any] = default_config()
        self.load()

    def load(self) -> dict[str, Any]:
        """Load config.json from disk, bootstrapping from example/defaults if missing."""
        with self._lock:
            source = self.config_path if self.config_path.exists() else (
                self.example_path if self.example_path.exists() else None
            )
            if source is not None:
                raw = json.loads(source.read_text(encoding="utf-8"))
                assert_no_plain_secrets(raw)
                merged = default_config()
                merged.update(raw)
                # Ensure nested dict sections retain defaults
                for section in ("prompts", "capture", "hotkeys", "ui"):
                    base_sec = default_config()[section]
                    if isinstance(raw.get(section), dict):
                        base_sec.update(raw[section])
                    merged[section] = base_sec
                self._data = _ensure_prompt_defaults(merged)
            else:
                self._data = default_config()
            return copy.deepcopy(self._data)

    def save(self) -> None:
        """Atomically persist non-secret config.json after strict secret check."""
        with self._lock:
            assert_no_plain_secrets(self._data)
            self.config_path.parent.mkdir(parents=True, exist_ok=True)
            payload = json.dumps(self._data, indent=2, ensure_ascii=False)
            fd, tmp_name = tempfile.mkstemp(
                prefix=".voidx_cfg_", suffix=".tmp", dir=str(self.config_path.parent)
            )
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as fh:
                    fh.write(payload)
                    fh.flush()
                    os.fsync(fh.fileno())
                os.replace(tmp_name, self.config_path)
            except Exception:
                if os.path.exists(tmp_name):
                    os.unlink(tmp_name)
                raise

    def get_all(self) -> dict[str, Any]:
        with self._lock:
            return copy.deepcopy(self._data)

    def get(self, key: str, default: Any = None) -> Any:
        with self._lock:
            return copy.deepcopy(self._data.get(key, default))

    def set(self, key: str, value: Any, autosave: bool = True) -> None:
        with self._lock:
            assert_no_plain_secrets({key: value})
            self._data[key] = copy.deepcopy(value)
            if autosave:
                self.save()

    # ------------------------------------------------------------------
    # Prompts + Permanent Reset to Factory Default
    # ------------------------------------------------------------------
    def get_vl_prompt(self) -> str:
        with self._lock:
            val = str(self._data.get("prompts", {}).get("vl_master_prompt", "")).strip()
            return val or get_default_vl_prompt()

    def set_vl_prompt(self, text: str) -> None:
        with self._lock:
            self._data.setdefault("prompts", {})["vl_master_prompt"] = text.strip() or get_default_vl_prompt()
            self.save()

    def reset_vl_prompt_to_default(self) -> str:
        """Permanent reset restoring the developer-defined factory prompt."""
        default_text = get_default_vl_prompt()
        with self._lock:
            self._data.setdefault("prompts", {})["vl_master_prompt"] = default_text
            self.save()
        return default_text

    def get_stt_hint(self) -> str:
        with self._lock:
            val = str(self._data.get("prompts", {}).get("stt_hint", "")).strip()
            return val or get_default_stt_hint()

    def set_stt_hint(self, text: str) -> None:
        with self._lock:
            self._data.setdefault("prompts", {})["stt_hint"] = text.strip() or get_default_stt_hint()
            self.save()

    def reset_stt_hint_to_default(self) -> str:
        """Permanent reset restoring the factory default STT hint."""
        default_text = get_default_stt_hint()
        with self._lock:
            self._data.setdefault("prompts", {})["stt_hint"] = default_text
            self.save()
        return default_text

    # ------------------------------------------------------------------
    # Provider CRUD (API keys stored strictly in keyring)
    # ------------------------------------------------------------------
    def _pool_key(self, pool: str) -> str:
        if pool not in ("vl", "stt"):
            raise ValueError(f"Unknown provider pool: {pool!r}")
        return f"{pool}_providers"

    def list_providers(self, pool: str = "vl") -> list[dict[str, Any]]:
        with self._lock:
            return copy.deepcopy(self._data.get(self._pool_key(pool), []))

    def upsert_provider(
        self,
        pool: str,
        provider: dict[str, Any],
        plain_api_key: str | None = None,
    ) -> dict[str, Any]:
        """Insert or update a VL/STT provider; store plain_api_key ONLY in keyring."""
        clean = copy.deepcopy(provider)
        if "api_key" in clean:
            extracted = clean.pop("api_key")
            if extracted and not plain_api_key:
                plain_api_key = str(extracted)
        provider_id = str(clean.get("id") or re.sub(r"[^a-z0-9]+", "-", clean.get("provider_name", "provider").lower()).strip("-"))
        clean["id"] = provider_id

        if plain_api_key:
            ref_name = f"{pool}_{provider_id}_api_key"
            clean["api_key_ref"] = self.vault.set_secret(ref_name, plain_api_key)
        else:
            clean.setdefault("api_key_ref", "")

        assert_no_plain_secrets(clean)

        with self._lock:
            key = self._pool_key(pool)
            items = self._data.setdefault(key, [])
            for idx, existing in enumerate(items):
                if existing.get("id") == provider_id:
                    items[idx] = clean
                    break
            else:
                items.append(clean)
            self.save()
        return copy.deepcopy(clean)

    def remove_provider(self, pool: str, provider_id: str, delete_secret: bool = True) -> bool:
        with self._lock:
            key = self._pool_key(pool)
            items = self._data.get(key, [])
            for idx, existing in enumerate(items):
                if existing.get("id") == provider_id:
                    ref = existing.get("api_key_ref", "")
                    items.pop(idx)
                    self.save()
                    if delete_secret and ref:
                        self.vault.delete_secret(ref)
                    return True
            return False

    def set_provider_status(self, pool: str, provider_id: str, status: str) -> None:
        with self._lock:
            for item in self._data.get(self._pool_key(pool), []):
                if item.get("id") == provider_id:
                    item["status"] = status
                    self.save()
                    return

    # ------------------------------------------------------------------
    # Saved Local Workflows (OpenSky-inspired multi-step macro storage)
    # ------------------------------------------------------------------
    def list_workflows(self) -> dict[str, list[dict[str, Any]]]:
        """Return a deep copy of all saved local workflows."""
        with self._lock:
            raw = self._data.get("saved_workflows")
            if not isinstance(raw, dict):
                return {}
            return copy.deepcopy(raw)

    def get_workflow(self, name: str) -> list[dict[str, Any]] | None:
        key = re.sub(r"[^a-z0-9\-]+", "-", (name or "").strip().lower()).strip("-")
        with self._lock:
            raw = self._data.get("saved_workflows")
            if not isinstance(raw, dict) or key not in raw:
                return None
            return copy.deepcopy(raw[key])

    def save_workflow(self, name: str, steps: list[dict[str, Any]]) -> str:
        """Persist a validated local workflow inside config.json (no secrets allowed)."""
        key = re.sub(r"[^a-z0-9\-]+", "-", (name or "").strip().lower()).strip("-")
        if not key or len(key) > 48:
            raise ValueError("Workflow name must be 1-48 lowercase letters, numbers, or hyphens.")
        if not isinstance(steps, list) or not steps:
            raise ValueError("Workflow must contain at least one step.")
        assert_no_plain_secrets({"saved_workflows": {key: steps}})
        with self._lock:
            wf = self._data.setdefault("saved_workflows", {})
            if not isinstance(wf, dict):
                wf = {}
                self._data["saved_workflows"] = wf
            wf[key] = copy.deepcopy(steps)
            self.save()
        return key

    def delete_workflow(self, name: str) -> bool:
        key = re.sub(r"[^a-z0-9\-]+", "-", (name or "").strip().lower()).strip("-")
        with self._lock:
            wf = self._data.get("saved_workflows")
            if isinstance(wf, dict) and key in wf:
                del wf[key]
                self.save()
                return True
            return False
