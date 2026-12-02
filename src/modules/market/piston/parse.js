// parse.py + codeswap.py: reading a !run message (language, args, code block, stdin) and turning Piston's
// answer into chat text. Boilerplate from engineer-man/piston-bot (MIT, (c) 2021 Brian Seymour and EMKC
// Contributors), the same rules as the Python and Rust bots.

export const MAX_SOURCE = 65535;

/** A problem with what the person sent, worded for them. */
export class RunError extends Error {}

const FENCE = /```(?:([^\s`]+)\n|\n?)([\s\S]*?)```/;

const splitImports = (source, word, semis) => {
  const src = semis ? source.replace(/;/g, ";\n") : source;
  const imports = [];
  const code = [];
  for (const line of src.split("\n")) (line.trimStart().startsWith(word) ? imports : code).push(line);
  return [imports, code];
};

const forJava = (source) => {
  if (source.includes("class")) return source;
  const [imports, code] = splitImports(source, "import", true);
  return [...imports, "public class temp extends Object {public static void main(String[] args) {", ...code, "}}"]
    .join("\n").replace(/;\n/g, ";");
};

const forScala = (source) => {
  if (["extends App", "def main", "@main def", "@main() def"].some((k) => source.includes(k))) return source;
  const indented = "  " + source.replace(/\n/g, "\n  ").replace(/\s+$/, "") + "\n";
  return `@main def run(): Unit = {\n${indented}}\n`;
};

const forRust = (source) => {
  if (source.includes("fn main")) return source;
  const [imports, code] = splitImports(source, "use", true);
  return [...imports, "fn main() {", ...code, "}"].join("\n");
};

const forCCpp = (source) => {
  if (source.includes("main")) return source;
  const [imports, code] = splitImports(source, "#include", true);
  return [...imports, "int main() {", ...code, "}"].join("\n");
};

const forGo = (source) => {
  if (source.includes("main")) return source;
  const [imports, code] = splitImports(source, "import", false);
  return ["package main", ...imports, "func main() {", ...code, "}"].join("\n");
};

const forCSharp = (source) => {
  if (source.includes("class")) return source;
  const main = source.includes("static void Main");
  const [imports, code] = splitImports(source, "using", true);
  const body = ["class Program{"];
  if (!main) body.push("static void Main(string[] args){");
  body.push(...code);
  if (!main) body.push("}");
  body.push("}");
  return [...imports, ...body].join("\n").replace(/;\n/g, ";");
};

/** Wrap a snippet in the main function a compiled language needs. */
export function addBoilerplate(language, source) {
  switch (language) {
    case "java": return forJava(source);
    case "scala": return forScala(source);
    case "rust": return forRust(source);
    case "c":
    case "c++": return forCCpp(source);
    case "go": return forGo(source);
    case "csharp":
    case "dotnet":
    case "c#.net": return forCSharp(source);
    default: return source;
  }
}

/**
 * `text` is everything after `!run`; `attachment` is (file name, its text) for a source file.
 * The message form is:
 *   !run python [-> syntax]
 *   arg one                      (optional, one per line)
 *   ```py
 *   code
 *   ```
 *   stdin lines                  (optional)
 */
export function parse(text, attachment = null) {
  text = String(text ?? "").replace(/^\n+|\n+$/g, "");
  const nl = text.indexOf("\n");
  let head = nl === -1 ? text : text.slice(0, nl);
  const rest = nl === -1 ? "" : text.slice(nl + 1);
  head = head.trim();
  let language = head;
  let outputSyntax = "";
  const arrow = head.indexOf("->");
  if (arrow !== -1) {
    language = head.slice(0, arrow).trim();
    outputSyntax = head.slice(arrow + 2).trim();
  }
  if (language.includes(" ") && !language.includes("```")) language = language.split(/\s+/)[0] ?? "";

  if (attachment) {
    const [name, source] = attachment;
    if ([...source].length > MAX_SOURCE) {
      throw new RunError(`That file is too big (${source.length.toLocaleString("en-US")} characters; the limit is ${MAX_SOURCE.toLocaleString("en-US")}).`);
    }
    if (!language || language.startsWith("```")) {
      const dot = name.lastIndexOf(".");
      if (dot === -1) throw new RunError("Give the language (`!run python`) or a file name with an extension.");
      language = name.slice(dot + 1);
    }
    const args = rest ? rest.split("\n").filter((l) => l.trim()) : [];
    return { language: language.toLowerCase(), source, args, stdin: "", outputSyntax };
  }

  const m = FENCE.exec(text);
  if (!m) throw new RunError("Put your code in a code block: three backticks before and after it.");
  if (language.startsWith("```")) language = "";
  language = (language || m[1] || "").toLowerCase();
  if (language.includes(" ")) language = language.split(/\s+/)[0] ?? "";
  if (!language) throw new RunError("Which language? `!run python` and then the code block, or start the block with ```python.");
  const args = text.slice(0, m.index).split("\n").slice(1).map((l) => l.trim()).filter(Boolean);
  const source = m[2];
  if (!source.trim()) throw new RunError("The code block is empty.");
  return { language, source, args, stdin: text.slice(m.index + m[0].length).replace(/^\n+|\n+$/g, ""), outputSyntax };
}

/** [kind, text]: kind is "ok", "stderr", "compile" or "empty"; text is ready for a code block. */
export function formatOutput(result, maxLines = 30, maxChars = 1800) {
  const comp = result?.compile ?? {};
  let compErr = comp?.stderr ?? "";
  if (comp?.code !== null && comp?.code !== undefined && comp.code !== 0 && !compErr) compErr = comp?.output ?? "";
  const run = result?.run ?? {};
  let output = `${compErr}${run.output ?? ""}`.replace(/\0/g, "");
  if (!output.trim()) return ["empty", ""];
  const lines = output.replace(/\n+$/, "").split("\n");
  let cut = lines.length > maxLines;
  let out = lines.slice(0, maxLines).join("\n");
  if ([...out].length > maxChars) {
    out = [...out].slice(0, maxChars).join("");
    cut = true;
  }
  out = out.replace(/```/g, "`\u200b``"); // keep the block closed
  if (cut) out += "\n[...]";
  const kind = compErr ? "compile" : !(run.stdout ?? "") && run.stderr ? "stderr" : "ok";
  return [kind, out];
}
