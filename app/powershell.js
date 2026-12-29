// VOID-X v5.0 — Gatekept PowerShell Runner (app/powershell.js)
// Kills the entire process tree immediately on Stop / Ctrl+Alt+X / AbortSignal.

const { spawn, spawnSync } = require("node:child_process");
const { evaluateAction } = require("./gatekeeper");
const { sanitizeSecrets } = require("./audit");

function killProcessTree(pid, platform = process.platform) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    if (platform === "win32") {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
    } else {
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        process.kill(pid, "SIGTERM");
      }
      setTimeout(() => {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          try {
            process.kill(pid, "SIGKILL");
          } catch {}
        }
      }, 250).unref?.();
    }
  } catch {
    // Process already exited.
  }
}

class PowerShellRunner {
  constructor({ approve, audit, getSecrets = () => [] } = {}) {
    this.approve = approve;
    this.audit = audit;
    this.getSecrets = getSecrets;
    this.activePids = new Set();
  }

  killAll() {
    for (const pid of [...this.activePids]) {
      killProcessTree(pid);
      this.activePids.delete(pid);
    }
  }

  async run(
    command,
    {
      origin = "user",
      timeoutMs = 120000,
      signal,
      reviewMode = "matters",
      dryRun = false,
    } = {},
  ) {
    const text = String(command || "").trim();
    if (!text) return { ok: false, status: "error", message: "Empty command." };
    if (signal?.aborted) {
      return { ok: false, status: "aborted", message: "Aborted before launch." };
    }

    const decision = evaluateAction(
      { action: "powershell", command: text },
      { origin, reviewMode },
    );
    if (decision.status === "BLOCK") {
      this.audit?.log("POWERSHELL_BLOCKED", { command: text, reason: decision.reason });
      return { ok: false, status: "blocked", message: decision.reason };
    }
    if (decision.status === "REQUIRE_APPROVAL") {
      if (typeof this.approve !== "function") {
        this.audit?.log("POWERSHELL_DENIED_NO_UI", { command: text });
        return { ok: false, status: "denied", message: decision.reason };
      }
      const yes = await this.approve(decision.reason);
      if (yes !== true || signal?.aborted) {
        this.audit?.log("POWERSHELL_DENIED", { command: text });
        return {
          ok: false,
          status: signal?.aborted ? "aborted" : "denied",
          message: signal?.aborted
            ? "Aborted during approval wait."
            : "User denied PowerShell approval.",
        };
      }
    }

    if (dryRun) {
      return { ok: true, status: "ok", message: `[DRY-RUN] ${text}` };
    }

    const isWin = process.platform === "win32";
    const bin = isWin ? "powershell.exe" : "bash";
    const args = isWin
      ? ["-NoProfile", "-NonInteractive", "-Command", text]
      : ["-lc", text];

    this.audit?.log("POWERSHELL_RUN", { command: text, origin });

    return new Promise((resolve) => {
      const child = spawn(bin, args, {
        detached: !isWin,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      if (child.pid) this.activePids.add(child.pid);

      let stdout = "";
      let stderr = "";
      let settled = false;
      const done = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (child.pid) this.activePids.delete(child.pid);
        resolve(result);
      };
      const onAbort = () => {
        if (child.pid) killProcessTree(child.pid);
        done({
          ok: false,
          status: "aborted",
          message: "Emergency Stop terminated PowerShell process tree.",
        });
      };
      const timer = setTimeout(() => {
        if (child.pid) killProcessTree(child.pid);
        done({
          ok: false,
          status: "error",
          message: `PowerShell timed out after ${timeoutMs}ms.`,
        });
      }, Math.max(500, timeoutMs));

      signal?.addEventListener("abort", onAbort, { once: true });
      child.stdout?.on("data", (d) => (stdout += d.toString()));
      child.stderr?.on("data", (d) => (stderr += d.toString()));
      child.on("error", (err) =>
        done({ ok: false, status: "error", message: String(err.message || err) }),
      );
      child.on("close", (code) => {
        const merged = sanitizeSecrets(
          (stdout + (stderr ? "\n" + stderr : "")).trim(),
          this.getSecrets(),
        ).slice(0, 4000);
        done({
          ok: code === 0,
          status: code === 0 ? "ok" : "error",
          message: merged || `Exited with code ${code}`,
          exitCode: code,
        });
      });
    });
  }
}

module.exports = { PowerShellRunner, killProcessTree };
