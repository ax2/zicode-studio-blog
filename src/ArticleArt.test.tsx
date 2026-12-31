import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale, type StudioModels } from "@zicode/studio-sdk";
import { Blog, type Invoke, type Request, type Site } from "./index";
import { illustrate, rasterize } from "./article-art";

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
async function setup(models?: StudioModels) {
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
      case "imageModel": return { label: "Test model", revision: "rev", ready: true };
      case "generateImage": return "data:image/png;base64,YQ==";
      case "importImage": return asset;
      case "readGeneratedImage": return "data:image/png;base64,YQ==";
      case "save":
        expect(request.expected).toBe(files[request.path!]);
        return files[request.path!] = request.text!;
      default: throw Error(request.action);
    }
  }) as Invoke;
  const view = render(<Blog invoke={invoke} models={models} />);
  const click = async (name: string) => {
    const el = await view.findByRole("button", { name });
    await waitFor(() => expect(el.hasAttribute("disabled")).toBe(false));
    fireEvent.click(el);
  };
  await click("AI images");
  expect(view.container.querySelector(".studio")?.getAttribute("data-surface")).toBe("editor");
  const panel = within(view.getByRole("dialog"));
  return { view, click, panel, files, requests };
}

it("reviews four prompts, preserves the current draft and saves only the other selected article", async () => {
  const { view, panel, click, files, requests } = await setup();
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
  const opener = view.getByRole("button", { name: "AI images" });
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
    prompt: "Lake at dawn", confirmed: true, fingerprint: "img", revision: "art",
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
  const { panel, click, files, requests } = await setup();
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
    models: [effective], selection: null }), request, select: vi.fn(), openSettings: vi.fn() });
  fireEvent.click(panel.getByRole("checkbox", { name: /River/ }));
  await click("Review prompts");
  await click("Generate remaining · 2");
  expect(request).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(request.mock.calls[0][0].signal?.aborted).toBe(true);
  expect(requests.some(r => r.action === "importImage" || r.action === "save")).toBe(false);
});
