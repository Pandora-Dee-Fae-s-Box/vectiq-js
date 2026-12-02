// imagecheck.py: picture hashing for the image guard blocklist, and the optional nudity detectors.
// Pictures are read with sharp (an optional dependency, like Python's Pillow). The hash is the same 64-bit
// difference hash, so a blocklist made by the Python bot works here (the resize is a port of
// Pillow's).
export class DetectorUnavailable extends Error {}

let sharpLib;
async function sharp() {
  if (sharpLib === undefined) sharpLib = await import("sharp").then((m) => m.default).catch(() => null);
  if (!sharpLib) throw new DetectorUnavailable("Reading pictures needs sharp: npm install sharp");
  return sharpLib;
}
export const hasSharp = async () => !!(await sharp().catch(() => null));

const sinc = (x) => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));
const lanczos = (x) => (x > -3 && x < 3 ? sinc(x) * sinc(x / 3) : 0);
const PRECISION = 22; // Pillow's PRECISION_BITS for 8-bit images

/** Pillow's precompute_coeffs + normalize_coeffs_8bpc for LANCZOS. */
function coeffs(inSize, outSize) {
  const scale = inSize / outSize, fscale = Math.max(scale, 1), support = 3 * fscale;
  const out = [];
  for (let xx = 0; xx < outSize; xx++) {
    const center = (xx + 0.5) * scale;
    const xmin = Math.max(Math.trunc(center - support + 0.5), 0);
    const xmax = Math.min(Math.trunc(center + support + 0.5), inSize) - xmin;
    const k = [];
    let ww = 0;
    for (let x = 0; x < xmax; x++) {
      const w = lanczos((x + xmin - center + 0.5) / fscale);
      k.push(w);
      ww += w;
    }
    out.push({ xmin, k: k.map((w) => { const v = (ww ? w / ww : 0) * (1 << PRECISION); return v < 0 ? Math.trunc(-0.5 + v) : Math.trunc(0.5 + v); }) });
  }
  return out;
}
const clip8 = (v) => (v <= 0 ? 0 : v >= 255 ? 255 : v);
function pass(src, w, h, horizontal, outSize) {
  const cs = coeffs(horizontal ? w : h, outSize);
  const ow = horizontal ? outSize : w, oh = horizontal ? h : outSize;
  const dst = new Uint8Array(ow * oh);
  for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) {
    const { xmin, k } = cs[horizontal ? x : y];
    let ss = 1 << (PRECISION - 1);
    for (let i = 0; i < k.length; i++) ss += (horizontal ? src[y * w + xmin + i] : src[(xmin + i) * w + x]) * k[i];
    dst[y * ow + x] = clip8(Math.floor(ss / (1 << PRECISION)));
  }
  return dst;
}

/** Pillow's img.convert("RGB").convert("L").resize((9, 8), LANCZOS), done the same way so hashes match Python. */
async function smallGray(data, w2, h2) {
  const { data: rgb, info } = await (await sharp())(data, { animated: false, pages: 1 }).removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h, channels } = info;
  let px = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = rgb[i * channels], g = channels >= 3 ? rgb[i * channels + 1] : r, b = channels >= 3 ? rgb[i * channels + 2] : r;
    px[i] = (r * 19595 + g * 38470 + b * 7471 + 0x8000) >>> 16;
  }
  let cw = w;
  if (w !== w2) { px = pass(px, w, h, true, w2); cw = w2; }
  if (h !== h2) px = pass(px, cw, h, false, h2);
  return px;
}

/** A 64-bit difference hash as 16 hex digits. Re-encoded, resized or slightly edited copies stay close. */
export async function dhash(data, size = 8) {
  const px = await smallGray(data, size + 1, size);
  let bits = 0n;
  for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) bits = (bits << 1n) | (px[row * (size + 1) + col] > px[row * (size + 1) + col + 1] ? 1n : 0n);
  return bits.toString(16).padStart((size * size) / 4, "0");
}

export function hamming(a, b) {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`), n = 0;
  while (x) { n += Number(x & 1n); x >>= 1n; }
  return n;
}

async function jpeg(data) {
  return (await sharp())(data, { animated: false }).flatten({ background: "#ffffff" }).jpeg({ quality: 90 }).toBuffer();
}

async function post(url, data, fields, headers = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, String(v));
  form.append("media", new Blob([await jpeg(data)], { type: "image/jpeg" }), "image.jpg");
  const r = await fetch(url, { method: "POST", body: form, headers: { "User-Agent": "Vectiq image guard", ...headers }, signal: AbortSignal.timeout(20_000) });
  return r.json().catch(() => ({}));
}

/** Turns picture bytes into [unsafe score 0..1, label]. */
export class Detector {
  constructor(cfg) {
    this.cfg = cfg;
    this.name = String(cfg.detector ?? "off");
  }
  async score(data) {
    const c = this.cfg;
    if (this.name === "nudenet" || this.name === "nsfw-detector") {
      throw new DetectorUnavailable(`${this.name} is a Python model and isn't in vectiq-js; use the sightengine or http detector`);
    }
    if (this.name === "sightengine") {
      const s = c.sightengine ?? {};
      const user = process.env[s.user_env ?? "SIGHTENGINE_USER"] ?? "", secret = process.env[s.secret_env ?? "SIGHTENGINE_SECRET"] ?? "";
      if (!user || !secret) throw new DetectorUnavailable("Sightengine needs SIGHTENGINE_USER and SIGHTENGINE_SECRET in .env");
      const out = await post("https://api.sightengine.com/1.0/check.json", data, { models: s.models ?? "nudity-2.1", api_user: user, api_secret: secret });
      if (out.status !== "success") throw new Error(out.error?.message ?? "Sightengine refused the picture");
      const nudity = out.nudity ?? {};
      const keys = ["sexual_activity", "sexual_display", "erotica", ...(s.strict ? ["very_suggestive"] : [])];
      const label = keys.reduce((a, b) => (Number(nudity[b] ?? 0) > Number(nudity[a] ?? 0) ? b : a));
      return [Number(nudity[label] ?? 0), label];
    }
    if (this.name === "http") {
      const h = c.http ?? {};
      if (!h.url) throw new DetectorUnavailable("set imageguard.http.url to your API");
      const headers = h.header && h.header_env ? { [h.header]: process.env[h.header_env] ?? "" } : {};
      let node = await post(h.url, data, {}, headers);
      for (const part of String(h.score_field ?? "score").split(".")) node = node && typeof node === "object" ? node[part] ?? 0 : 0;
      return [Number(node || 0), String(h.score_field ?? "score")];
    }
    return [0, "off"];
  }
}
