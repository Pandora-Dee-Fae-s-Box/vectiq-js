// jsonmods/market.py + library.py: a marketplace is a GitHub repository with modules/catalog.json and module files.
// Only raw.githubusercontent.com is contacted; every file is checked against the catalog's SHA-256. Installed
// modules live in <data>/json-modules/<id>.module.json (+ <id>.source.json), like the Python bot keeps them.
import { createHash } from "node:crypto";
import { MARKET_MODULES } from "../modules/market/meta.js";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export class MarketError extends Error {}
const RAW = "https://raw.githubusercontent.com";
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ID_RE = /^[a-z][a-z0-9_]{1,31}$/;
export const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** The marketplace's code modules, built in here: `module get <id>` switches one on instead of installing it. */
export const BUILT_IN_IDS = new Set(MARKET_MODULES.map((m) => m.name));
export const isBuiltIn = (id) => BUILT_IN_IDS.has(String(id));

/** What a module's code runs on (fmt.runs): python, wasm, or nothing (a data module, which runs here). */
export const runs = (m) => [["python", "code"], ["wasm", "wasm"]].filter(([, k]) => m?.[k]).map(([r]) => r);

/** Why this bot can't install a module, or "". */
export function notHere(m) {
  const r = runs(m);
  if (!r.length) return "";
  if (r.length === 1 && r[0] === "wasm") return "This module is a WebAssembly plugin, which runs on the Rust version of Vectiq. This bot runs JavaScript.";
  if (r.length === 1 && r[0] === "python") return "This module runs Python, which runs on the Python version of Vectiq. This bot runs JavaScript.";
  return "This module has builds for the Python and Rust versions of Vectiq. This bot runs JavaScript.";
}

export class Marketplace {
  constructor(repo, branch = "main", { get = httpGet } = {}) {
    if (!REPO_RE.test(repo ?? "") || !/^[A-Za-z0-9_./-]+$/.test(branch) || branch.includes("..")) throw new MarketError(`'${repo}' on '${branch}' isn't a GitHub repository and branch (use owner/name and main)`);
    Object.assign(this, { repo, branch, get });
  }
  url(file) {
    return `${RAW}/${this.repo}/${this.branch}/modules/${file}`;
  }
  async catalog() {
    let cat;
    try {
      cat = JSON.parse(new TextDecoder().decode(await this.get(this.url("catalog.json"), 5_000_000)));
    } catch (e) {
      if (e instanceof MarketError) throw e;
      throw new MarketError(`${this.repo}'s modules/catalog.json isn't valid JSON`);
    }
    if (cat?.format !== "vectiq-catalog" || !Array.isArray(cat.modules)) throw new MarketError(`${this.repo} has no module catalog (modules/catalog.json)`);
    cat.modules = cat.modules.filter((e) => ID_RE.test(String(e?.id)) && /^[0-9a-f]{64}$/.test(String(e?.sha256)) && /^[A-Za-z0-9_./-]+\.json$/.test(String(e?.file)) && !String(e.file).includes(".."));
    return cat;
  }
  /** [module, bytes, catalog entry], checked against the catalog. */
  async download(id) {
    const entry = (await this.catalog()).modules.find((e) => e.id === id);
    if (!entry) throw new MarketError(`${this.repo} has no module called ${id}`);
    const bytes = await this.get(this.url(entry.file), 2_000_000);
    if (digest(bytes) !== entry.sha256) throw new MarketError(`${id} doesn't match the catalog's checksum; not installed`);
    const module = JSON.parse(new TextDecoder().decode(bytes));
    if (module.id !== id) throw new MarketError(`the file listed as ${id} is really ${module.id}`);
    return [module, bytes, entry];
  }
}

async function httpGet(url, limit) {
  let r;
  try {
    r = await fetch(url, { headers: { "User-Agent": "Vectiq-js (+https://github.com/lucky-edgelord/vectiq-js)" }, signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    throw new MarketError(`couldn't reach GitHub (${e.message})`);
  }
  if (!r.ok) throw new MarketError(`GitHub answered ${r.status} for ${url.split("/modules/")[1] ?? url}`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (bytes.length > limit) throw new MarketError("the file is too big");
  return bytes;
}

export class Library {
  constructor(dataDir) {
    this.dir = join(dataDir, "json-modules");
  }
  file(id) {
    return join(this.dir, `${id}.module.json`);
  }
  all() {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir).filter((f) => f.endsWith(".module.json")).flatMap((f) => {
      try {
        return [JSON.parse(readFileSync(join(this.dir, f), "utf8"))];
      } catch {
        return [];
      }
    });
  }
  source(id) {
    try {
      return JSON.parse(readFileSync(join(this.dir, `${id}.source.json`), "utf8"));
    } catch {
      return null;
    }
  }
  save(module, bytes, { source, sha256 }) {
    mkdirSync(this.dir, { recursive: true });
    const path = this.file(module.id);
    writeFileSync(path + ".tmp", bytes);
    renameSync(path + ".tmp", path);
    writeFileSync(join(this.dir, `${module.id}.source.json`), JSON.stringify({ source, sha256, release: module.release ?? "", installed_at: Math.floor(Date.now() / 1000) }, null, 2) + "\n");
  }
  remove(id) {
    for (const f of [this.file(id), join(this.dir, `${id}.source.json`)]) rmSync(f, { force: true });
  }
}
