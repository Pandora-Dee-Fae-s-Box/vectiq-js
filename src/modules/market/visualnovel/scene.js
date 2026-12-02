// Visual Novel's scene.py: draw her screens in memory with sharp — the place, her expression, the dialogue box
// with paged text, the status line and the map. Layout, wording and JPEG quality match the Python/Rust modules.
// Their PIL/ab_glyph text is replaced by sharp's Pango renderer with the bundled Inter (or the OpenSansEmoji the
// marketplace downloads, when it is there); the line is always in the embed too.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ASSET_FILES, MOODS, PLACES, cap, wrap } from "./story.js";

const W = 720;
const H = 540;
const SPRITE_AT = [108, 0];
const TEXT_BOX = [150, 336, 668, 506];
const QUALITY = 87;
const REGULAR = fileURLToPath(new URL("./assets/Inter-Regular.otf", import.meta.url));
const BOLD = fileURLToPath(new URL("./assets/Inter-Bold.otf", import.meta.url));

let sharpPromise = null;
/** sharp is an optional dependency: importing it lazily lets the module fall back to text when it isn't there. */
export function sharpLib() {
  sharpPromise ??= import("sharp").then((m) => m.default ?? m);
  return sharpPromise;
}

const esc = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);

/** The module's pictures, loaded once and kept in memory. */
export class Art {
  constructor(root) {
    this.root = root;
    this.images = new Map();
    this.stages = new Map();
    this.sharp = null;
  }
  async lib() {
    this.sharp ??= await sharpLib();
    return this.sharp;
  }
  /** The downloaded OpenSansEmoji has emoji glyphs; the bundled Inter is the fallback that always exists. */
  font(bold = false) {
    const emoji = join(this.root, "OpenSansEmoji.ttf");
    return !bold && existsSync(emoji) ? emoji : bold ? BOLD : REGULAR;
  }
  async get(rel) {
    if (this.images.has(rel)) return this.images.get(rel);
    for (const ext of ["webp", "png", "jpg"]) {
      const path = join(this.root, `${rel}.${ext}`);
      if (existsSync(path)) {
        const bytes = readFileSync(path);
        this.images.set(rel, bytes);
        return bytes;
      }
    }
    throw new Error(`${rel} is missing from the pictures`);
  }
  /** Background, character and dialogue box, composited once per place and expression. */
  async stage(place, mood) {
    const key = `${place}|${mood}`;
    if (this.stages.has(key)) return this.stages.get(key);
    const sharp = await this.lib();
    const bg = await sharp(await this.get(`backgrounds/${place}`)).resize(W, H, { fit: "fill" }).png().toBuffer();
    const sprite = await sharp(await this.get(`sprites/${mood}`)).png().toBuffer();
    const ui = await sharp(await this.get("ui/chat")).png().toBuffer();
    const base = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).png().toBuffer();
    const out = await sharp(base)
      .composite([{ input: bg, left: 0, top: 0 }, { input: sprite, left: SPRITE_AT[0], top: SPRITE_AT[1] }, { input: ui, left: 0, top: 0 }])
      .png()
      .toBuffer();
    this.stages.set(key, out);
    return out;
  }
}

/**
 * A transparent PNG of `text` in `color`. Pango draws it black, so the glyphs are recoloured through their alpha
 * mask; the layer is exactly the text's own size, so callers can left/right/centre it. `\n` makes a block of lines.
 */
async function textLayer(sharp, fontfile, { text, size, color }) {
  if (!String(text ?? "").trim()) return null;
  const dark = await sharp({
    text: { text: String(text), font: `sans ${size}`, fontfile, rgba: true, wrap: "none" },
  }).png().toBuffer();
  const { width, height } = await sharp(dark).metadata();
  const alpha = await sharp(dark).ensureAlpha().extractChannel("alpha").toBuffer();
  const buf = await sharp({ create: { width, height, channels: 3, background: color } }).joinChannel(alpha).png().toBuffer();
  return { buf, width, height };
}

/** Put a text layer with its left edge at `left` and its top at `top`, with a black shadow when asked. */
function addText(layers, layer, left, top, shadow = 0) {
  if (!layer) return;
  const x = Math.max(0, Math.min(Math.round(left), W - layer.width));
  const y = Math.max(0, Math.min(Math.round(top), H - layer.height));
  if (shadow) layers.push({ input: layer.buf, left: Math.min(x + shadow, W - layer.width), top: Math.min(y + shadow, H - layer.height) });
  layers.push({ input: layer.buf, left: x, top: y });
}

/** A line the model wrote without spaces can be wider than the box: shrink it rather than fail the card. */
async function fit(sharp, layer, maxWidth) {
  if (!layer || layer.width <= maxWidth) return layer;
  const buf = await sharp(layer.buf).resize({ width: maxWidth }).png().toBuffer();
  return { buf, width: maxWidth, height: Math.round((layer.height * maxWidth) / layer.width) };
}

const jpeg = (sharp, input) => sharp(input).flatten({ background: "#000" }).jpeg({ quality: QUALITY, optimize: true }).toBuffer();

/** One screen: her expression, where you are, and this page of her line in the dialogue box. */
export async function screen(art, { place, mood, page = "", status = "", pageNo = 1, pages = 1, speaker = "" }) {
  const sharp = await art.lib();
  const font = art.font(false);
  const stage = await art.stage(place, mood);
  const [x0, y0, x1, y1] = TEXT_BOX;
  const layers = [];
  if (speaker) {
    addText(layers, await textLayer(sharp, art.font(false), { text: speaker, size: 20, color: "#ffc4d6" }), x0, y0 - 2);
  }
  const top = speaker ? y0 + 26 : y0;
  addText(layers, await fit(sharp, await textLayer(sharp, font, { text: String(page ?? ""), size: 24, color: "#ffffff" }), x1 - x0), x0, top);
  if (pages > 1) {
    const tag = await textLayer(sharp, font, { text: `${pageNo}/${pages}`, size: 18, color: "#dcdce6" });
    addText(layers, tag, x1 - (tag?.width ?? 0), y1 - 8);
  }
  const head = await fit(sharp, await textLayer(sharp, font, { text: status, size: 22, color: "#ffffff" }), W - 40);
  addText(layers, head, (W - (head?.width ?? 0)) / 2, 20);
  return jpeg(sharp, await sharp(stage).composite(layers).png().toBuffer());
}

/** Every place as a numbered thumbnail over the current scene. */
export async function mapScreen(art, { here, status = "" }) {
  const sharp = await art.lib();
  const font = art.font(false);
  const base = await sharp(await art.get(`backgrounds/${here}`)).resize(W, H, { fit: "fill" }).png().toBuffer();
  const [cols, tw, th, gap] = [4, 150, 112, 18];
  const count = PLACES.length;
  const rows = Math.ceil(count / cols);
  const top = Math.round(80 + (H - 80 - rows * (th + 34) - (rows - 1) * gap) / 2);
  const parts = [`<rect width="${W}" height="${H}" fill="#0a0a14" fill-opacity="0.667"/>`];
  const layers = [];
  for (let i = 0; i < count; i++) {
    const [name] = PLACES[i];
    const r = Math.floor(i / cols);
    const c = i % cols;
    const inRow = Math.min(cols, count - r * cols);
    const left = Math.round((W - inRow * tw - (inRow - 1) * gap) / 2);
    const x = left + c * (tw + gap);
    const y = top + r * (th + 34 + gap);
    const thumb = await sharp(await art.get(`backgrounds/${name}`)).resize(tw, th, { fit: "fill" }).png().toBuffer();
    const hereNow = name === here;
    const outline = hereNow ? "#ffc4d6" : "#ffffff";
    const width = hereNow ? 4 : 2;
    parts.push(`<defs><clipPath id="r${i}"><rect width="${tw}" height="${th}" rx="12"/></clipPath></defs>`);
    parts.push(`<g transform="translate(${x} ${y})"><image width="${tw}" height="${th}" clip-path="url(#r${i})" xlink:href="data:image/png;base64,${thumb.toString("base64")}"/><rect width="${tw}" height="${th}" rx="12" fill="none" stroke="${outline}" stroke-width="${width}"/></g>`);
    const num = await textLayer(sharp, art.font(true), { text: String(i + 1), size: 46, color: "#ffffff" });
    addText(layers, num, x + (tw - (num?.width ?? 0)) / 2, y + 18, 3);
    const label = await fit(sharp, await textLayer(sharp, font, { text: cap(name), size: 19, color: "#ffffff" }), tw);
    addText(layers, label, x + (tw - (label?.width ?? 0)) / 2, y + th + 2, 2);
  }
  const head = await fit(sharp, await textLayer(sharp, font, { text: status, size: 22, color: "#ffffff" }), W - 40);
  addText(layers, head, (W - (head?.width ?? 0)) / 2, 20);
  const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">${parts.join("")}</svg>`;
  const withThumbs = await sharp(base).composite([{ input: Buffer.from(svg), left: 0, top: 0 }]).png().toBuffer();
  return jpeg(sharp, await sharp(withThumbs).composite(layers).png().toBuffer());
}

/**
 * The pictures: a folder on this computer, or downloaded once from the marketplace into <data>/visualnovel/assets.
 * Returns the folder Art reads from.
 */
export async function ensureAssets(bot, src, dest) {
  if (!/^https?:\/\//i.test(src)) return src;
  const get = bot.fetch ?? globalThis.fetch;
  const root = src.replace(/\/+$/, "");
  for (const rel of ASSET_FILES) {
    const path = join(dest, rel);
    if (existsSync(path)) continue;
    mkdirSync(dirname(path), { recursive: true });
    const r = await get(`${root}/${rel}`, { headers: { "user-agent": "vectiq-vn" }, signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`${rel}: HTTP ${r.status}`);
    const bytes = Buffer.from(await r.arrayBuffer());
    if (bytes.length > 3_000_000) throw new Error(`${rel}: the file is too big`);
    writeFileSync(path, bytes);
  }
  return dest;
}

export { MOODS, PLACES, wrap };
