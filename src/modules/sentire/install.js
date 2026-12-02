// sentire/install.py: find the Sentire binary and keep its identity. Building is the Python bot's
// `vectiq --install-sentire`; vectiq-js only runs a binary you point it at.
import { accessSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { nativeModule } from "vector-sdk-js";

export const REPO = "https://github.com/VectorPrivacy/Sentire";

export function home(dataDir) {
  return resolve(dataDir, "sentire");
}

const expand = (p) => (p.startsWith("~") ? join(homedir(), p.slice(1)) : p);

export function findBinary(configured, dataDir) {
  for (const cand of [configured, join(home(dataDir), "bin", "sentinel")]) {
    if (!cand) continue;
    const path = expand(String(cand));
    try {
      accessSync(path, constants.X_OK);
      return resolve(path);
    } catch { /* not this one */ }
  }
  for (const name of ["sentinel", "sentire"]) {
    for (const dir of (process.env.PATH ?? "").split(":")) {
      if (!dir) continue;
      const path = join(dir, name);
      try {
        accessSync(path, constants.X_OK);
        return resolve(path);
      } catch { /* keep looking */ }
    }
  }
  return null;
}

/** Sentire's own key, made once and kept in data/sentire/identity.env (readable by this user only). */
export function identity(dataDir, generate = () => nativeModule().generateNsec()) {
  const path = join(home(dataDir), "identity.env");
  if (existsSync(path)) {
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      if (line.startsWith("SENTINEL_NSEC=")) return line.slice("SENTINEL_NSEC=".length).trim();
    }
  }
  const nsec = generate();
  mkdirSync(join(home(dataDir)), { recursive: true });
  writeFileSync(path, "# Sentire's Vector identity, made by Vectiq. Back it up: it is the bot's account.\nSENTINEL_NSEC=" + nsec + "\n", { mode: 0o600 });
  return nsec;
}
