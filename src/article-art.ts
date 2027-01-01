import { marked } from "marked";
import { t, type StudioModels } from "@zicode/studio-sdk";
import type { Article } from "./article";
import type { BlogWorkspace } from "./index";
import { reviewImages } from "./image-alt-review";

export type Target = "cover" | "body";
export type ArtModel = {
  label: string;
  vector?: boolean;
  desktop?: boolean;
  generate?: (prompt: string, signal: AbortSignal) => Promise<string>;
};

export function suggest(article: Article, target: Target) {
  const content = article.body.slice(0, 6000).replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/<[^>]*>|!\[[^\]]*\]\([^)]*\)|https?:\/\/\S+/g, " ").replace(/\s+/g, " ").trim();
  return [target === "cover" ? t("Create a cover for this article.")
    : t("Illustrate this passage."),
  article.title, article.description, content.slice(0, 900)].filter(Boolean).join("\n").slice(0, 2000);
}

export function placements(body: string) {
  const text = body.replace(/\r\n?/g, "\n");
  return reviewImages(body, true).filter(item => item.kind === "Markdown").map(item => {
    const raw = text.slice(item.start, item.end);
    const match = /^!\[((?:\\.|[^\]\\])*)\](?:\(\s*<?([^\s>]+?)>?(?:\s+"[^"]*")?\))?$/.exec(raw);
    return { ...item, alt: match?.[1].replace(/\\(.)/g, "$1") ?? "", path: match?.[2] ?? "" };
  });
}

// Offsets refer to the original source. Only whole, top-level paragraphs
// qualify, never lines inside fences, lists, tables or the site's intro note.
export function illustrationAnchor(body: string, subject: string) {
  const text = body.replace(/\r\n?/g, "\n");
  const keywords = new Set(subject.toLowerCase().match(/[a-z0-9]{2,}/g) ?? []);
  for (const match of subject.matchAll(/(?=(\p{Script=Han}{2}))/gu)) keywords.add(match[1]);
  let offset = 0, depth = 0, section = false;
  let best: { end: number; score: number; excerpt: string } | undefined;
  try {
    for (const block of marked.lexer(text)) {
      if (!text.startsWith(block.raw, offset)) break;
      offset += block.raw.length;
      if (block.type === "html") {
        for (const tag of block.raw.matchAll(/<(\/?)(?:div|aside|details|section|figure|table|blockquote|article|script|pre|style)\b[^>]*>/gi))
          depth = Math.max(0, depth + (tag[1] ? -1 : 1));
        continue;
      }
      if (depth) continue;
      if (block.type === "heading") section = true;
      if (block.type !== "paragraph" || /!\[|<\/?[a-z]|^\s*(?:---|\+\+\+|:::)/i.test(block.raw)) continue;
      const paragraph = block.text.trim().replace(/\s+/g, " ");
      if (!paragraph) continue;
      const end = offset - (block.raw.length - block.raw.replace(/\n+$/, "").length);
      if (/^\s*(?:!\[|<img\b|<figure\b)/i.test(text.slice(end))) continue;
      const lower = paragraph.toLowerCase();
      let score = (section ? 3 : 0) + (paragraph.length >= 32 ? 2 : 0);
      for (const term of keywords) if (lower.includes(term)) score++;
      if (!best || score > best.score) best = { end, score, excerpt: paragraph.slice(0, 32) };
      if (!keywords.size && score === 5) break;
    }
  } catch { return; }
  if (!best) return;
  const line = text.slice(0, best.end).split("\n").length;
  return { line, excerpt: best.excerpt, end: sourceOffset(body, best.end) };
}

function sourceOffset(body: string, offset: number) {
  if (body.includes("\r\n")) {
    for (let i = 0; i < offset; i++) if (body[i] === "\r" && body[i + 1] === "\n") offset++;
  }
  return offset;
}

export const automatic = -2;

export function illustrate(body: string, src: string, alt: string, index: number, subject = alt) {
  const caption = alt.replace(/[\\[\]{}<>\r\n]/g, " ").trim();
  const image = "![" + caption + "](" + src + ")";
  const newline = body.includes("\r\n") ? "\r\n" : "\n";
  if (index === automatic) {
    const anchor = illustrationAnchor(body, subject);
    if (anchor && body.slice(anchor.end).trim()) {
      const after = body.slice(anchor.end);
      return body.slice(0, anchor.end) + newline + newline + image +
        (after.startsWith(newline + newline) ? "" : newline) + after;
    }
  }
  if (index < 0) {
    const gap = !body || body.endsWith(newline + newline) ? "" : body.endsWith(newline) ? newline : newline + newline;
    return body + gap + image + newline;
  }
  const range = placements(body)[index];
  if (!range) throw Error("blog_file_changed");
  // Review offsets use normalized line endings. Preserve the rest of the source.
  const start = sourceOffset(body, range.start);
  return body.slice(0, start) + image + body.slice(start + range.end - range.start);
}

const vectorSpec = "Return only JSON for an original 1600x900 editorial vector illustration. " +
  'Schema {"background":"#rrggbb","layers":[["#rrggbb","M ... Z"]]}. ' +
  "Use 10-24 compact solid SVG paths. Start each with M. Use absolute integer coordinates and six-digit hex colors. " +
  "No text, URLs, markup or commands outside path data. Subject follows:\n";

// Draw a restricted data format. Never feed model markup to the DOM.
export function rasterize(text: string) {
  try { return draw(text); }
  catch { throw Error("blog_image_invalid_drawing"); }
}

function draw(text: string) {
  if (text.length > 64000) throw Error("invalid");
  const plan = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  const color = (value: unknown) => typeof value === "string" && /^#[\da-f]{6}$/i.test(value);
  if (!color(plan.background) || !Array.isArray(plan.layers) || !plan.layers.length || plan.layers.length > 100)
    throw Error("invalid");
  const canvas = document.createElement("canvas");
  canvas.width = 1600;
  canvas.height = 900;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = plan.background;
  ctx.fillRect(0, 0, 1600, 900);
  for (const layer of plan.layers) {
    if (!Array.isArray(layer) || !color(layer[0]) || typeof layer[1] !== "string" ||
        !/^M[MLHVCSQTAZ0-9.,\s-]{3,4096}$/i.test(layer[1])) throw Error("invalid");
    ctx.fillStyle = layer[0];
    ctx.fill(new Path2D(layer[1]));
  }
  return canvas.toDataURL("image/png");
}

export function outgoing(vector: boolean | undefined, prompt: string) {
  return vector ? vectorSpec + prompt : prompt;
}

export async function artModel(model: Pick<BlogWorkspace, "site"|"root"|"invoke">, models?: StudioModels): Promise<ArtModel> {
  if (models) {
    // Optional capability added by Studio. Older hosts support vector plans only.
    const images = models.imageV1;
    const route = await images?.load();
    if (images && route && (route.selection || route.effective)) {
      const { effective, revision } = route;
      if (!effective) return { label: route.selection?.modelId ?? "" };
      return {
        label: [effective.provider === "app-local" ? effective.name : effective.alias, effective.provider + " / " + effective.modelId].filter(Boolean).join(" · "), vector: false,
        async generate(prompt, signal) {
          const result = await images.request({ prompt, signal, confirmed: true, revision, fingerprint: effective.fingerprint });
          signal.throwIfAborted();
          if (result.model.fingerprint !== effective.fingerprint) throw Error("blog_image_changed");
          if (!result.text.startsWith("data:image/png;base64,iVBORw0KGgo")) throw Error("module_model_response_invalid");
          return result.text;
        },
      };
    }
    const { revision, effective } = await models.load();
    if (!effective) return { label: "" };
    return {
      label: [effective.provider === "app-local" ? effective.name : effective.alias, effective.provider + " / " + effective.modelId].filter(Boolean).join(" · "), vector: true,
      async generate(prompt, signal) {
        const result = await models.request({ prompt, signal, confirmed: true, revision, fingerprint: effective.fingerprint });
        signal.throwIfAborted();
        if (result.model.fingerprint !== effective.fingerprint) throw Error("blog_image_changed");
        return rasterize(result.text);
      },
    };
  }
  if (!model.site?.standalone) return { label: "" };
  const scope = { site: model.root, collection: model.site.collection };
  const info = await model.invoke<{ label: string; ready: boolean; desktop?: boolean; vector?: boolean; revision: string }>({ action: "imageModel", ...scope });
  if (!info.ready) return { label: info.label };
  return { label: info.label, desktop: info.desktop, vector: info.vector, async generate(prompt, signal) {
    const data = await model.invoke<string>({ action: "generateImage", ...scope, approved: true,
      confirmationId: info.revision, text: prompt, signal });
    signal.throwIfAborted();
    if (info.vector) return rasterize(data);
    if (!/^data:image\/(?:png|jpeg|webp);base64,[a-zA-Z0-9+/]+=*$/.test(data)) throw Error("invalid");
    return data;
  } };
}

// Use a centred slice, never stretch the source or upscale small artwork.
export function coverFrame(width: number, height: number) {
  const unit = Math.min(width / 7, height / 3);
  if (unit < 1 || !Number.isFinite(unit)) throw Error("invalid");
  const scale = Math.min(240, Math.floor(unit));
  return { x: (width - 7 * unit) / 2, y: (height - 3 * unit) / 2, w: 7 * unit, h: 3 * unit,
    width: 7 * scale, height: 3 * scale };
}

export async function prepareCover(data: string, crop: boolean, title: string) {
  const img = new Image();
  img.src = data;
  await img.decode();
  const w = img.naturalWidth, h = img.naturalHeight;
  const scale = Math.min(1, 1680 / Math.max(w, h));
  const frame = crop ? coverFrame(w, h) : { x: 0, y: 0, w, h, width: Math.round(w * scale), height: Math.round(h * scale) };
  const canvas = document.createElement("canvas");
  canvas.width = frame.width;
  canvas.height = frame.height;
  const context = canvas.getContext("2d");
  if (!context) throw Error("invalid");
  context.drawImage(img, frame.x, frame.y, frame.w, frame.h, 0, 0, canvas.width, canvas.height);
  if (title) paintTitle(context, title, canvas.width, canvas.height);
  const result = canvas.toDataURL("image/png");
  if (!result.startsWith("data:image/png;base64,")) throw Error("invalid");
  return result;
}

// Prefer two phrases over a large title with a short orphan line. Measure
// whole runs so mixed Chinese/Latin text uses the installed font's kerning.
export function paintTitle(ctx: CanvasRenderingContext2D, title: string, width: number, height: number) {
  const tokens = typeof Intl.Segmenter === "function"
    ? Array.from(new Intl.Segmenter("zh", { granularity: "word" }).segment(title), item => item.segment)
    : title.match(/[a-z0-9]+|./giu) ?? [];
  const words: string[] = [];
  for (const token of tokens) {
    if (words.length && (/^[\s，。、：；！？）》”’!?.,:;]+$/.test(token) || /[（《“‘(]$/.test(words.at(-1)!)))
      words[words.length - 1] += token;
    else words.push(token);
  }
  const limit = width * 0.46;
  const max = Math.min(width / 16, height / 5);
  const min = Math.max(10, Math.floor(width / 65));
  const measure = (s: string) => ctx.measureText(s).width;
  let lines: string[] = [], size = 0;
  // Try one or two lines first, allowing a modest reduction before using three.
  for (const count of [1, 2, 3]) {
    for (let px = Math.floor(max); px >= (count < 3 ? Math.max(min, max * 0.72) : min); px--) {
      ctx.font = '700 ' + px + 'px "Microsoft YaHei", "PingFang SC", sans-serif';
      if (measure(title) > limit * count + px) continue;
      const candidate: string[] = [];
      let start = 0;
      for (let n = count; n > 1; n--) {
        const ideal = measure(words.slice(start).join("")) / n;
        let split = start, cost = Infinity;
        for (let i = start + 1; i <= words.length - n + 1; i++) {
          const line = words.slice(start, i).join("");
          const length = measure(line);
          if (length > limit) break;
          const remaining = measure(words.slice(i).join(""));
          if (remaining > limit * (n - 1)) continue;
          const value = Math.abs(length - ideal) - (/[，、：；。！？,;:!?]\s*$/.test(line) ? px : 0);
          if (value < cost) { cost = value; split = i; }
        }
        if (split === start) break;
        candidate.push(words.slice(start, split).join(""));
        start = split;
      }
      const tail = words.slice(start).join("");
      if (tail && candidate.length === count - 1 && measure(tail) <= limit) {
        lines = [...candidate, tail];
        size = px;
        break;
      }
    }
    if (size) break;
  }
  if (!size) throw Error("title_too_long");

  // A light illustration needs dark ink, not a thick dark border around white text.
  const x = width * 0.055;
  const sample = ctx.getImageData?.(x, height * 0.22, limit, height * 0.56).data;
  let light = 0, total = 0;
  if (sample) for (let i = 0; i < sample.length; i += 64) {
    if (sample[i + 3] < 128 || sample[i] * 0.21 + sample[i + 1] * 0.72 + sample[i + 2] * 0.07 > 145) light++;
    total++;
  }
  const darkInk = light >= total / 2;
  ctx.lineJoin = "round";
  ctx.textBaseline = "middle";
  ctx.lineWidth = size * 0.035;
  ctx.strokeStyle = darkInk ? "rgba(255,255,255,0.62)" : "rgba(10,24,48,0.65)";
  ctx.fillStyle = darkInk ? "#142d52" : "#fffaf1";
  lines.forEach((line, i) => {
    const y = height / 2 + (i - (lines.length - 1) / 2) * size * 1.32;
    ctx.strokeText(line, x, y);
    ctx.fillText(line, x, y);
  });
}
