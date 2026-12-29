import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@zicode/studio-sdk";
import { Blog, type Invoke, type Site } from "./index";
import { LocalSitePublish } from "./LocalSitePublish";

afterEach(cleanup);

const firstSite: Site = {
  root: "C:/fixture/site-a", paths: [], framework: "hugo", collection: "content/posts",
  gitAvailable: true, changedPaths: [], pendingPush: false, homepagePicks: false, localPublishing: true,
  defaultHomepage: { path: "public/index.html", status: "found" },
};

it.each([
  ["folder", { root: "C:/fixture/site-b" }],
  ["collection", { collection: "content/blog" }],
  ["framework", { framework: "astro", collection: "src/content/blog" }],
] as const)("retires the local publication panel and build when choosing a new %s", async (_kind, change) => {
  setLocale("en");
  let selected = firstSite;
  const invoke = vi.fn(async request => {
    switch (request.action) {
      case "list": return selected;
      case "choose":
        selected = { ...firstSite, ...change, paths: ["new.md"] };
        return selected;
      case "listLocalPublications": return [];
      case "astroBuildStatus":
      case "hugoBuildStatus":
        if (selected !== firstSite) throw Error("Status unavailable");
        return { state: "completed", buildId: "old-build" };
      case "prepareLocalPublish":
        return { source: "original-output", destination: "original-destination",
          confirmationId: "original-confirmation", files: ["a.html"], totalBytes: 1 };
      default: throw Error("Unexpected action " + request.action);
    }
  });
  const view = render(<Blog invoke={invoke as Invoke} />);
  await view.findByTitle(firstSite.root!);
  fireEvent.click(await view.findByRole("button", { name: "Publishing" }));
  fireEvent.click(view.getByText("Export to a folder and recheck past exports"));
  fireEvent.click(await view.findByText("Publish this build to a folder"));
  await view.findByText("Confirm local publication");
  fireEvent.click(view.getByRole("button", { name: "Choose blog folder" }));
  await view.findByText("new.md");
  expect(view.queryAllByText("Site details")).toHaveLength(1);
  expect(view.queryByText("original-destination")).toBeNull();
  expect(view.queryByText("Confirm local publication")).toBeNull();
  expect(view.queryByText("Publish this build to a folder")).toBeNull();
  expect(view.queryByText("Build ready for local publication")).toBeNull();
  await view.findByText("Could not refresh the site build status.");
  expect(invoke.mock.calls.filter(([r]) => r.action.endsWith("BuildStatus"))).toHaveLength(2);
  expect(invoke.mock.calls.filter(([r]) => r.action === "confirmLocalPublish")).toHaveLength(0);
});

it("keeps the current preview on picker cancellation but drops late replies after a collection switch", async () => {
  setLocale("en");
  let choose = 0;
  let complete!: (value: unknown) => void;
  const pending = new Promise(resolve => { complete = resolve; });
  const preview = "http://127.0.0.1:9876/";
  const invoke = vi.fn(async request => {
    switch (request.action) {
      case "list": return firstSite;
      case "choose": return ++choose === 1 ? null : { ...firstSite, collection: "content/post", paths: ["new.md"] };
      case "listLocalPublications": return [];
      case "hugoBuildStatus": return choose === 0 ? pending : { state: "idle" };
      case "openBlogSitePreview": return preview;
      case "closeBlogSitePreview": return null;
      default: throw Error("Unexpected action " + request.action);
    }
  });
  const view = render(<Blog invoke={invoke as Invoke} />);
  await view.findByTitle(firstSite.root!);
  fireEvent.click(await view.findByRole("button", { name: "Publishing" }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith({ action: "hugoBuildStatus", site: firstSite.root }));
  fireEvent.click(view.getByText("Site preview"));
  await view.findByText("Close site preview");
  const picker = view.getByRole("button", { name: "Choose blog folder" }) as HTMLButtonElement;
  fireEvent.click(picker);
  await waitFor(() => expect(picker.disabled).toBe(false));
  expect(view.getByText("Close site preview")).toBeTruthy();
  fireEvent.click(picker);
  await view.findByText("new.md");
  await act(async () => complete({ state: "completed", buildId: "stale" }));
  expect(invoke).toHaveBeenCalledWith({ action: "closeBlogSitePreview", text: preview });
  expect(view.queryByText("Close site preview")).toBeNull();
  expect(view.queryByText("Publish this build to a folder")).toBeNull();
});

it("ignores an initial status reply that arrives after the user completed a newer build", async () => {
  setLocale("en");
  let complete!: (value: unknown) => void;
  const initial = new Promise(resolve => { complete = resolve; });
  const invoke = vi.fn(async request => {
    switch (request.action) {
      case "list": return firstSite;
      case "listLocalPublications": return [];
      case "hugoBuildStatus": return initial;
      case "prepareHugoBuild":
        return { id: "review", engine: "Hugo", executable: "fixture", source: firstSite.root,
          configName: "hugo.toml", files: [] };
      case "startHugoBuild": return { state: "completed", buildId: "fresh" };
      case "prepareLocalPublish": return null;
      default: throw Error("Unexpected action " + request.action);
    }
  });
  const view = render(<Blog invoke={invoke as Invoke} />);
  await view.findByTitle(firstSite.root!);
  fireEvent.click(await view.findByRole("button", { name: "Publishing" }));
  fireEvent.click(view.getByText("Export to a folder and recheck past exports"));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith({ action: "hugoBuildStatus", site: firstSite.root }));
  fireEvent.click(view.getByText("Choose Hugo and review build"));
  fireEvent.click(await view.findByText("Confirm local build"));
  await view.findByText("Publish this build to a folder");
  await act(async () => complete({ state: "completed", buildId: "older" }));
  fireEvent.click(view.getByText("Publish this build to a folder"));
  expect(invoke).toHaveBeenCalledWith({ action: "prepareLocalPublish", site: firstSite.root, buildId: "fresh" });
});

it.each([
  ["Publish this build to a folder", false],
  ["Publish this build to a folder", true],
  ["Publish built site to a folder", false],
  ["Publish built site to a folder", true],
] as const)("retires %s after an article save (listing failed: %s)", async (button, failList) => {
  setLocale("en");
  let saved = false;
  let attempt = 0;
  const invoke = vi.fn(async request => {
    switch (request.action) {
      case "list":
        if (saved && failList) throw Error("blog_read_failed");
        return { ...firstSite, collectionGuard: true, paths: ["post.md"] };
      case "read": return "---\ntitle: Old\n---\nOriginal";
      case "save":
        saved = true;
        return request.text;
      case "listLocalPublications": return [];
      case "hugoBuildStatus": return { state: "completed", buildId: "unchanged" };
      case "prepareLocalPublish":
        attempt++;
        return {
          source: "public", destination: "output", confirmationId: "review-" + attempt,
          files: ["index.html"], totalBytes: 10,
        };
      case "cancelLocalPublish": return null;
      case "confirmLocalPublish": return { verified: true, destination: "output", files: 1 };
      default: throw Error("Unexpected operation " + request.action);
    }
  });
  const view = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await view.findByText("post.md"));
  const title = await view.findByLabelText("Title");
  fireEvent.click(await view.findByRole("button", { name: "Publishing" }));
  fireEvent.click(view.getByText("Export to a folder and recheck past exports"));
  fireEvent.click(await view.findByText(button));
  const confirm = await view.findByText("Confirm local publication") as HTMLButtonElement;
  fireEvent.click(await view.findByRole("button", { name: "Back to editor" }));
  fireEvent.change(title, { target: { value: "Latest" } });
  expect(confirm.disabled).toBe(true);
  fireEvent.click(view.getByText("Save article"));
  await view.findByText(failList ? /Article saved locally · The article could not be read/ : "Article saved locally");
  fireEvent.click(await view.findByRole("button", { name: "Publishing" }));
  expect(confirm.disabled).toBe(true);
  expect(view.getByRole("alert").textContent).toContain("The article or site changed");
  fireEvent.click(confirm);
  expect(invoke.mock.calls.some(([r]) => r.action === "confirmLocalPublish")).toBe(false);
  fireEvent.click(view.getByText("Cancel"));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith({
    action: "cancelLocalPublish", site: firstSite.root, confirmationId: "review-1",
  }));
  fireEvent.click(await view.findByText(button));
  fireEvent.click(await view.findByText("Confirm local publication"));
  await view.findByText(/Published and verified locally/);
  expect(invoke.mock.calls.filter(([r]) => r.action === "confirmLocalPublish")).toEqual([
    [{ action: "confirmLocalPublish", site: firstSite.root, confirmationId: "review-2" }],
  ]);
});

it("requires a new review if the selected build is replaced before confirmation", async () => {
  setLocale("en");
  const invoke = vi.fn(async request => {
    switch (request.action) {
      case "listLocalPublications": return [];
      case "prepareLocalPublish": return {
        source: request.buildId, destination: "chosen-folder", confirmationId: "review-" + request.buildId,
        files: ["index.html"], totalBytes: 10,
      };
      case "cancelLocalPublish": return null;
      case "confirmLocalPublish": return { verified: true, destination: "chosen-folder", files: 1 };
      default: throw Error("Unexpected operation");
    }
  });
  const panel = (buildId: string) => (
    <LocalSitePublish site={firstSite.root!} buildId={buildId} revision={0} disabled={false} dirty={false}
      invoke={invoke as Invoke} run={action => action()} />
  );
  const view = render(panel("old"));
  fireEvent.click(view.getByText("Publish this build to a folder"));
  await view.findByText("old");
  view.rerender(panel("new"));
  const confirm = view.getByText("Confirm local publication") as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  expect(view.getByRole("alert").textContent).toContain("The selected build changed");
  fireEvent.click(confirm);
  expect(invoke.mock.calls.some(([r]) => r.action === "confirmLocalPublish")).toBe(false);
  fireEvent.click(view.getByText("Cancel"));
  expect(invoke).toHaveBeenCalledWith({ action: "cancelLocalPublish", site: firstSite.root, confirmationId: "review-old" });
  fireEvent.click(view.getByText("Publish this build to a folder"));
  await view.findByText("new");
  fireEvent.click(view.getByText("Confirm local publication"));
  await view.findByText(/Published and verified locally/);
  expect(invoke).toHaveBeenCalledWith({ action: "confirmLocalPublish", site: firstSite.root, confirmationId: "review-new" });
});
