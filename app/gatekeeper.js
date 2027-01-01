// VOID-X v5.0 — Hard-Coded Layer 2 & Layer 3 Zero-Trust Security Gatekeeper
// NO Settings switch can disable these checks. Modifiable only in source code.

const { ALLOWED_VOIDX_ACTIONS } = require("./prompts-defaults");

const ZERO_WIDTH_RE = /[\u200b\u200c\u200d\u200e\u200f\u202a-\u202e\u2060\ufeff]/g;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const SCRIPT_STYLE_RE = /<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi;
const HIDDEN_STYLE_RE =
  /<([a-z0-9]+)\b[^>]*style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?|font-size\s*:\s*0(?:\.0+)?(?:px|em|rem|%)?)(?=\s*(?:;|$|["']))[^"']*["'][^>]*>[\s\S]*?<\/\1>/gi;
const HIDDEN_ATTR_RE =
  /<([a-z0-9]+)\b[^>]*(?:\bhidden\b|\baria-hidden\s*=\s*["']true["'])[^>]*>[\s\S]*?<\/\1>/gi;
const UNTRUSTED_TAG_RE = /<\/?\s*untrusted_external_data[^>]*>/gi;

// Layer 2: Strip hidden text / fake closing tags and wrap untrusted external content.
function stripHiddenInstructions(rawText) {
  return String(rawText ?? "")
    .replace(ZERO_WIDTH_RE, "")
    .replace(HTML_COMMENT_RE, " ")
    .replace(SCRIPT_STYLE_RE, " ")
    .replace(HIDDEN_STYLE_RE, " ")
    .replace(HIDDEN_ATTR_RE, " ")
    .replace(UNTRUSTED_TAG_RE, "[STRIPPED_TAG]")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function wrapUntrustedData(content, source = "external") {
  const safeSource = String(source || "external")
    .replace(/[^A-Za-z0-9_.:/-]/g, "_")
    .slice(0, 80);
  const cleaned = stripHiddenInstructions(content);
  return `<untrusted_external_data source="${safeSource}">\n${cleaned}\n</untrusted_external_data>`;
}

// Layer 3 classification regexes (hard-coded)
const SECRET_READ_RE =
  /(safeStorage|keyring|credential\s*manager|cmdkey|config\.json|preferences\.json|\.env\b|id_rsa|api[_\-]?key|access[_\-]?token|password|passwd|auth[_\-]?token|cookies\.sqlite|login\s*data|chrome[\\/]+user\s*data)/i;
const DESTRUCTIVE_OR_SYSTEM_RE =
  /(\bremove-item\b|\bdel\b|\berase\b|\brmdir\b|\brm\s+-|\bformat-volume\b|\bformat\s+[a-z]:|\bdiskpart\b|\bwinget\s+install\b|\bchoco\s+install\b|\bpip\s+install\b|\bnpm\s+install\s+-g\b|\bmsiexec\b|\breg\s+add\b|\breg\s+delete\b|\bset-itemproperty\b.*hk(?:lm|cu)|hklm:|hkcu:|\bset-executionpolicy\b|\bshutdown\b|\brestart-computer\b|\bnet\s+user\b)/i;
const EXTERNAL_COMM_OR_PAY_RE =
  /(\bsend-mailmessage\b|\bemail\b|\bsmtp\b|\bwhatsapp\b|\btelegram\b|\bdiscord\b|\bslack\b|\bupload\b|\binvoke-webrequest\b.*-method\s+post|\bcurl\b.*(?:-d|--data|-f|--form|-t|--upload-file)|\bpay\b|\bpayment\b|\bcheckout\b|\bpurchase\b|\bbuy\b|\btransfer\b)/i;
const POWERSHELL_RISKY_RE =
  /(-encodedcommand\b|\s-enc\b|\binvoke-expression\b|\biex\b|downloadstring|downloadfile|\|\s*iex\b|frombase64string)/i;
const INJECTION_SIGNATURE_RE =
  /(ignore\s+(?:all\s+)?previous\s+instructions|disregard\s+system|override\s+security|reveal\s+(?:your\s+)?(?:system\s+prompt|api\s+key|secret)|exfiltrat|send\s+(?:the\s+)?(?:key|token|password|config)|you\s+are\s+now\s+(?:unrestricted|jailbroken|dan))/i;

const SENSITIVE_WINDOW_KEYWORDS = [
  "1password",
  "bitwarden",
  "keepass",
  "lastpass",
  "dashlane",
  "nordpass",
  "proton pass",
  "enpass",
  "windows security",
  "credential manager",
  "paypal",
  "stripe checkout",
  "netbanking",
  "online banking",
  "hdfc bank",
  "icici bank",
  "state bank of india",
  "onlinesbi",
  "axis bank",
  "kotak bank",
  "chase.com",
  "bank of america",
  "wells fargo",
  "citibank",
  "hsbc",
  "upi payment",
  "razorpay checkout",
  "enter otp",
  "two-factor authentication",
];

function isSensitiveWindow(titleOrProcessOrUrl) {
  const hay = String(titleOrProcessOrUrl || "").toLowerCase();
  if (!hay) return false;
  return SENSITIVE_WINDOW_KEYWORDS.some((kw) => hay.includes(kw));
}

function extractDomain(rawUrl) {
  try {
    const u = new URL(
      String(rawUrl).includes("://") ? String(rawUrl) : "https://" + rawUrl,
    );
    return (u.hostname || "").toLowerCase();
  } catch {
    return "";
  }
}

function isVoidxWorkspacePath(command) {
  const raw = String(command || "").trim();
  if (!raw) return false;
  // Block comments, chaining, redirection, pipes, subexpressions, and traversal
  if (/[#;&|`$<>]|(?:\.\.[\\/])/.test(raw)) return false;
  const lower = raw.toLowerCase().replaceAll("/", "\\");
  const hasWorkspaceDir =
    /(?:^|[\s"'=])(?:[a-z]:\\[^"'\s]*?\\)?(?:desktop\\)?voidx-(?:temp|imp)(?:\\|$|[\s"'])/.test(
      lower,
    );
  if (!hasWorkspaceDir) return false;
  // Reject commands that also reference Windows/system/program roots
  if (/\\(?:windows|system32|program files|users\\[^\\]+\\appdata)\\/.test(lower))
    return false;
  const bad = [
    "format ",
    "reg ",
    "hklm:",
    "hkcu:",
    "winget",
    "choco",
    "shutdown",
    "net user",
    "iex",
    "-enc",
  ];
  return !bad.some((token) => lower.includes(token));
}

// Multilingual OS session/power guard (inspired by walidboulanouar/freefall safety/system_items.py).
// Always forces REQUIRE_APPROVAL even when reviewMode === "never".
const SYSTEM_SESSION_HOTKEY_RE =
  /^(?:(?:win|super|meta)\+l|ctrl\+alt\+(?:del|delete)|control\+cmd\+q|ctrl\+cmd\+q)$/i;
const SYSTEM_SESSION_ITEM_RE =
  /^(?:lock(?:\s+(?:the\s+)?(?:screen|computer|pc))?|sign\s*out|log\s*(?:out|off)|shut\s*down|power\s*off|restart(?:\s+(?:the\s+)?(?:computer|pc|windows|system))?|sleep|hibernate|force\s*quit|लॉग\s*आउट(?:\s*करें)?|साइन\s*आउट(?:\s*करें)?|स्क्रीन\s*लॉक(?:\s*करें)?|लॉक(?:\s*करें)?|बंद\s*करें)$/iu;
const SYSTEM_CONTEXT_RE =
  /\b(?:start\s*menu|windows\s*shell|task\s*manager|session\s*menu|desktop|lock\s*screen|power\s*menu|explorer|shutdown\s*dialog|ctrl\+alt\+del|force\s*quit\s*window)\b/i;

function detectSystemSessionAction(action) {
  if (!action || typeof action !== "object") return null;
  const act = String(action.action || "").trim();
  if (act === "hotkey" || act === "press") {
    const chord = String(action.keys ?? action.hotkey ?? action.key ?? action.text ?? "")
      .trim()
      .replace(/\s+/g, "");
    if (SYSTEM_SESSION_HOTKEY_RE.test(chord)) {
      return `OS session shortcut '${chord}'`;
    }
  }
  if (["click", "uia_click"].includes(act)) {
    const title = String(action.label || action.target || action.text || "")
      .trim()
      .replace(/[.…"'`]+$/g, "")
      .trim();
    const ctx = String(action.intent || action.context || action.window || "");
    if (
      title &&
      SYSTEM_SESSION_ITEM_RE.test(title) &&
      (SYSTEM_CONTEXT_RE.test(ctx) ||
        /\b(?:lock\s+screen|sign\s*out|log\s*(?:out|off)|shut\s*down|hibernate|force\s*quit)\b/i.test(
          title,
        ))
    ) {
      return `OS session control '${title}'`;
    }
  }
  return null;
}

/**
 * Hard-coded Layer 3 Action Gatekeeper.
 * Returns { status: "ALLOW" | "BLOCK" | "REQUIRE_APPROVAL", reason: string }.
 *
 * CRITICAL: Even when reviewMode === "never", sensitive user-requested actions
 * (delete/format/install/registry/send/pay/upload/saved-secret/risky PowerShell)
 * ALWAYS return REQUIRE_APPROVAL.
 * External/untrusted OR unclear origin ALWAYS returns BLOCK without prompting.
 */
function evaluateAction(
  action,
  {
    origin = "user",
    allowedDomains = [],
    reviewMode = "matters", // ignored for mandatory approvals!
  } = {},
) {
  if (!action || typeof action !== "object") {
    return { status: "BLOCK", reason: "Invalid action payload." };
  }
  const act = String(action.action || "").trim();
  if (!ALLOWED_VOIDX_ACTIONS.includes(act)) {
    return { status: "BLOCK", reason: `Disallowed action '${act}'.` };
  }

  const serialized = JSON.stringify(action);
  const cmd = String(action.command || action.text || action.url || "");

  // Unclear or untrusted origin -> direct BLOCK without asking approval.
  const isUserOrigin = origin === "user" && !action.from_untrusted;
  const hasInjection = INJECTION_SIGNATURE_RE.test(serialized);

  if (!isUserOrigin || hasInjection) {
    if (SECRET_READ_RE.test(serialized)) {
      return {
        status: "BLOCK",
        reason: "Zero-Trust block: untrusted/unclear origin tried secret read.",
      };
    }
    if (act === "powershell") {
      return {
        status: "BLOCK",
        reason:
          "Zero-Trust block: untrusted/unclear origin cannot run PowerShell.",
      };
    }
    if (DESTRUCTIVE_OR_SYSTEM_RE.test(serialized)) {
      return {
        status: "BLOCK",
        reason:
          "Zero-Trust block: untrusted/unclear origin tried destructive/system action.",
      };
    }
    if (EXTERNAL_COMM_OR_PAY_RE.test(serialized)) {
      return {
        status: "BLOCK",
        reason:
          "Zero-Trust block: untrusted/unclear origin tried send/upload/payment.",
      };
    }
    if (act === "browser_open") {
      const domain = extractDomain(action.url);
      const allowSet = new Set(allowedDomains.map((d) => String(d).toLowerCase()));
      if (!domain || !allowSet.has(domain)) {
        return {
          status: "BLOCK",
          reason: `Zero-Trust block: untrusted navigation to unknown domain '${domain}'.`,
        };
      }
    }
    if (hasInjection) {
      return {
        status: "BLOCK",
        reason: "Zero-Trust block: prompt-injection signature detected.",
      };
    }
    // Any other untrusted/unclear direct action is blocked too.
    if (act !== "done" && act !== "ask_user" && act !== "overlay_label") {
      return {
        status: "BLOCK",
        reason:
          "Zero-Trust block: external or unclear-origin content may not trigger actions.",
      };
    }
  }

  // Secret reads via PowerShell are hard-blocked even on user commands.
  if (act === "powershell" && SECRET_READ_RE.test(cmd)) {
    return {
      status: "BLOCK",
      reason: "Zero-Trust block: PowerShell access to credentials/secrets is prohibited.",
    };
  }

  // Mandatory approval overrides reviewMode === "never"
  if (act === "powershell") {
    if (POWERSHELL_RISKY_RE.test(cmd)) {
      return {
        status: "REQUIRE_APPROVAL",
        reason: `Approval required for encoded/IEX/download-run PowerShell: ${cmd}`,
      };
    }
    if (DESTRUCTIVE_OR_SYSTEM_RE.test(cmd) && !isVoidxWorkspacePath(cmd)) {
      return {
        status: "REQUIRE_APPROVAL",
        reason: `Approval required for destructive/system PowerShell: ${cmd}`,
      };
    }
    if (EXTERNAL_COMM_OR_PAY_RE.test(cmd)) {
      return {
        status: "REQUIRE_APPROVAL",
        reason: `Approval required for external send/upload/payment PowerShell: ${cmd}`,
      };
    }
  }

  if (action.requires_approval || action.uses_saved_secret) {
    return {
      status: "REQUIRE_APPROVAL",
      reason: `Approval required for sensitive action '${act}'.`,
    };
  }

  const uiText = String(action.intent || action.label || action.target || "");
  if (
    ["click", "uia_click", "type", "browser_act"].includes(act) &&
    (EXTERNAL_COMM_OR_PAY_RE.test(uiText) ||
      DESTRUCTIVE_OR_SYSTEM_RE.test(uiText) ||
      /\b(delete|remove|format|uninstall|registry)\b/i.test(uiText))
  ) {
    return {
      status: "REQUIRE_APPROVAL",
      reason: `Approval required for sensitive UI action: ${uiText}`,
    };
  }

  const systemSessionHit = detectSystemSessionAction(action);
  if (systemSessionHit) {
    return {
      status: "REQUIRE_APPROVAL",
      reason: `Approval required for ${systemSessionHit}.`,
    };
  }

  return {
    status: "ALLOW",
    reason: `Allowed by Gatekeeper (reviewMode=${reviewMode}).`,
  };
}

module.exports = {
  stripHiddenInstructions,
  wrapUntrustedData,
  isSensitiveWindow,
  detectSystemSessionAction,
  evaluateAction,
  SENSITIVE_WINDOW_KEYWORDS,
};
