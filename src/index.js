#!/usr/bin/env node
// vectiq: run the bot. Reads .env (VECTOR_NSEC = the bot's key), config.yaml and the data folder,
// the same as the Python bot: `vectiq`, `vectiq --check`, `vectiq --config other.yaml`.
import { existsSync, readFileSync } from "node:fs";
import { Config, ConfigError } from "./config.js";
import { Database } from "./db/database.js";
import { Vectiq } from "./bot.js";

/** KEY=VALUE lines into the environment, without overriding what is already set. */
function loadDotenv(path) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
}

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

if (flag("--help") || flag("-h")) {
  console.log("vectiq [--config config.yaml] [--check]\n\nThe bot's key comes from VECTOR_NSEC in .env (VECTIQ_ENV to use another file).");
  process.exit(0);
}

loadDotenv(process.env.VECTIQ_ENV || ".env");
let config;
try {
  config = new Config(value("--config") || process.env.VECTIQ_CONFIG || "config.yaml");
} catch (e) {
  if (e instanceof ConfigError) {
    console.error(`❌ ${e.message}`);
    process.exit(1);
  }
  throw e;
}
if (flag("--check")) {
  console.log(`✅ ${config.path} is valid.`);
  process.exit(0);
}

const db = new Database(config.dbPath);
const bot = new Vectiq(config, db);
const r = await bot.start(process.env.VECTOR_NSEC || "");
if (r.problems.length) console.log(`on but not running: ${r.problems.map((n) => `${n} (${bot.problems[n]})`).join(", ")}`);
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, async () => {
    await bot.stop().catch(() => {});
    db.close();
    process.exit(0);
  });
}
