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
  return [target === "cover" ? t("Create a wide editorial cover with a single focal point, no lettering.")
    : t("Illustrate a concrete example from this article, no lettering."),
  article.title, article.description, content.slice(0, 900)].filter(Boolean).join("\n").slice(0, 2000);
}

export function placements(body: string) {
  return reviewImages(body, true).filter(item => item.kind === "Markdown");
}

export function illustrate(body: string, src: string, alt: string, index: number) {
  const caption = alt.replace(/[\\[\]{}<>\r\n]/g, " ").trim();
  const image = "![" + caption + "](" + src + ")";
  const newline = body.includes("\r\n") ? "\r\n" : "\n";
  if (index < 0) {
    const gap = !body || body.endsWith(newline + newline) ? "" : body.endsWith(newline) ? newline : newline + newline;
    return body + gap + image + newline;
  }
  const range = placements(body)[index];
  if (!range) throw Error("blog_file_changed");
  // Review offsets use normalized line endings. Preserve the rest of the source.
  let start = range.start;
  if (body.includes("\r\n")) {
    for (let i = 0; i < start; i++) if (body[i] === "\r" && body[i + 1] === "\n") start++;
  }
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

export async function artModel(model: BlogWorkspace, models?: StudioModels): Promise<ArtModel> {
  if (models) {
    // Optional capability added by Studio. Older hosts support vector plans only.
    const images = (models as StudioModels & { imageV1?: StudioModels }).imageV1;
    const route = await images?.load();
    if (images && route?.selection) {
      const { effective, revision } = route;
      if (!effective) return { label: route.selection.modelId };
      return {
        label: effective.provider + " / " + effective.modelId, vector: false,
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
      label: effective.provider + " / " + effective.modelId, vector: true,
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
