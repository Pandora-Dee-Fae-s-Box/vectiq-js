import { execSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const files = readdirSync(join(root, "test")).filter((f) => f.endsWith(".test.js")).sort();

// Each suite may include sleeps or image processing; give it room without
// letting a single hung suite block the whole run forever.
const PER_FILE_MS = Number(process.env.VECTIQ_TEST_TIMEOUT_MS || 300_000);

let pass = 0, fail = 0, failed = [];
for (const f of files) {
  const cmd = `node --test test/${f} --test-timeout=30000`;
  const started = Date.now();
  try {
    execSync(cmd, { cwd: root, stdio: "pipe", timeout: PER_FILE_MS });
    pass++;
    console.log(`✔ ${f} (${Date.now() - started}ms)`);
  } catch (e) {
    fail++;
    failed.push(f);
    console.log(`✖ ${f} (${Date.now() - started}ms)`);
    const out = e.stdout?.toString() || "";
    const err = e.stderr?.toString() || "";
    const tail = (out + "\n" + err).split("\n").slice(-80).join("\n");
    console.log(tail);
  }
}
console.log(`\nTotal: ${pass} pass, ${fail} fail`);
if (failed.length) console.log("Failed:", failed.join(", "));
process.exit(fail ? 1 : 0);
