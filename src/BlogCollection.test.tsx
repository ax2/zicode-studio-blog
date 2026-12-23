import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@zicode/studio-sdk";
import { Blog, type Invoke, type Site } from "./index";

afterEach(cleanup);

function collections(name: string, conflict = false) {
  setLocale("en");
  const first: Site = {
    root: "C:/fixture/collections-" + name, framework: "hugo", collection: "content/blog",
    paths: ["same.md"], homepagePicks: false, changedPaths: [], pendingPush: false,
  };
  const second = { ...first, collection: "content/posts" };
  let selected = first;
  const original = "---\ntitle: Same\ndate: 2026-01-01\n---\nOriginal";
  const host = vi.fn(async request => {
    if (request.action === "list") return selected;
    if (request.action === "read") return original;
    if (conflict && request.action === "save" && request.path === "same.md") throw Error("blog_file_changed");
    if (request.action === "save") return request.text;
    throw Error("Unexpected action");
  });
  async function open(site: Site) {
    selected = site;
    const view = render(<Blog invoke={host as Invoke} />);
    fireEvent.click(await view.findByTitle("same.md"));
    await view.findByLabelText("Markdown text");
    return view;
  }
  return { first, second, open, host, switchTo: (site: Site) => { selected = site; } };
}

it.each(["existing", "new"])("keeps the %s edit unsaved when a different Hugo collection becomes active", async kind => {
  const { first, second, open, host, switchTo } = collections(kind);
  const view = await open(first);
  if (kind === "new") {
    fireEvent.click(view.getByText("New article"));
    await waitFor(() => expect((view.getByLabelText("Title") as HTMLInputElement).value).toBe(""));
    fireEvent.change(view.getByLabelText("Title"), { target: { value: "New" } });
    fireEvent.change(view.getByLabelText("Article slug"), { target: { value: "unpublished" } });
  }
  const body = view.getByLabelText("Markdown text") as HTMLTextAreaElement;
  fireEvent.change(body, { target: { value: "My unsaved changes" } });
  switchTo(second);
  fireEvent.click(view.getByText("Save article"));
  await view.findByText(/The selected site changed/);
  expect(host.mock.calls.filter(([r]) => r.action === "save")).toHaveLength(0);
  expect(body.value).toBe("My unsaved changes");
  expect(view.getByText("Unsaved changes")).toBeTruthy();
  switchTo(first);
  fireEvent.click(view.getByText("Save article"));
  await view.findByText("Article saved locally");
  expect(host.mock.calls.filter(([r]) => r.action === "save")).toHaveLength(1);
});

it("does not create a conflict copy under a replacement collection", async () => {
  const { first, second, open, host, switchTo } = collections("copy", true);
  const view = await open(first);
  fireEvent.change(view.getByLabelText("Markdown text"), { target: { value: "Unsaved copy" } });
  fireEvent.click(view.getByText("Save article"));
  fireEvent.change(await view.findByLabelText("New draft slug"), { target: { value: "copy" } });
  switchTo(second);
  fireEvent.click(view.getByText("Save a draft copy"));
  await view.findByText(/Restore the original article folder/);
  expect(host.mock.calls.some(([r]) => r.action === "save" && r.path === "copy.md")).toBe(false);
  expect(view.getByDisplayValue("Unsaved copy")).toBeTruthy();
  switchTo(first);
  fireEvent.click(view.getByText("Save a draft copy"));
  await view.findByText("Draft copy saved locally");
  expect(host.mock.calls.filter(([r]) => r.path === "copy.md")).toHaveLength(1);
});

it("only offers a recovery copy for the collection in which it was edited", async () => {
  const { first, second, open } = collections("recovery");
  const one = await open(first);
  fireEvent.change(one.getByLabelText("Markdown text"), { target: { value: "Edited in blog" } });
  one.unmount();
  const two = await open(second);
  expect(two.queryByText("Restore local copy")).toBeNull();
  fireEvent.change(two.getByLabelText("Markdown text"), { target: { value: "Edited in posts" } });
  two.unmount();
  const reopened = await open(first);
  fireEvent.click(reopened.getByText("Restore local copy"));
  expect((reopened.getByLabelText("Markdown text") as HTMLTextAreaElement).value).toBe("Edited in blog");
  fireEvent.click(reopened.getByText("Save article"));
  await reopened.findByText("Article saved locally");
  reopened.unmount();
  const other = await open(second);
  fireEvent.click(other.getByText("Restore local copy"));
  expect((other.getByLabelText("Markdown text") as HTMLTextAreaElement).value).toBe("Edited in posts");
});
