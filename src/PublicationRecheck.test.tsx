import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@zicode/studio-sdk";
import { Blog, type Invoke, type Site } from "./index";

afterEach(cleanup);

it("checks a selected publication from site details and locates it without rewriting the receipt", async () => {
  setLocale("en");
  const site: Site = {
    root: "C:/fixture/blog",
    defaultHomepage: { path: "dist/index.html", status: "found" },
    paths: [],
    localPublishing: true,
    homepagePicks: false,
    changedPaths: [],
    pendingPush: false,
  };
  const entry = {
    id: 42,
    source: "C:/fixture/blog/dist",
    destination: "C:/fixture/published/blog",
    digest: "b".repeat(64),
    files: 3,
    startedAt: "2026-12-07T20:00:00.000Z",
    completedAt: "2026-12-07T20:00:01.000Z",
    outcome: "verified",
    error: null,
  };
  const older = { ...entry, id: 41, completedAt: "2026-12-06T20:00:01.000Z" };
  const relocated = "C:/fixture/published/renamed-blog";
  const locations = [
    null,
    { status: "outsideAuthorizedFolder" },
    {
      status: "compared",
      destination: relocated,
      complete: false,
      changes: {
        "post/index.html": "changed",
        "image.png": "missing",
        "extra.txt": "added",
        "locked.css": "unreadable",
      },
    },
  ];
  const invoke = vi.fn(async (request) => {
    switch (request.action) {
      case "list":
        return site;
      case "listLocalPublications":
        return [entry, older];
      case "reviewLocalPublication":
        return { status: request.publicationId === 42 ? "targetUnavailable" : "baselineUnavailable" };
      case "locateLocalPublication":
        return locations.shift();
      default:
        throw Error("unexpected action");
    }
  }) as Invoke;

  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "Publishing" }));
  fireEvent.click(view.getByText("Export to a folder and recheck past exports"));
  fireEvent.click(view.getByText("Recent local publications"));
  const [recentReceipt, legacyReceipt] = await view.findAllByText(/Published and verified locally/);
  const recentPanel = recentReceipt.closest("details");
  const legacyPanel = legacyReceipt.closest("details");
  if (!recentPanel || !legacyPanel) throw Error("Expected two receipt panels");
  fireEvent.click(recentReceipt);
  expect(invoke).toHaveBeenCalledTimes(2);
  const check = "Check published files (read-only)";
  const checkButton = within(recentPanel).getByRole("button", { name: check });
  fireEvent.click(checkButton);
  const unavailable = "The original publication folder is unavailable, moved, or replaced.";
  expect(await view.findByText(unavailable)).toBeTruthy();
  const locate = view.getByRole("button", { name: "Locate within authorized folder" });
  fireEvent.click(locate);
  await waitFor(() => expect(locate.hasAttribute("aria-disabled")).toBe(false));
  expect(view.getByText(unavailable)).toBeTruthy();
  fireEvent.click(locate);
  expect(
    await view.findByText("Choose the original publication folder within its authorized parent."),
  ).toBeTruthy();
  fireEvent.click(locate);
  expect(await view.findByText(relocated)).toBeTruthy();
  expect(document.activeElement).toBe(checkButton);
  expect(within(recentPanel).getByText(entry.destination)).toBeTruthy();
  expect(view.getByText(/The file check is incomplete/)).toBeTruthy();
  const changes = view.getByRole("list", { name: "Published file changes" });
  expect(within(changes).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "Changed file · post/index.html",
    "Missing file · image.png",
    "Added file · extra.txt",
    "Unreadable path · locked.css",
  ]);
  fireEvent.click(recentReceipt);
  fireEvent.click(legacyReceipt);
  fireEvent.click(within(legacyPanel).getByRole("button", { name: check }));
  expect(
    await view.findByText("This record has no file-by-file baseline or verified folder identity."),
  ).toBeTruthy();
  expect(vi.mocked(invoke).mock.calls.slice(2).map(([request]) => request)).toEqual([
    { action: "reviewLocalPublication", site: site.root, publicationId: 42 },
    ...Array.from({ length: 3 }, () => ({
      action: "locateLocalPublication",
      site: site.root,
      publicationId: 42,
    })),
    { action: "reviewLocalPublication", site: site.root, publicationId: 41 },
  ]);
});

it("previews and separately confirms a selected historical artifact, with cancel and retry", async () => {
  setLocale("en");
  const site: Site = {
    root: "C:/fixture/blog",
    defaultHomepage: { path: "dist/index.html", status: "found" },
    paths: [],
    localPublishing: true,
    homepagePicks: false,
    changedPaths: [],
    pendingPush: false,
  };
  const entry = {
    id: 41,
    source: "C:/fixture/blog/dist",
    destination: "C:/first/blog",
    digest: "b".repeat(64),
    files: 2,
    startedAt: "2026-12-07T20:00:00.000Z",
    completedAt: "2026-12-07T20:00:01.000Z",
    outcome: "verified",
    error: null,
  };
  const target = "C:/another/blog";
  let attempt = 0;
  let confirmed = false;
  const invoke = vi.fn(async (request) => {
    switch (request.action) {
      case "list":
        return site;
      case "listLocalPublications":
        return confirmed ? [{ ...entry, id: 42, source: entry.destination, destination: target }, entry] : [entry];
      case "save":
        return request.text;
      case "prepareHistoricalPublish":
        expect(request.publicationId).toBe(41);
        attempt += 1;
        if (attempt === 1) throw "blog_publish_historical_artifact_unavailable";
        if (attempt === 2) return null;
        return {
          confirmationId: `preview-${attempt}`,
          source: entry.destination,
          destination: target,
          files: ["index.html", "assets/theme.css"],
          totalBytes: 512,
        };
      case "cancelLocalPublish":
        return null;
      case "confirmLocalPublish":
        confirmed = true;
        return { destination: target, files: 2, verified: true, historySaved: true };
      default:
        throw Error("unexpected action");
    }
  }) as Invoke;
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "Publishing" }));
  fireEvent.click(view.getByText("Export to a folder and recheck past exports"));
  fireEvent.click(view.getByText("Recent local publications"));
  fireEvent.click(await view.findByText(/Published and verified locally/));
  const republish = view.getByRole("button", { name: "Republish to a new folder" });
  const reviewLabel = "Review local site publication";
  fireEvent.click(republish);
  expect(
    await view.findByText("This historical artifact is unavailable or no longer matches the publication record."),
  ).toBeTruthy();
  fireEvent.click(republish);
  await waitFor(() => expect(republish.hasAttribute("aria-disabled")).toBe(false));
  expect(view.queryByRole("region", { name: reviewLabel })).toBeNull();

  fireEvent.click(republish);
  const review = await view.findByRole("region", { name: reviewLabel });
  expect(document.activeElement).toBe(review);
  expect(within(review).getByText("Historical publication artifact")).toBeTruthy();
  expect(within(review).getByText(entry.destination)).toBeTruthy();
  expect(within(review).getByText(target)).toBeTruthy();
  fireEvent.click(within(review).getByText(/Files to publish/));
  expect(within(review).getByText("assets/theme.css")).toBeTruthy();
  fireEvent.click(within(review).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(document.activeElement).toBe(republish));
  expect(invoke).toHaveBeenLastCalledWith({
    action: "cancelLocalPublish", site: site.root, confirmationId: "preview-3",
  });
  expect(confirmed).toBe(false);

  fireEvent.click(republish);
  const confirm = await view.findByRole("button", { name: "Confirm republishing" }) as HTMLButtonElement;
  // This review is for a specific historical output, independent of the current site files.
  fireEvent.click(view.getByText("New article"));
  fireEvent.change(await view.findByLabelText("Title"), { target: { value: "New post" } });
  fireEvent.change(view.getByLabelText("Article slug"), { target: { value: "new-post" } });
  expect(confirm.disabled).toBe(false);
  fireEvent.click(view.getByText("Save article"));
  await view.findByText("Article saved locally");
  fireEvent.click(await view.findByRole("button", { name: "Publishing" }));
  expect(confirm.disabled).toBe(false);
  fireEvent.click(confirm);
  expect(await view.findByText(target)).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith({
    action: "confirmLocalPublish", site: site.root, confirmationId: "preview-4",
  });
  await waitFor(() => {
    expect(view.getAllByText(/Published and verified locally/)).toHaveLength(3);
  });
});
