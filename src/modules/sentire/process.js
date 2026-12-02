// sentire/process.py: supervise the Sentire process — start it, keep its output, restart it if it stops,
// stop it cleanly.
import { spawn } from "node:child_process";
import { dirname } from "node:path";

const log = (...a) => console.log("[sentire]", ...a);
const NPUB = /\b(npub1[02-9ac-hj-np-z]{58})\b/;
const stamp = () => new Date().toTimeString().slice(0, 8);

export class Sidecar {
  constructor(binary, config, env, { keep = 300, onLine = null } = {}) {
    this.binary = binary;
    this.config = config;
    this.env = env;
    this.lines = [];
    this.keep = keep;
    this.onLine = onLine;
    this.proc = null;
    this.npub = "";
    this.startedAt = 0;
    this.restarts = 0;
    this.lastExit = null;
    this.lastError = "";
    this.stopping = false;
    this.loop = null;
  }

  get running() {
    return !!this.proc && this.proc.exitCode === null && this.proc.signalCode === null;
  }

  uptime() {
    return this.running ? Date.now() / 1000 - this.startedAt : 0;
  }

  start() {
    if (this.loop || this.stopping) return;
    this.stopping = false;
    this.loop = this.#run().finally(() => { this.loop = null; });
  }

  async #run() {
    let backoff = 5;
    while (!this.stopping) {
      const began = Date.now() / 1000;
      try {
        this.proc = spawn(String(this.binary), [String(this.config)], {
          cwd: dirname(this.config), env: { ...process.env, ...this.env }, stdio: ["ignore", "pipe", "pipe"], detached: true,
        });
      } catch (e) {
        this.lastError = `couldn't start ${this.binary}: ${e.message}`;
        log(this.lastError);
        return;
      }
      this.startedAt = began;
      this.say(`[vectiq] started Sentire (pid ${this.proc.pid})`);
      for (const stream of [this.proc.stdout, this.proc.stderr]) {
        if (!stream) continue;
        let rest = "";
        stream.setEncoding("utf8");
        stream.on("data", (chunk) => {
          const parts = (rest + chunk).split(/\r?\n/);
          rest = parts.pop() ?? "";
          for (const line of parts) this.say(line);
        });
        stream.on("end", () => { if (rest) this.say(rest); });
      }
      this.proc.on("error", (e) => { this.lastError = `couldn't start ${this.binary}: ${e.message}`; });
      this.lastExit = await new Promise((r) => this.proc.once("exit", (code, signal) => r(code ?? signal ?? 0)));
      if (this.stopping) break;
      this.restarts += 1;
      const last = this.lines.at(-1) ?? "";
      if (last.includes("refused") || last.includes("unset")) this.lastError = last;
      this.say(`[vectiq] Sentire stopped (exit ${this.lastExit}); starting again in ${backoff.toFixed(0)}s`);
      await new Promise((r) => setTimeout(r, backoff * 1000));
      backoff = Date.now() / 1000 - began > 300 ? 5 : Math.min(backoff * 2, 300);
    }
  }

  say(line) {
    if (!line) return;
    this.lines.push(`${stamp()} ${line}`);
    if (this.lines.length > this.keep) this.lines.splice(0, this.lines.length - this.keep);
    const m = NPUB.exec(line);
    if (m && line.includes("online as")) this.npub = m[1];
    if (line.startsWith("config refused") || line.includes(" unset ")) this.lastError = line;
    log(line);
    try { this.onLine?.(line); } catch { /* the caller's problem */ }
  }

  async stop(timeout = 10) {
    this.stopping = true;
    const proc = this.proc;
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      const signal = (sig) => {
        try { process.kill(-proc.pid, sig); } catch { try { proc.kill(sig); } catch { /* gone */ } }
      };
      signal("SIGTERM");
      const exited = await Promise.race([new Promise((r) => proc.once("exit", () => r(true))), new Promise((r) => setTimeout(() => r(false), timeout * 1000).unref?.())]);
      if (!exited) {
        signal("SIGKILL");
        await new Promise((r) => { proc.once("exit", r); setTimeout(r, 1000).unref?.(); });
      }
    }
    if (this.loop) await this.loop.catch(() => {});
    this.say("[vectiq] stopped Sentire");
  }

  async restart() {
    await this.stop();
    this.start();
  }
}
