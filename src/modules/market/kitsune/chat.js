// Ollama chat (a local server, or ollama.com with an API key), the same request and error wording as kitsune's
// providers/llm/ollama.py and the Rust port.

const cut = (text, max) => [...String(text ?? "")].slice(0, max).join("");

/** Throws with Python's wording when the model can't be reached or answers badly. */
export async function ollamaChat({ host, model, key, doFetch = fetch, timeout = 120_000 }, messages) {
  const base = String(host || "https://ollama.com").replace(/\/+$/, "");
  const headers = { "content-type": "application/json" };
  if (key) headers.authorization = `Bearer ${key}`;
  let r;
  try {
    r = await doFetch(`${base}/api/chat`, {
      method: "POST",
      headers,
      body: JSON.stringify({ model, messages, stream: false }),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (e) {
    throw new Error(`can't reach Ollama at ${base}: ${e.message}`);
  }
  const text = await r.text().catch(() => "");
  if (r.status !== 200) throw new Error(`Ollama returned ${r.status}: ${cut(text, 200)}`);
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    return "";
  }
  const content = body?.message?.content;
  if (typeof content === "string") return content.trim();
  return content == null ? "" : JSON.stringify(content).trim();
}
