// VOID-X v6.0.5 — Per-App Context Notes (app/app-notes.js)
// Inspired by walidboulanouar/freefall AppNotes.swift (strictly additive, secret-free).
// Max 10 apps, 5 notes per app. OTP/banking rejected; secrets automatically redacted.

const fs = require("node:fs");
const path = require("node:path");
const { sanitizeSecrets } = require("./audit");
const { isOtpOrBankingInfo } = require("./memory");

const MAX_APPS = 10;
const MAX_NOTES_PER_APP = 5;
const MAX_APP_NAME_LEN = 64;
const MAX_NOTE_LEN = 240;

function normalizeAppName(name) {
  return String(name || "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, MAX_APP_NAME_LEN);
}

class AppNotesStore {
  constructor({ filePath } = {}) {
    this.filePath = filePath || path.join(process.cwd(), "voidx-app-notes.json");
    this.data = this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.filePath)) return {};
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      return parsed;
    } catch {
      return {};
    }
  }

  _save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = this.filePath + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), "utf8");
    fs.renameSync(tmp, this.filePath);
  }

  list() {
    const out = {};
    for (const [k, v] of Object.entries(this.data)) {
      if (Array.isArray(v) && v.length) out[k] = [...v];
    }
    return out;
  }

  save(appName, rawNote) {
    const app = normalizeAppName(appName);
    if (!app) throw Error("App name is required.");
    const text = String(rawNote || "").trim().slice(0, MAX_NOTE_LEN);
    if (!text) throw Error("Note text is required.");
    if (isOtpOrBankingInfo(app) || isOtpOrBankingInfo(text)) {
      throw Error("App Notes rejected: OTPs and banking/card details are forbidden.");
    }
    const clean = sanitizeSecrets(text);
    const existingKey = Object.keys(this.data).find(
      (k) => k.toLowerCase() === app.toLowerCase(),
    );
    const key = existingKey || app;

    if (!existingKey && Object.keys(this.data).length >= MAX_APPS) {
      throw Error(`Max ${MAX_APPS} apps allowed in Per-App Context Notes.`);
    }
    const notes = Array.isArray(this.data[key]) ? [...this.data[key]] : [];
    if (!notes.includes(clean)) {
      if (notes.length >= MAX_NOTES_PER_APP) {
        throw Error(`Max ${MAX_NOTES_PER_APP} notes per app allowed.`);
      }
      notes.push(clean);
    }
    this.data[key] = notes;
    this._save();
    return this.list();
  }

  remove(appName, index = null) {
    const app = normalizeAppName(appName);
    const key = Object.keys(this.data).find(
      (k) => k.toLowerCase() === app.toLowerCase(),
    );
    if (!key) return this.list();
    if (index == null) {
      delete this.data[key];
    } else {
      const idx = Number(index);
      const notes = Array.isArray(this.data[key]) ? [...this.data[key]] : [];
      if (Number.isInteger(idx) && idx >= 0 && idx < notes.length) {
        notes.splice(idx, 1);
      }
      if (notes.length) this.data[key] = notes;
      else delete this.data[key];
    }
    this._save();
    return this.list();
  }

  notesForWindow(windowTitle) {
    const hay = String(windowTitle || "").toLowerCase();
    if (!hay) return [];
    const hits = [];
    for (const [app, notes] of Object.entries(this.data)) {
      if (!Array.isArray(notes) || !notes.length) continue;
      if (hay.includes(app.toLowerCase())) {
        hits.push({ app, notes: [...notes] });
      }
    }
    return hits;
  }
}

module.exports = {
  AppNotesStore,
  MAX_APPS,
  MAX_NOTES_PER_APP,
  MAX_NOTE_LEN,
};
