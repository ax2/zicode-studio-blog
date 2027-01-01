import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale, type StudioModels } from "@zicode/studio-sdk";
import { Blog, type Invoke, type Request, type Site } from "./index";
import { parseDraft } from "./WriteDraft";
import { rulesFor } from "./AuthoringSettings";
import { automatic, illustrationAnchor, coverFrame, paintTitle, illustrate, rasterize } from "./article-art";

beforeEach(() => {
  setLocale("en");
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value(this: HTMLDialogElement) { this.open = false; } });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

const asset = "/uploads/" + "a".repeat(64) + ".png";
async function setup(models?: StudioModels, batch = false) {
  const site: Site = {
    homepagePicks: false, changedPaths: [], pendingPush: false, root: "lab", framework: "astro", collection: "src/content/blog", collectionGuard: true,
    imageImport: true, generatedImages: !!models, standalone: !models, paths: ["a.md", "b.md"],
    catalog: { "a.md": { title: "Lake", categories: [], tags: [], pubDate: "2026-03-01" }, "b.md": { title: "River", categories: [], tags: [], pubDate: "2026-01-01" } },
  };
  const files: Record<string, string> = {
    "a.md": "---\ntitle: Lake\nheroImage: /heroes/old.png\npubDate: 2026-03-01\n---\nBlue water",
    "b.md": "---\ntitle: River\npubDate: 2026-01-01\ndraft: true\n---\nBoats",
  };
  const requests: Request[] = [];
  const invoke = (async (request: Request) => {
    requests.push(request);
    switch (request.action) {
      case "list": return site;
      case "read": return files[request.path!];
      case "articleModel": return { label: "Test writer", revision: "writer", ready: true };
      case "generateArticle": return "# A short walk\n\nA useful introduction.\n\n## Getting started\n\nSteps.";
      case "imageModel": return { label: "Test model", revision: "rev", ready: true };
      case "generateImage": return "data:image/png;base64,YQ==";
      case "importImage": return asset;
      case "readGeneratedImage": return "data:image/png;base64,YQ==";
      case "save":
        expect(request.expected).toBe(files[request.path!]);
        files[request.path!] = request.text!;
        return request.text;
      default: throw Error(request.action);
    }
  }) as Invoke;
  const view = render(<Blog invoke={invoke} models={models} />);
  const click = async (name: string) => {
    const el = await view.findByRole("button", { name });
    await waitFor(() => expect(el.hasAttribute("disabled")).toBe(false));
    fireEvent.click(el);
  };
  await click(batch ? "Batch images" : "AI images");
  if (!batch) expect(view.container.querySelector(".studio")?.getAttribute("data-surface")).toBe("editor");
  const panel = within(view.getByRole("dialog"));
  return { view, click, panel, files, requests, invoke };
}

it("reviews four prompts, preserves the current draft and saves only the other selected article", async () => {
  const { view, panel, click, files, requests } = await setup(undefined, true);
  await click("Cover and illustration");
  fireEvent.click(panel.getByRole("checkbox", { name: /River/ }));
  await click("Review prompts");
  expect((await panel.findByLabelText("Prompt 1") as HTMLTextAreaElement).value).toContain("Blue water");
  expect((panel.getByLabelText("Prompt 3") as HTMLTextAreaElement).value).toContain("Boats");
  expect(requests.some(r => r.action === "generateImage")).toBe(false);
  await click("Generate remaining · 4");
  await panel.findByText("Apply selected · 4");
  expect(requests.filter(r => r.action === "generateImage" && r.approved && r.confirmationId === "rev")).toHaveLength(4);
  expect(requests.some(r => r.action === "importImage")).toBe(false);
  await click("Apply selected · 4");
  await waitFor(() => expect(panel.getAllByText("Applied")).toHaveLength(4));
  expect(files["b.md"]).toContain("draft: true");
  expect(files["b.md"]).toContain("![River](" + asset + ")");
  expect(files["a.md"]).not.toContain(asset);
  fireEvent.click(panel.getByRole("button", { name: "Close" }));
  expect((view.getByLabelText("Markdown text") as HTMLTextAreaElement).value).toContain("![Lake](" + asset + ")");
  const opener = view.getByRole("button", { name: "Batch images" });
  expect(document.activeElement).toBe(opener);
  fireEvent.keyDown(opener, { key: "s", ctrlKey: true });
  await waitFor(() => expect(files["a.md"]).toContain("heroImage: " + asset));
});

it("requests PNG output from the dedicated image route and never retries on the text model", async () => {
  const effective = { modelId: "gpt-image-2", provider: "openai-studio", fingerprint: "img", name: "Paint", supportsImages: false };
  const png = "data:image/png;base64,iVBORw0KGgo=";
  const request = vi.fn().mockResolvedValue({ model: effective, text: png });
  const imageV1 = { load: async () => ({ revision: "art", effective, models: [effective], selection: effective }),
    request, select: vi.fn(), openSettings: vi.fn() };
  const models = { imageV1, load: vi.fn(), request: vi.fn(), select: vi.fn(), openSettings: vi.fn() };
  const { panel, click } = await setup(models);
  fireEvent.click(panel.getByRole("checkbox", { name: /Write my own/ }));
  await click("Review prompts");
  fireEvent.change(await panel.findByLabelText("Prompt 1"), { target: { value: "Lake at dawn" } });
  await click("Generate this image");
  await panel.findByText("Regenerate");
  expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    prompt: expect.stringMatching(/21:9[\s\S]+Lake at dawn$/), confirmed: true, fingerprint: "img", revision: "art",
  }));
  request.mockRejectedValueOnce(Error("module_model_provider_rejected"));
  await click("Regenerate");
  await panel.findByRole("alert");
  expect(models.load).not.toHaveBeenCalled();
  expect(models.request).not.toHaveBeenCalled();
});

it("uses the pinned Studio model for manual art without sending article text", async () => {
  const effective = { modelId: "ink", provider: "lab", fingerprint: "f", name: "Ink", supportsImages: false };
  const request = vi.fn().mockRejectedValueOnce(Error("no credit")).mockResolvedValue({
    model: effective, text: JSON.stringify({ background: "#334455", layers: [["#123456", "M0 0 L40 40 Z"]] }),
  });
  const { view, panel, click, requests } = await setup({ load: async () => ({ revision: "one", effective,
    models: [effective], selection: null }), request, select: vi.fn(), openSettings: vi.fn() });
  vi.stubGlobal("Path2D", class {});
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ fillRect: vi.fn(), fill: vi.fn() } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,YQ==");
  fireEvent.click(panel.getByRole("checkbox", { name: /Write my own/ }));
  await click("Review prompts");
  const prompt = await panel.findByLabelText("Prompt 1") as HTMLTextAreaElement;
  expect(prompt.value).toBe("");
  fireEvent.change(prompt, { target: { value: "Moonrise" } });
  await click("Generate this image");
  await panel.findByRole("alert");
  fireEvent.click(panel.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(panel.queryByRole("alert")).toBeNull());
  expect((panel.getByLabelText("Prompt 1") as HTMLTextAreaElement).value).toBe("Moonrise");
  expect(request).toHaveBeenCalledTimes(1);
  await click("Generate this image");
  await panel.findByText("Regenerate");
  expect(request.mock.calls[0][0]).toMatchObject({ confirmed: true, fingerprint: "f", revision: "one" });
  expect(request.mock.calls[0][0].prompt).toContain("Moonrise");
  expect(request.mock.calls[0][0].prompt).not.toMatch(/Blue water|Lake/);
  expect(requests.some(r => r.action === "importImage" || r.action === "save")).toBe(false);
  await click("Apply selected · 1");
  await panel.findByText("Applied");
  await waitFor(() => expect(requests).toContainEqual({ action: "readGeneratedImage", site: "lab", collection: "src/content/blog", path: asset }));
  fireEvent.click(panel.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(view.container.querySelector('img[src="data:image/png;base64,YQ=="]')).toBeTruthy());
  expect(view.queryByText("Select public for image previews")).toBeNull();
  await click("Markdown preview");
  expect(view.queryByText("Select public for image previews")).toBeNull();
  await click("Markdown preview");
  fireEvent.change(view.getByLabelText("Markdown text"), { target: { value: "![Missing](/images/missing.png)" } });
  await view.findByText("Select public for image previews");
  fireEvent.change(view.getByLabelText("Markdown text"), { target: { value: "![Remote](https://example.invalid/a.png)" } });
  await waitFor(() => expect(view.queryByText("Select public for image previews")).toBeNull());
});

it.each([
  ["blog_module_model_access_denied", "The API key cannot access this model. Check the model ID and key permissions in Tencent Cloud (403002)."],
  ["blog_image_denied", "Desktop approval declined. Queue stopped."],
  ["blog_module_model_output_truncated", "The drawing was cut off. Try a simpler composition."],
  ["module_model_request_timeout", "The model timed out. Check the connection before retrying."],
  ["blog_image_invalid_drawing", "The model returned invalid drawing data. Try a simpler prompt."],
])("stops the batch with a specific message for %s", async (code, message) => {
  const effective = { modelId: "ink", provider: "lab", fingerprint: "f", name: "Ink", supportsImages: false };
  const request = vi.fn().mockRejectedValue(Error(code));
  const { click, panel } = await setup({ load: async () => ({ revision: "one", effective,
    models: [effective], selection: null }), request, select: vi.fn(), openSettings: vi.fn() });
  await click("Cover and illustration");
  await click("Review prompts");
  await click("Generate remaining · 2");
  await panel.findByText(message);
  expect(request).toHaveBeenCalledTimes(1);
});

it("rejects stale batch articles before importing or saving their images", async () => {
  const { panel, click, files, requests } = await setup(undefined, true);
  fireEvent.click(panel.getByRole("checkbox", { name: /Lake/ }));
  fireEvent.click(panel.getByRole("checkbox", { name: /River/ }));
  await click("Review prompts");
  await click("Generate this image");
  await panel.findByText("Regenerate");
  files["b.md"] += "External update";
  await click("Apply selected · 1");
  await panel.findByRole("alert");
  expect(requests.some(r => r.action === "importImage" || r.action === "save")).toBe(false);
});

it("replaces an existing illustration without touching code examples or executing markup", () => {
  expect(illustrate("`![x](y)`\n![Lake](old.png)", asset, "Lake", 0)).toBe("`![x](y)`\n![Lake](" + asset + ")");
  expect(illustrate("Line  \r\n![old](old)\r\n", asset, "Lake", 0)).toBe("Line  \r\n![Lake](" + asset + ")\r\n");
  expect(illustrate("Line  \r\n", asset, "Lake", -1)).toBe("Line  \r\n\r\n![Lake](" + asset + ")\r\n");
  expect(() => rasterize("<script>bad()</script>")).toThrow();
});

it("stops the rest of a batch when the desktop view is destroyed", async () => {
  const effective = { modelId: "ink", provider: "lab", fingerprint: "f", name: "Ink", supportsImages: false };
  const request = vi.fn(({ signal }: { signal?: AbortSignal }) => new Promise<never>((_, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  const { view, panel, click, requests } = await setup({ load: async () => ({ revision: "one", effective,
    models: [effective], selection: null }), request, select: vi.fn(), openSettings: vi.fn() }, true);
  fireEvent.click(panel.getByRole("checkbox", { name: /River/ }));
  await click("Review prompts");
  await click("Generate remaining · 2");
  expect(request).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(request.mock.calls[0][0].signal?.aborted).toBe(true);
  expect(requests.some(r => r.action === "importImage" || r.action === "save")).toBe(false);
});

it("keeps rules site-local, excludes other posts and sends only the selected image instructions", async () => {
  const { view, panel, click, requests } = await setup();
  expect(panel.queryByRole("searchbox")).toBeNull();
  expect(panel.queryByText(/River/)).toBeNull();
  await click("Close");
  await click("Settings");
  const rules = within(view.getByRole("region", { name: "Writing and image rules" }));
  fireEvent.click(rules.getByRole("button", { name: "Blog cover" }));
  fireEvent.change(rules.getByRole("textbox"), { target: { value: "Indigo only" } });
  fireEvent.click(rules.getByRole("button", { name: "Body illustration" }));
  fireEvent.change(rules.getByRole("textbox"), { target: { value: "Orange only" } });
  expect(rulesFor("different").cover).not.toContain("Indigo");
  await click("Back to editor");
  await click("AI images");
  await click("Cover and illustration");
  await click("Review prompts");
  await click("Generate remaining · 2");
  await view.findByText("Apply selected · 2");
  const prompts = requests.filter(r => r.action === "generateImage").map(r => r.text);
  expect(prompts[0]).toMatch(/^Indigo only/);
  expect(prompts[1]).toMatch(/^Orange only/);
  expect(prompts.join("")).not.toMatch(/Boats/);
});

it("uses reviewed goal, ideas and local writing rules without reading other posts or saving", async () => {
  const { view, click, requests } = await setup();
  await click("Close");
  await click("Settings");
  const rules = within(view.getByRole("region", { name: "Writing and image rules" }));
  fireEvent.change(rules.getByRole("textbox"), { target: { value: "Keep it short" } });
  await click("Back to editor");
  await click("New article");
  await click("AI writing");
  const modal = within(view.getByRole("dialog"));
  fireEvent.change(modal.getByLabelText("Writing goal"), { target: { value: "Learn to walk" } });
  fireEvent.change(modal.getByLabelText("Ideas and material"), { target: { value: "Bring boots" } });
  expect(requests.some(r => r.action === "generateArticle")).toBe(false);
  await click("Generate draft");
  await modal.findByText("Getting started");
  const request = requests.find(r => r.action === "generateArticle");
  expect(request).toMatchObject({ approved: true, confirmationId: "writer", site: "lab" });
  expect(request?.text).toMatch(/Keep it short[\s\S]+Learn to walk[\s\S]+Bring boots/);
  expect(request?.text).not.toMatch(/Blue water|Boats/);
  expect((view.getByLabelText("Title") as HTMLInputElement).value).toBe("");
  await click("Use draft");
  expect((view.getByLabelText("Title") as HTMLInputElement).value).toBe("A short walk");
  expect((view.getByLabelText("Article slug") as HTMLInputElement).value).toBe("a-short-walk");
  expect((view.getByLabelText("Markdown text") as HTMLTextAreaElement).value).toContain("## Getting started");
  expect(requests.some(r => r.action === "save")).toBe(false);
});

it("ignores a late writing model lookup after the host changes the active model service", async () => {
  const state = (id: string) => {
    const effective = { provider: "studio", modelId: id, name: id, fingerprint: id, supportsImages: false };
    return { revision: id, effective, models: [effective], selection: null };
  };
  let resolveOld!: (value: ReturnType<typeof state>) => void;
  const old = new Promise<ReturnType<typeof state>>(resolve => { resolveOld = resolve; });
  const before = { load: vi.fn().mockResolvedValueOnce(state("art")).mockReturnValue(old),
    request: vi.fn(), select: vi.fn(), openSettings: vi.fn() };
  const { view, click, invoke } = await setup(before);
  await click("Close");
  await click("New article");
  await click("AI writing");
  expect(before.load).toHaveBeenCalledTimes(2);
  fireEvent.change(view.getByLabelText("Writing goal"), { target: { value: "Mountain routes" } });
  const current = state("active");
  const request = vi.fn().mockResolvedValue({ model: current.effective, text: "# Trail\n\nWalk uphill" });
  view.rerender(<Blog invoke={invoke} models={{ ...before, request, load: async () => current }} />);
  await view.findByText("studio / active");
  await act(async () => { resolveOld(state("retired")); });
  expect(view.queryByText("studio / retired")).toBeNull();
  await click("Generate draft");
  expect(before.request).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ revision: "active", fingerprint: "active" }));
});

it("pins the embedded text model and keeps the notes after a mismatched response", async () => {
  const effective = { modelId: "ink", provider: "lab", fingerprint: "f", name: "Ink", supportsImages: false };
  const request = vi.fn().mockResolvedValueOnce({ model: { fingerprint: "changed" }, text: "# Stop\n\nWrong" })
    .mockResolvedValueOnce({ model: effective, text: "# Go\n\nGood" });
  const { view, click } = await setup({ load: async () => ({ revision: "one", effective,
    models: [effective], selection: null }), request, select: vi.fn(), openSettings: vi.fn() });
  await click("Close");
  await click("New article");
  await click("AI writing");
  fireEvent.change(view.getByLabelText("Writing goal"), { target: { value: "Safe hiking" } });
  await click("Generate draft");
  await view.findByRole("alert");
  expect((view.getByLabelText("Writing goal") as HTMLInputElement).value).toBe("Safe hiking");
  expect(request.mock.calls[0][0]).toMatchObject({ confirmed: true, fingerprint: "f", revision: "one" });
  await click("Generate draft");
  await click("Use draft");
  expect((view.getByLabelText("Title") as HTMLInputElement).value).toBe("Go");
});

it("selects only the second repeated image in Milkdown and keeps the original draft intact until apply", async () => {
  const { view, click, requests } = await setup();
  await click("Close");
  const body = "![same](/images/a.png)\n\nBetween\n\n![same](/images/a.png)";
  fireEvent.change(view.getByLabelText("Markdown text"), { target: { value: body } });
  await click("Visual editor");
  await view.findByRole("textbox", { name: "Visual editor" }, { timeout: 4500 });
  await waitFor(() => expect(view.container.querySelectorAll(".inline-photo")).toHaveLength(2));
  const photos = await view.findAllByRole("button", { name: "Replace article image · same" });
  expect(photos[1].tabIndex).toBe(0);
  fireEvent.keyDown(photos[1], { key: "Enter" });
  expect(await view.findByText("Replace Markdown image at line 5")).toBeTruthy();
  await click("Close");
  fireEvent.click(photos[1]);
  const dialog = within(await view.findByRole("dialog"));
  expect(dialog.queryByRole("searchbox")).toBeNull();
  expect(dialog.getByText("Replace Markdown image at line 5")).toBeTruthy();
  await click("Generate this image");
  await dialog.findByText("Regenerate");
  expect(requests.some(r => r.action === "importImage")).toBe(false);
  await click("Apply selected · 1");
  await dialog.findByText("Applied");
  await click("Close");
  await click("Markdown source");
  expect((view.getByLabelText("Markdown text") as HTMLTextAreaElement).value)
    .toBe("![same](/images/a.png)\n\nBetween\n\n![same](" + asset + ")");
  expect(requests.some(r => r.action === "save")).toBe(false);
});

it("crops a landscape cover locally, previews the chosen version and never charges for toggling", async () => {
  expect(coverFrame(1680, 720)).toEqual({ x: 0, y: 0, w: 1680, h: 720, width: 1680, height: 720 });
  expect(coverFrame(3360, 2160)).toEqual({ x: 0, y: 360, w: 3360, h: 1440, width: 1680, height: 720 });
  expect(coverFrame(1536, 1024)).toMatchObject({ width: 1533, height: 657 });
  const drawImage = vi.fn(), fillText = vi.fn();
  vi.stubGlobal("Image", class { naturalWidth = 1680; naturalHeight = 900; decode() { return Promise.resolve(); } });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage, fillText, strokeText: vi.fn(), measureText: () => ({ width: 100 }) } as unknown as CanvasRenderingContext2D);
  const cropped = "data:image/png;base64,Yg==";
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(cropped);
  const { click, panel, requests } = await setup();
  await click("Review prompts");
  await click("Generate this image");
  const toggle = await panel.findByLabelText(/Crop cover to 21:9/);
  expect(fillText).toHaveBeenCalledWith("Lake", expect.any(Number), expect.any(Number));
  expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 90, 1680, 720, 0, 0, 1680, 720);
  expect(panel.getByRole("img").getAttribute("src")).toBe(cropped);
  fireEvent.click(toggle);
  expect(panel.getByRole("img").getAttribute("src")).toBe("data:image/png;base64,YQ==");
  fireEvent.click(toggle);
  await click("Apply selected · 1");
  await panel.findByText("Applied");
  expect(requests.filter(r => r.action === "generateImage")).toHaveLength(1);
  expect(requests.find(r => r.action === "importImage")?.text).toBe(cropped);
});

it("rejects hidden markup and model-supplied images but preserves literal code", () => {
  for (const invalid of ["no title", "# Title\n\n---\nslug: bad", "# Title\n\n<script>bad()</script>", "# Title\n\n![x](https://example.invalid/a.png)"])
    expect(() => parseDraft(invalid)).toThrow();
  expect(parseDraft("# Title\n\nFirst paragraph.\n\n~~~html\n<div>\n~~~").description).toBe("First paragraph.");
});

it("keeps a Chinese word and its closing punctuation together in the local title", () => {
  const lines: string[] = [];
  paintTitle({
    measureText: (s: string) => ({ width: Array.from(s).length * 100 }),
    strokeText: vi.fn(), fillText: (s: string) => lines.push(s),
  } as unknown as CanvasRenderingContext2D, "本机程序如何运行程序？", 1680, 720);
  expect(lines.join("")).toBe("本机程序如何运行程序？");
  expect(lines.at(-1)).toContain("程序？");
});

it.each([0, 255])("balances title phrases with a fine contrasting outline on background %i", value => {
  const lines: string[] = [];
  const ctx = {
    font: "", strokeText: vi.fn(), fillText: (s: string) => lines.push(s),
    getImageData: () => ({ data: [value, value, value, 255] }),
    measureText(s: string) { return { width: Array.from(s).length * Number(this.font.match(/(\d+)px/)![1]) }; },
  };
  const canvas = ctx as unknown as CanvasRenderingContext2D;
  paintTitle(canvas, "只改一篇博客，为什么要重建整站？", 1533, 657);
  expect(lines).toEqual(["只改一篇博客，", "为什么要重建整站？"]);
  expect(canvas.lineWidth).toBeLessThan(3);
  expect(canvas.fillStyle).toBe(value ? "#142d52" : "#fffaf1");
});

it("matches a whole paragraph, leaving notes, tables, fenced examples and CRLF intact", () => {
  const body = [
    '<div role="note">', "", "搜索索引与 RSS", "", "</div>", "", "## 实践", "",
    "~~~", "搜索索引与 RSS", "~~~", "", "|搜索索引|RSS|", "|---|---|", "",
    "这次只修改正文，", "同时更新搜索索引与 RSS。", "", "其他页面复用。",
  ].join("\r\n");
  expect(illustrationAnchor(body, "搜索索引与 RSS")?.line).toBe(17);
  expect(illustrate(body, asset, "搜索索引与 RSS", automatic))
    .toBe(body.replace("其他页面复用。", "![搜索索引与 RSS](" + asset + ")\r\n\r\n其他页面复用。"));
  expect(illustrate("", asset, "Empty", automatic)).toBe("![Empty](" + asset + ")\n");
  expect(illustrationAnchor("> Quote\n\n- List\n\n![Only](/images/x.png)", "Quote")).toBeUndefined();
});

it("previews automatic placement, supports manual append and uses the edited description", async () => {
  const { click, view } = await setup();
  await click("Close");
  const input = view.getByLabelText("Markdown text");
  fireEvent.change(input, { target: { value: "Intro\n\n## Water\n\nLake waves\n\nRiver delta\n\nEnd" } });
  await click("AI images");
  await click("Body illustration");
  await click("Review prompts");
  const dialog = within(view.getByRole("dialog"));
  const picker = await dialog.findByLabelText("Illustration position") as HTMLSelectElement;
  expect(picker.selectedOptions[0].textContent).toContain("Lake waves");
  fireEvent.change(picker, { target: { value: "-1" } });
  expect(picker.selectedOptions[0].textContent).toBe("Append to article");
  fireEvent.change(picker, { target: { value: String(automatic) } });
  fireEvent.change(dialog.getByLabelText("Image description"), { target: { value: "River delta" } });
  expect(picker.selectedOptions[0].textContent).toContain("River delta");
  await click("Generate this image");
  await click("Apply selected · 1");
  await dialog.findByText("Applied");
  await click("Close");
  expect((input as HTMLTextAreaElement).value).toContain("River delta\n\n![River delta](" + asset + ")\n\nEnd");
});

it("prefers explanatory prose over the summary and skips a paragraph already illustrated", () => {
  const intro = "The introduction is long enough to fill a full paragraph.";
  const first = "A change to a single post also affects the search index.";
  const second = "A new category affects both the old and the new archives.";
  const article = [intro, "## Building", "Three cases.", first, second].join("\n\n");
  expect(illustrationAnchor(article, "")?.line).toBe(7);
  const updated = illustrate(article, asset, "Index", automatic, "");
  expect(illustrationAnchor(updated, "")?.line).toBe(11);
});
