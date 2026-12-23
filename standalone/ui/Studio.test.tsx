import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { setLocale } from "@zicode/studio-sdk";
import type { Invoke, Request, Site } from "../../src";
import { LocalSiteBuild } from "../../src/LocalSiteBuild";
import { readArticle } from "../../src/article";
import { Studio } from "./Studio";

beforeEach(() => {
  document.documentElement.lang = "en";
  setLocale("en");
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true, value(this: HTMLDialogElement) { this.open = true; },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("selects a cover, inserts a local image and saves a recovered article in the correct site", async () => {
  let source = "---\ntitle: Lantern\npubDate: 2026-01-01\nslug: lantern\n---\nA note\n";
  const site: Site = {
    root: "test-journal", name: "Journal", framework: "astro", paths: ["lantern.md"],
    catalog: { "lantern.md": { title: "Lantern", categories: [], tags: [] } },
    homepagePicks: false, changedPaths: [], pendingPush: false, gitAvailable: false,
    collection: "src/content/blog", collectionGuard: true, standalone: true, imageImport: true,
  };
  const history: Request[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body));
    history.push(request);
    const data = (() => {
      if (request.action === "list") return site;
      if (request.action === "read") return source;
      if (request.action === "imageUsage") return {
        used: { "public/images/hill.png": ["src/content/blog/other.md:3"] },
        unused: ["public/images/lamp.png", "public/../unrelated.png"], review: [],
      };
      if (request.action === "save") return source = request.text;
      throw Error("Unexpected " + request.action);
    })();
    return new Response(JSON.stringify({ data }));
  }));
  const view = render(<Studio />);
  const body = await view.findByLabelText("Markdown text") as HTMLTextAreaElement;
  await waitFor(() => expect(body.disabled).toBe(false));
  fireEvent.click(view.getByText("Properties"));
  fireEvent.click(view.getByText("Add cover"));
  const choice = await view.findByRole("dialog", { name: "Choose a cover" });
  expect(within(choice).queryByText("unrelated.png")).toBeNull();
  fireEvent.click(await within(choice).findByText("hill.png"));
  fireEvent.click(within(choice).getByText("Use as cover"));
  await waitFor(() => expect(view.container.querySelector(".cover img")?.getAttribute("src")).toContain("hill.png"));
  body.setSelectionRange(body.value.length, body.value.length);
  fireEvent.click(view.getByRole("button", { name: "Insert image" }));
  const picker = await view.findByRole("dialog", { name: "Insert image" });
  fireEvent.click(await within(picker).findByText("lamp.png"));
  fireEvent.change(within(picker).getByLabelText("Alt text"), { target: { value: "Lamp on a desk" } });
  fireEvent.click(within(picker).getByText("Insert into article"));
  await waitFor(() => expect(body.value).toContain("![Lamp on a desk](/images/lamp.png)"));
  expect(history.some(request => request.action === "save")).toBe(false);
  await waitFor(() => expect(Object.values(localStorage).some(value => String(value).includes("/images/hill.png"))).toBe(true));
  view.unmount();
  const next = render(<Studio />);
  fireEvent.click(await next.findByText("Restore local copy"));
  expect((await next.findByLabelText("Markdown text") as HTMLTextAreaElement).value).toContain("Lamp on a desk");
  fireEvent.click(next.getByText("Preview"));
  expect((await next.findByAltText("Lamp on a desk")).getAttribute("src")).toContain("/__studio/image?");
  fireEvent.click(next.getByRole("button", { name: "Edit" }));
  fireEvent.keyDown(document, { key: "s", ctrlKey: true });
  await waitFor(() => expect(source).toContain("heroImage: /images/hill.png"));
  expect(readArticle(source, "lantern.md").article.body).toContain("/images/lamp.png");
  const writes = history.filter(request => request.action === "save");
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ site: site.root, collection: site.collection, path: "lantern.md" });
});

it("requires fresh trust for each direct Astro build review", async () => {
  const calls = vi.fn(async (request: Request) => {
    if (request.action === "astroBuildStatus") return { state: "idle" };
    if (request.action === "prepareAstroBuild") return {
      id: "review", engine: "Astro", executable: "bun.exe", source: "site", configName: "astro.config.mjs",
      files: ["src/pages/index.astro"], dependencies: { direct: true, files: 20, root: "modules" },
    };
    if (request.action === "discardAstroBuild") return true;
    if (request.action === "startAstroBuild") return { state: "completed", buildId: "saved" };
    throw Error("Unexpected " + request.action);
  });
  const view = render(<LocalSiteBuild site="sample" framework="astro" dirty={false} disabled={false}
    fixedTool invoke={calls as Invoke} onBuild={vi.fn()} run={async work => { await work(); }} />);
  for (const cancel of [true, false]) {
    fireEvent.click(await view.findByText("Review and build site"));
    expect(view.getByText("Checking site files and build tools…")).toBeTruthy();
    const confirm = await view.findByText("Confirm local build") as HTMLButtonElement;
    expect(view.queryByText("Checking site files and build tools…")).toBeNull();
    expect(confirm.disabled).toBe(true);
    fireEvent.click(view.getByRole("checkbox", { name: /I trust this site/ }));
    expect(confirm.disabled).toBe(false);
    fireEvent.click(cancel ? view.getByText("Cancel build review") : confirm);
  }
  await waitFor(() => expect(calls).toHaveBeenCalledWith({
    action: "startAstroBuild", site: "sample", confirmationId: "review", confirmDirect: true,
  }));
});
