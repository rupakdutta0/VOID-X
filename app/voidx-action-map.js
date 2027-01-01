// VOID-X v6.0.1 — Safe Action Mapper from VOID-X 18-action schema to OpenSky validate(steps)
// Fixes v6.0.0 bug where `{ action: ..., ...action }` overwrote `uia_click` back and
// rejected `hotkey`, `scroll` (direction/amount), `drag`, and local fast-path commands.

const { normalizeShortcut } = require("./commands");

const LOCAL_OPEN_MAP = {
  notepad: "Notepad",
  calculator: "Calculator",
  desktop: "File Explorer",
  downloads: "File Explorer",
  documents: "File Explorer",
  pictures: "File Explorer",
  videos: "File Explorer",
};

const NETWORK_OR_DEVICE_PATH_RE = /^[\\/]{2}/;
const UNSAFE_OPEN_EXT_RE =
  /\.(?:exe|bat|cmd|ps1|lnk|msi|msp|com|scr|pif|vbs|vbe|js|jse|wsf|wsh|hta|cpl|msc|reg|url|appref-ms)[. ]*$/i;

// Blocks UNC/device paths (prevents Windows NTLM credential leaks) and executable/script files
// (inspired by walidboulanouar/freefall open_links.py).
function isUnsafeOpenTarget(rawTarget) {
  const target = String(rawTarget || "").trim();
  if (!target) return false;
  if (NETWORK_OR_DEVICE_PATH_RE.test(target)) return true;
  if (UNSAFE_OPEN_EXT_RE.test(target)) return true;
  return false;
}

function clampCoord(val, fallback = 500) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1000, Math.round(n)));
}

function mapScrollDy(action) {
  if (Number.isFinite(Number(action.dy))) {
    return Math.max(-3000, Math.min(3000, Math.round(Number(action.dy))));
  }
  const amount = Math.abs(Number(action.amount ?? action.pixels ?? 400)) || 400;
  const dir = String(action.direction || "down").toLowerCase();
  const signed = dir === "up" ? -amount : amount;
  return Math.max(-3000, Math.min(3000, Math.round(signed)));
}

const LOCAL_SHORTCUT_MAP = {
  "scroll up": { action: "scroll", dy: -450 },
  "scroll down": { action: "scroll", dy: 450 },
  "next tab": { action: "press", text: "Ctrl+Tab" },
  "previous tab": { action: "press", text: "Ctrl+Shift+Tab" },
  "prev tab": { action: "press", text: "Ctrl+Shift+Tab" },
  "new tab": { action: "press", text: "Ctrl+T" },
  "close tab": { action: "press", text: "Ctrl+W" },
  "zoom in": { action: "press", text: "Ctrl+=" },
  "zoom out": { action: "press", text: "Ctrl+-" },
  "go back": { action: "press", text: "Alt+Left" },
  "go forward": { action: "press", text: "Alt+Right" },
  reload: { action: "press", text: "Ctrl+R" },
  refresh: { action: "press", text: "Ctrl+R" },
  undo: { action: "press", text: "Ctrl+Z" },
  find: { action: "press", text: "Ctrl+F" },
};

function stripPolitePrefix(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^(?:(?:please|plz|kindly|could you|can you|would you)\s+)+/i, "")
    .replace(/[.!?]+$/, "")
    .trim();
}

function mapVoidXActionToOpenSky(action) {
  if (!action || typeof action !== "object") {
    throw Error("Invalid action object.");
  }
  const raw = String(action.action || "").trim();

  // Fast local UI command phrases ("open notepad", "please next tab", "scroll down", etc.)
  if (action.localFastPath && typeof action.target === "string") {
    const low = stripPolitePrefix(action.target);
    for (const [key, appName] of Object.entries(LOCAL_OPEN_MAP)) {
      if (low === `open ${key}`) {
        return { action: "open", text: appName };
      }
    }
    if (Object.hasOwn(LOCAL_SHORTCUT_MAP, low)) {
      return { ...LOCAL_SHORTCUT_MAP[low] };
    }
  }

  switch (raw) {
    case "uia_click":
    case "click": {
      const step = { action: "click" };
      if (action.x != null && action.y != null) {
        step.x = clampCoord(action.x);
        step.y = clampCoord(action.y);
      }
      if (typeof action.text === "string" && action.text.trim()) {
        step.text = action.text.trim().slice(0, 5000);
      }
      return step;
    }

    case "double_click":
    case "right_click": {
      const step = { action: raw };
      if (action.x != null && action.y != null) {
        step.x = clampCoord(action.x);
        step.y = clampCoord(action.y);
      }
      return step;
    }

    case "scroll": {
      const step = { action: "scroll", dy: mapScrollDy(action) };
      if (action.x != null && action.y != null) {
        step.x = clampCoord(action.x);
        step.y = clampCoord(action.y);
      }
      return step;
    }

    case "type": {
      const text = String(action.text ?? "");
      if (!text) throw Error("type action requires non-empty text.");
      return { action: "type", text: text.slice(0, 5000) };
    }

    case "hotkey":
    case "press": {
      const rawKey = String(action.keys ?? action.hotkey ?? action.key ?? action.text ?? "").trim();
      if (!rawKey) throw Error("hotkey action requires key combination.");
      const normalized = normalizeShortcut(rawKey);
      return { action: "press", text: normalized };
    }

    case "overlay_label":
    case "label": {
      const text = String(action.text ?? action.label ?? "").trim();
      if (!text) throw Error("overlay_label requires text.");
      return {
        action: "label",
        x: clampCoord(action.x),
        y: clampCoord(action.y),
        text: text.slice(0, 5000),
      };
    }

    case "drag": {
      // OpenSky's native validator has no raw drag verb; return an explicit unsupported error
      // rather than crashing validate() silently. Callers may execute drag via PowerShell/UI fallback.
      return {
        unsupported: true,
        reason: "Native drag gesture is not supported by OpenSky validate(); use PowerShell/coordinates.",
        from: { x: clampCoord(action.from_x ?? action.x), y: clampCoord(action.from_y ?? action.y) },
        to: { x: clampCoord(action.to_x ?? action.x), y: clampCoord(action.to_y ?? action.y) },
      };
    }

    case "open": {
      const text = String(action.text ?? action.app ?? "").trim();
      if (!text) throw Error("open action requires app name.");
      if (isUnsafeOpenTarget(text)) {
        throw Error(
          `Unsafe open target refused: '${text}' (network shares, device paths, and executable files are blocked).`,
        );
      }
      return { action: "open", text };
    }

    case "wait": {
      const seconds = Math.max(1, Math.min(30, Math.round(Number(action.seconds ?? 1))));
      return { action: "wait", seconds };
    }

    default:
      throw Error(`Cannot map VOID-X action '${raw}' to OpenSky desktop action.`);
  }
}

module.exports = {
  mapVoidXActionToOpenSky,
  isUnsafeOpenTarget,
  stripPolitePrefix,
  LOCAL_SHORTCUT_MAP,
  clampCoord,
  mapScrollDy,
};
