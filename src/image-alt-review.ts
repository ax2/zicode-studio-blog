export type ImageFinding = {
  start: number;
  end: number;
  line: number;
  kind: "HTML" | "Markdown";
  empty: boolean;
};

// Match one tag, including quoted attributes containing ">" and line breaks.
// Never insert an author-supplied element into a live document.
const tag = /<([a-z][\w:-]*)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/iy;
const image = /!\[((?:\\[^\n]|[^\]\\\n])*)\](?:\((?:\\.|[^()\\\n"]|"(?:\\.|[^"\\])*"|\([^()\n]*\))*\)|\[([^\]\n]+)\])/y;

export function reviewImages(body: string, includeDescribed = false) {
  const text = body.replace(/\r\n?/g, "\n");
  const findings: ImageFinding[] = [];
  const template = document.createElement("template");
  const tokens = /^( {0,3}(?:> *)*(?:`{3,}[^`\n]*$|~{3,}[^\n]*))|^(?: {4}|\t)[^\n]*|\\.|<!--|<[a-zA-Z]|!\[|`+/gm;
  const references = new Set(Array.from(text.matchAll(/^ {0,3}\[([^\]\n]+)\]:\s*\S/gm), m => m[1].toLowerCase()));
  let line = 1;
  let counted = 0;
  let fence: string | undefined;
  for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
    const start = token.index;
    const raw = token[0];
    const delimiter = token[1] && /^ {0,3}(?:> *)*(`{3,}|~{3,})(.*)$/.exec(raw);
    if (delimiter) {
      if (!fence) fence = delimiter[1];
      else if (delimiter[1].startsWith(fence) && !delimiter[2].trim()) fence = undefined;
      continue;
    }
    if (fence) continue;
    if (raw === "<!--") {
      const end = text.indexOf("-->", tokens.lastIndex);
      if (end < 0) break;
      tokens.lastIndex = end + 3;
      continue;
    }
    if (raw.startsWith("`")) {
      const runs = /`+/g;
      runs.lastIndex = tokens.lastIndex;
      for (let next = runs.exec(text); next; next = runs.exec(text)) {
        if (next[0] === raw) { tokens.lastIndex = runs.lastIndex; break; }
      }
      continue;
    }
    let alt: string | null;
    if (raw === "![") {
      image.lastIndex = start;
      const match = image.exec(text);
      if (!match || (match[2] && !references.has(match[2].toLowerCase()))) continue;
      tokens.lastIndex = image.lastIndex;
      alt = match[1];
    } else if (raw.startsWith("<")) {
      tag.lastIndex = start;
      const match = tag.exec(text);
      if (!match) continue;
      tokens.lastIndex = tag.lastIndex;
      const name = match[1].toLowerCase();
      if (["pre", "code", "script", "style", "textarea"].includes(name)) {
        const close = new RegExp("</" + name + "\\s*>", "ig");
        close.lastIndex = tag.lastIndex;
        if (!close.test(text)) break;
        tokens.lastIndex = close.lastIndex;
      }
      if (name !== "img") continue;
      template.innerHTML = match[0];
      alt = template.content.firstElementChild?.getAttribute("alt") ?? null;
    } else continue;
    if (!includeDescribed && alt?.trim()) continue;
    while (counted < start) if (text[counted++] === "\n") line++;
    findings.push({ start, end: tokens.lastIndex, line, kind: raw === "![" ? "Markdown" : "HTML", empty: alt === "" });
  }
  return findings;
}
