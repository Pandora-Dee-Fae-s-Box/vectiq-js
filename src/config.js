// config.yaml, read exactly like the Python bot reads it: config.example.yaml holds every default, the user's
// config.yaml is laid over it, and dashboard/command changes (config_overrides in the database) over that.
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

const HERE = dirname(fileURLToPath(import.meta.url));
export const EXAMPLE = join(HERE, "..", "config.example.yaml");

export class ConfigError extends Error {}

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
export function deepMerge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over ?? {})) out[k] = isObj(v) && isObj(base?.[k]) ? deepMerge(base[k], v) : v;
  return out;
}

function getPath(obj, path) {
  let v = obj;
  for (const part of path.split(".")) {
    if (!isObj(v) || !(part in v)) return undefined;
    v = v[part];
  }
  return v;
}
function setPath(obj, path, value) {
  const parts = path.split(".");
  let v = obj;
  for (const p of parts.slice(0, -1)) v = isObj(v[p]) ? v[p] : (v[p] = {});
  v[parts.at(-1)] = value;
}

export class Config {
  /** @param {string} path config.yaml (missing = all defaults) */
  constructor(path = "config.yaml") {
    this.path = resolve(path);
    this.overrides = {};
    this.reload();
  }

  reload() {
    const defaults = YAML.parse(readFileSync(EXAMPLE, "utf8")) ?? {};
    let file = {};
    if (existsSync(this.path)) {
      try {
        file = YAML.parse(readFileSync(this.path, "utf8")) ?? {};
      } catch (e) {
        throw new ConfigError(`${this.path} is not valid YAML: ${e.message}`);
      }
      if (!isObj(file)) throw new ConfigError(`${this.path} must be a mapping of settings`);
    }
    this.fromFileData = deepMerge(defaults, file);
    this.applyOverrides(this.overrides);
  }

  /** Dashboard and command changes, as {"a.b": value}. */
  applyOverrides(overrides) {
    this.overrides = { ...overrides };
    this.data = structuredClone(this.fromFileData);
    for (const [path, value] of Object.entries(this.overrides)) setPath(this.data, path, value);
  }

  get(path, fallback = undefined) {
    const v = getPath(this.data, path);
    return v === undefined ? fallback : v;
  }
  /** config["economy"] style access. */
  section(name) {
    return this.data[name] ?? {};
  }
  fromFile(path, fallback = undefined) {
    const v = getPath(this.fromFileData, path);
    return v === undefined ? fallback : v;
  }

  get prefix() {
    return String(this.get("prefix", "!"));
  }
  get owners() {
    return (this.get("owners", []) ?? []).map(String);
  }
  get dataDir() {
    return resolve(process.env.VECTIQ_DATA_DIR || this.get("data_dir", "data"));
  }
  get dbPath() {
    return join(this.dataDir, "vectiq.db");
  }
  enabled(module) {
    return !!this.get(`modules.${module}`, false);
  }
}
