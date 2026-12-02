// NovelAI text-to-speech (TTS v2), the same request, retries and error wording as kitsune's
// providers/speech/novelai.py and the Rust port.
const API = "https://text.novelai.net"; // TTS moved here from api.novelai.net on 2026-11-20
const MAX_CHARS = 1000; // NovelAI cuts longer text server-side
const cut = (text, max) => [...String(text ?? "")].slice(0, max).join("");

let active = 0;
const waiting = [];
/** NovelAI errors out on bursts of parallel requests: at most two at a time. */
async function slot() {
  if (active < 2) {
    active++;
    return () => {
      active--;
      waiting.shift()?.();
    };
  }
  await new Promise((resolve) => waiting.push(resolve));
  return slot();
}

/** One spoken line. Throws `NovelAI ...` / `can't reach NovelAI ...` when it fails. */
export async function synthesize({ token, api = API, seed = "Aurae", doFetch = fetch, retries = 3, timeout = 120_000 }, text) {
  if (!token) throw new Error("a NovelAI token is required for speech");
  const body = JSON.stringify({ text: cut(text, MAX_CHARS), seed, voice: -1, opus: false, version: "v2" });
  const release = await slot();
  let last = "";
  try {
    for (let attempt = 0; attempt < Math.max(1, retries); attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)));
      let r;
      try {
        r = await doFetch(`${String(api).replace(/\/+$/, "")}/ai/generate-voice`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body,
          signal: AbortSignal.timeout(timeout),
        });
      } catch (e) {
        last = `can't reach NovelAI: ${e.message}`;
        continue;
      }
      if (r.status < 400) return Buffer.from(await r.arrayBuffer());
      last = `NovelAI TTS returned ${r.status}: ${cut(await r.text().catch(() => ""), 200)}`;
      if (![429, 500, 502, 503, 504].includes(r.status)) break; // auth or a bad request: retrying won't help
    }
  } finally {
    release();
  }
  throw new Error(last);
}
