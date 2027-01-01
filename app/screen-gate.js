// VOID-X — Pure-JS Frame Change Gate with Caret-Blink Filter (app/screen-gate.js)
// Inspired by walidboulanouar/freefall capture/gate.py (strictly additive, zero deps).
// Avoids wasting model tokens on identical frames while enforcing a heartbeat interval
// so the agent never acts on a stale view.

const DEFAULT_THRESHOLD = 1.5;
const DEFAULT_HEARTBEAT_MS = 2000;
const CARET_MAX_WIDTH = 4;
const CARET_MAX_HEIGHT = 48;

function sampleByteBuffer(input) {
  if (!input) return null;
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (typeof input === "string") return Buffer.from(input, "utf8");
  return null;
}

/**
 * Mean absolute difference between two equal-length byte buffers (sampled cleanly
 * for linear-time performance on large screenshots/data URLs).
 */
function sampledDiffScore(a, b, maxSamples = 1024) {
  if (!a || !b) return 255;
  if (a.length !== b.length) return 255;
  if (a.length === 0) return 0;
  const step = Math.max(1, Math.floor(a.length / Math.max(1, maxSamples)));
  let total = 0;
  let count = 0;
  for (let i = 0; i < a.length; i += step) {
    total += Math.abs(a[i] - b[i]);
    count += 1;
  }
  return count ? total / count : 0;
}

function isCaretOnlyChange(changedRect) {
  if (!Array.isArray(changedRect) || changedRect.length !== 4) return false;
  const [, , w, h] = changedRect.map((n) => Number(n));
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 0 || h < 0) return false;
  return w <= CARET_MAX_WIDTH && h <= CARET_MAX_HEIGHT;
}

class FrameChangeGate {
  constructor({
    threshold = DEFAULT_THRESHOLD,
    heartbeatMs = DEFAULT_HEARTBEAT_MS,
    now = () => Date.now(),
  } = {}) {
    this.threshold = Math.max(0, Number(threshold) || DEFAULT_THRESHOLD);
    this.heartbeatMs = Math.max(100, Number(heartbeatMs) || DEFAULT_HEARTBEAT_MS);
    this.now = now;
    this.lastBuf = null;
    this.lastSize = null;
    this.lastKeptAt = null;
    this.totalSeen = 0;
    this.keptFrames = 0;
    this.skippedFrames = 0;
    this.caretSuppressed = 0;
  }

  reset() {
    this.lastBuf = null;
    this.lastSize = null;
    this.lastKeptAt = null;
    this.totalSeen = 0;
    this.keptFrames = 0;
    this.skippedFrames = 0;
    this.caretSuppressed = 0;
  }

  /**
   * Decide whether a frame should be kept for the model.
   * Returns { keep, changed, heartbeat, score, caretIgnored }.
   */
  check(frame, { width = 0, height = 0, changedRect = null, timestamp = null } = {}) {
    const t = timestamp != null && Number.isFinite(Number(timestamp)) ? Number(timestamp) : this.now();
    const buf = sampleByteBuffer(frame);
    const sizeKey = width > 0 && height > 0 ? `${width}x${height}` : buf ? `len:${buf.length}` : "empty";
    this.totalSeen += 1;

    let changed = false;
    let score = 0;
    let caretIgnored = false;

    if (!this.lastBuf || this.lastSize !== sizeKey) {
      changed = true;
      score = 255;
    } else if (buf && this.threshold > 0 && buf.equals(this.lastBuf)) {
      changed = false;
      score = 0;
    } else {
      score = sampledDiffScore(this.lastBuf, buf);
      if (isCaretOnlyChange(changedRect)) {
        changed = false;
        caretIgnored = true;
        this.caretSuppressed += 1;
      } else {
        changed = score >= this.threshold;
      }
    }

    const heartbeat = this.lastKeptAt == null || t - this.lastKeptAt >= this.heartbeatMs;
    const keep = changed || heartbeat;

    if (keep) {
      if (buf && (!this.lastBuf || !buf.equals(this.lastBuf) || this.lastSize !== sizeKey)) {
        this.lastBuf = Buffer.from(buf);
        this.lastSize = sizeKey;
      }
      this.lastKeptAt = t;
      this.keptFrames += 1;
    } else {
      this.skippedFrames += 1;
    }

    return { keep, changed, heartbeat, score, caretIgnored };
  }

  stats() {
    return {
      totalSeen: this.totalSeen,
      keptFrames: this.keptFrames,
      skippedFrames: this.skippedFrames,
      caretSuppressed: this.caretSuppressed,
    };
  }
}

module.exports = {
  DEFAULT_THRESHOLD,
  DEFAULT_HEARTBEAT_MS,
  CARET_MAX_WIDTH,
  CARET_MAX_HEIGHT,
  sampledDiffScore,
  isCaretOnlyChange,
  FrameChangeGate,
};
