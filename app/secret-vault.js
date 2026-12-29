// VOID-X v6.0.0 — Encrypted Secret Vault (Windows DPAPI via Electron safeStorage)
// Real API keys, passwords, and tokens are stored encrypted inside userData/voidx-secrets.json.
// Only reference names (safeStorage://voidx/<ref>) are ever stored in config JSON or .md notes.

const fs = require("node:fs");
const path = require("node:path");

function slugKey(name) {
  return (
    String(name || "secret")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "secret"
  );
}

class SecretVault {
  constructor({ filePath, safeStorage } = {}) {
    this.filePath =
      filePath || path.join(process.cwd(), "voidx-secrets.json");
    this.safeStorage = safeStorage || null;
  }

  isEncryptedStoreReady() {
    if (!this.safeStorage) return false;
    if (typeof this.safeStorage.isEncryptionAvailable !== "function") return false;
    if (!this.safeStorage.isEncryptionAvailable()) return false;
    if (
      typeof this.safeStorage.getSelectedStorageBackend === "function" &&
      this.safeStorage.getSelectedStorageBackend() === "basic_text"
    ) {
      return false;
    }
    return true;
  }

  _readMap() {
    try {
      if (!fs.existsSync(this.filePath)) return {};
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed
        : {};
    } catch {
      return {};
    }
  }

  _writeMap(map) {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = this.filePath + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2), "utf8");
    fs.renameSync(tmp, this.filePath);
  }

  // Stores secret encrypted via DPAPI/safeStorage and returns a non-secret reference string.
  put(name, plainValue) {
    const value = String(plainValue ?? "").trim();
    if (!value) throw Error("Secret value cannot be empty.");
    if (!this.isEncryptedStoreReady()) {
      throw Error(
        "Windows Credential Manager / DPAPI (safeStorage) encryption is unavailable. Refusing to store secrets in plain text.",
      );
    }
    const slug = slugKey(name);
    const ref = `safeStorage://voidx/${slug}`;
    const encrypted = this.safeStorage.encryptString(value).toString("base64");
    const map = this._readMap();
    map[ref] = {
      encrypted,
      updatedAt: new Date().toISOString(),
    };
    this._writeMap(map);
    return ref;
  }

  get(ref) {
    if (!ref || typeof ref !== "string") return null;
    const map = this._readMap();
    const entry = map[ref];
    if (!entry || !entry.encrypted) return null;
    if (!this.isEncryptedStoreReady()) return null;
    try {
      return this.safeStorage.decryptString(
        Buffer.from(entry.encrypted, "base64"),
      );
    } catch {
      return null;
    }
  }

  has(ref) {
    if (!ref || typeof ref !== "string") return false;
    const map = this._readMap();
    return Boolean(map[ref]?.encrypted);
  }

  delete(ref) {
    if (!ref || typeof ref !== "string") return false;
    const map = this._readMap();
    if (!Object.hasOwn(map, ref)) return false;
    delete map[ref];
    this._writeMap(map);
    return true;
  }

  listRefs() {
    const map = this._readMap();
    return Object.keys(map).sort();
  }

  // Used by AuditLogger to redact any stored secret value even if it lacks a known prefix.
  allValuesForMasking() {
    if (!this.isEncryptedStoreReady()) return [];
    const map = this._readMap();
    const values = [];
    for (const ref of Object.keys(map)) {
      const val = this.get(ref);
      if (val && val.length >= 4) values.push(val);
    }
    return values;
  }
}

module.exports = { SecretVault, slugKey };
