import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@zicode/studio-sdk";
import { Blog, type Site, type Request, type Invoke } from "../../src";
import { Studio } from "./Studio";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

for (const mode of ["standalone", "embedded"] as const) {
  for (const entry of ["article", "sync"] as const) {
    it(mode + " retires the " + entry + " approval after a completed push with no listing", async () => {
      document.documentElement.lang = "en";
      setLocale("en");
      const local = mode === "standalone";
      const path = "boat.md";
      const site: Site = {
        root: "sample", framework: "astro", collection: "src/content/blog", paths: [path], homepagePicks: false,
        gitAvailable: true, pendingPush: false, changedPaths: [path], standalone: local, localReplica: local,
        github: !local, repository: "example/blog", branch: "main",
      };
      const calls: string[] = [];
      let readable = true;
      const invoke = async (r: Request) => {
        calls.push(r.action);
        if (r.action === "listSchedules") return [];
        if (r.action === "list") {
          if (!readable) throw Error("blog_read_failed");
          return { ...site, changedPaths: calls.includes("push") ? [] : [path] };
        }
        if (r.action === "read") return "---\ntitle: Boat\npubDate: 2026-05-08\n---\nAt the river";
        if (r.action === "preview") return { reviewId: "one", paths: [path], deletions: [] };
        if (r.action === "push") {
          expect(r.confirmationId).toBe("one");
          readable = false;
          throw Error("blog_git_pushed_refresh");
        }
        throw Error("Unexpected request " + r.action);
      };
      vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
        try { return Response.json({ data: await invoke(JSON.parse(String(init.body))) }); }
        catch (error) { return Response.json({ error: (error as Error).message }); }
      });
      const view = render(local ? <Studio /> : <Blog invoke={invoke as Invoke} />);
      const click = async (name: string) => {
        const button = await view.findByRole("button", { name });
        await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
        fireEvent.click(button);
      };
      fireEvent.click(await view.findByTitle(path));
      await view.findByLabelText("Markdown text");
      if (entry === "article") {
        await click("Publish article");
        await click(local ? "Sync to local replica" : "Confirm push to GitHub");
      } else {
        await click("Version sync");
        fireEvent.click(view.getByText(local ? "Sync with local replica" : "Sync articles to GitHub"));
        fireEvent.click(view.getByRole("checkbox", { name: path }));
        await click("Review files to sync");
        fireEvent.click(await view.findByRole("checkbox", { name: local ? "I approve syncing these files to the local replica." :
          "I approve this push and any deployment it triggers." }));
        await click(local ? "Commit and sync locally" : "Commit and push selected changes");
      }
      const result = await view.findByText(/Local refresh failed\. Refresh Git status in Version sync\./);
      expect(result.textContent).toContain(local ? "Synced to the local replica only." : "Deployment has not been verified.");
      expect(view.queryByText(/Confirm push to GitHub|Sync to local replica|Retry push/)).toBeNull();
      if (entry === "article") await click("Version sync");
      const before = () => window.dispatchEvent(new CustomEvent("studio:blog-before-sync", { detail: site.root, cancelable: true }));
      expect(before()).toBe(false);
      expect(view.queryByText("Verify pushed commit")).toBeNull();
      const refresh = "Refresh blog Git status";
      await click(refresh);
      await waitFor(() => expect(calls.slice(calls.indexOf("push"))).toEqual(["push", "list"]));
      expect(view.queryByText("Retry push")).toBeNull();
      readable = true;
      await click(refresh);
      await view.findByText("No local changes to sync.");
      expect(before()).toBe(true);
      expect(calls.slice(calls.indexOf("push"))).toEqual(["push", "list", "list"]);
      expect(view.queryByText(/Commit and push selected changes|Commit and sync locally/)).toBeNull();
    });
  }
}
