import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale, t } from "@zicode/studio-sdk";
import { BlogSitePreview } from "./BlogSitePreview";
import type { Invoke } from "./index";
import { LocalSiteBuild } from "./LocalSiteBuild";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { resolve, promise };
}

it.each(["site", "build", "unmount"])("returns a late preview to the original host on %s change", async change => {
  setLocale("en");
  const late = deferred<string>();
  const first = vi.fn(async request => request.action === "openBlogSitePreview" ? late.promise : null);
  const second = vi.fn(async () => "http://127.0.0.1:42002/");
  const preview = (site: string, buildId: string, invoke: Invoke, publishing = false) =>
    <BlogSitePreview site={site} buildId={buildId} invoke={invoke} publishing={publishing} />;
  const view = render(preview("one", "before", first as Invoke, true));
  fireEvent.click(view.getByRole("button", { name: t("Site preview") }));
  if (change === "unmount") {
    view.unmount();
  } else {
    // Keep the preview mode constant so the changed site or build alone
    // invalidates the pending request.
    const next = preview(change === "site" ? "two" : "one", change === "build" ? "after" : "before", second as Invoke, true);
    const proto = HTMLDialogElement.prototype;
    const showModal = Object.getOwnPropertyDescriptor(proto, "showModal");
    Object.defineProperty(proto, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
    try {
      view.rerender(next);
      fireEvent.click(view.getByRole("button", { name: t("Site preview") }));
      // The iframe mounts before the effect calls showModal. Keep the dialog
      // implementation installed until both have completed.
      await waitFor(() => expect(view.container.querySelector("dialog")?.open).toBe(true));
      expect(view.container.querySelector("iframe")?.src).toBe("http://127.0.0.1:42002/");
    } finally {
      if (showModal) Object.defineProperty(proto, "showModal", showModal);
      else Reflect.deleteProperty(proto, "showModal");
    }
  }
  await act(async () => { late.resolve("http://127.0.0.1:42001/"); });
  expect(first).toHaveBeenCalledTimes(2);
  expect(first).toHaveBeenLastCalledWith({ action: "closeBlogSitePreview", site: "one", text: "http://127.0.0.1:42001/" });
  if (change !== "unmount") {
    expect(view.container.querySelector("iframe")?.src).toBe("http://127.0.0.1:42002/");
    view.unmount();
    expect(second).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenLastCalledWith({ action: "closeBlogSitePreview", site: change === "site" ? "two" : "one", text: "http://127.0.0.1:42002/" });
  }
});

it("keeps a live preview through a parent rerender and closes it once using the opening host", async () => {
  const first = vi.fn(async () => "http://127.0.0.1:42100/");
  const next = vi.fn();
  const view = render(<BlogSitePreview site="example" buildId={null} invoke={first as Invoke} />);
  fireEvent.click(view.getByRole("button"));
  await view.findByTitle(t("Site preview"));
  view.rerender(<BlogSitePreview site="example" buildId={null} invoke={next as Invoke} />);
  expect(first).toHaveBeenCalledTimes(1);
  fireEvent.click(view.getByRole("button", { name: t("Return to article editor") }));
  view.unmount();
  expect(first).toHaveBeenCalledTimes(2);
  expect(first).toHaveBeenLastCalledWith({ action: "closeBlogSitePreview", text: "http://127.0.0.1:42100/" });
  expect(next).not.toHaveBeenCalled();
});

it.each(["localTheme", "fixedTool"])("only reflects the current %s revision and retires obsolete polls", async mode => {
  setLocale("en");
  const late = deferred<{ state: string; buildId: string }>();
  const getStatus = vi.fn()
    .mockResolvedValueOnce({ state: "completed", buildId: "before" })
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ state: "idle", buildId: null });
  const onBuild = vi.fn();
  const props = { site: "example", framework: "astro" as const, dirty: false, disabled: false, invoke: getStatus as Invoke,
    run: async (action: () => Promise<void>) => action(), onBuild, localTheme: mode === "localTheme", fixedTool: mode === "fixedTool" };
  const view = render(<LocalSiteBuild {...props} revision={1} />);
  const ready = t("Build ready for local publication");
  await view.findByText(ready);
  view.rerender(<LocalSiteBuild {...props} revision={2} />);
  expect(view.queryByText(ready)).toBeNull();
  view.rerender(<LocalSiteBuild {...props} revision={3} />);
  await waitFor(() => expect(onBuild).toHaveBeenLastCalledWith(null, false, null));
  await act(async () => { late.resolve({ state: "completed", buildId: "obsolete" }); });
  expect(getStatus).toHaveBeenCalledTimes(3);
  expect(onBuild).toHaveBeenCalledTimes(2);
  expect(view.queryByText(ready)).toBeNull();
});
