import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { setLocale } from "@zicode/studio-sdk";
import { Deployment } from "./Deployment";
import type { Action } from "./api";

const version = "a".repeat(64);
const previous = "9".repeat(64);
const channel = { online: true, channel: "demo", host: "relay.example" };
const review = {
  phase: "review", target: version, confirmationId: "approval", current: previous,
  files: [{ path: "index.html", change: "changed", bytes: 123, sha256: version }],
  removed: ["blog/old/index.html"], uploadBytes: 123, totalBytes: 123,
  source: "external", skipped: { hidden: 3, protected: 4, unsupported: 1 },
};

function fixture(online = true, overrides: object = {}) {
  let state: object = { phase: "idle" };
  let status: object = { state: "empty" };
  const calls: Action[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, options: RequestInit) => {
    const message = JSON.parse(String(options.body)) as Action;
    calls.push(message);
    let data: unknown;
    switch (message.action) {
      case "deploymentStatus": data = status; break;
      case "deploymentProgress": data = state; break;
      case "prepareDeployment": data = state = { ...review, expires: Date.now() + 60000, ...overrides }; break;
      case "cancelDeployment": data = state = { phase: "idle" }; break;
      case "confirmDeployment":
        data = state = { phase: "submitted" };
        status = { state: "pending", version, current: previous };
        break;
      default: throw Error("unexpected request");
    }
    return Response.json({ data });
  }));
  return {
    calls,
    render: () => render(<Deployment site="test" channel={{ ...channel, online }} output blocked={false} />),
    remote: (value: object) => { status = value; },
  };
}

beforeEach(() => {
  document.documentElement.lang = "en";
  setLocale("en");
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true, value(this: HTMLDialogElement) { this.open = true; },
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("keeps unconfigured review local, shows exclusions and never offers submission", async () => {
  const test = fixture(false);
  const page = test.render();
  const start = page.getByRole("button", { name: "Review prebuilt files" });
  await waitFor(() => expect(start.hasAttribute("disabled")).toBe(false));
  fireEvent.click(start);
  await page.findByText("Review delivery");
  expect(page.getByText(/4 reserved paths/)).toBeTruthy();
  expect(page.queryByRole("checkbox")).toBeNull();
  expect(page.queryByText("Submit release")).toBeNull();
  fireEvent.click(page.getByText("Done"));
  await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());
  expect(test.calls.map(c => c.action)).toEqual(["deploymentProgress", "prepareDeployment", "cancelDeployment"]);
});

it("submits only a checked review tied to the current site and distinguishes pending from public verification", async () => {
  const test = fixture();
  const page = test.render();
  await page.findByText("No release yet");
  fireEvent.click(page.getByText("Review prebuilt files"));
  const confirm = await page.findByRole("button", { name: "Submit release" });
  expect(confirm.hasAttribute("disabled")).toBe(true);
  expect(page.getByText("blog/old/index.html")).toBeTruthy();
  expect(page.getByText(version)).toBeTruthy();
  fireEvent.click(page.getByRole("checkbox"));
  fireEvent.click(confirm);
  expect(test.calls.at(-1)).toEqual({ action: "confirmDeployment", site: "test", confirmationId: "approval", approved: true });
  await page.findByText("Awaiting receipt");
  expect(page.getByText("Review prebuilt files").hasAttribute("disabled")).toBe(true);
  expect(page.queryByText("Server verified")).toBeNull();
  test.remote({ state: "verified", current: version, previous, probe: "loopback", at: Date.now() });
  fireEvent.click(page.getByText("Refresh receipt"));
  await page.findByText(/Public access is unconfirmed/);
  expect(page.getByText("Roll back")).toBeTruthy();
  test.remote({ state: "verified", current: version, previous, probe: "https", at: Date.now() });
  fireEvent.click(page.getByText("Refresh receipt"));
  await page.findByText(/public HTTPS homepage verified/);
  expect(page.queryByText(/Public access is unconfirmed/)).toBeNull();
  test.remote({ state: "verified", current: version, previous, probe: "https", checks: 3, at: Date.now() });
  fireEvent.click(page.getByText("Refresh receipt"));
  await page.findByText(/Checked 3 paths over HTTPS/);
});

it("displays an authenticated rejection and allows reviewing again after failed readback", async () => {
  const test = fixture();
  test.remote({ state: "rejected", current: previous, version, error: "blog_deploy_readback", failedCheck: 3 });
  const page = test.render();
  await page.findByText("Not activated");
  expect(page.getByRole("alert").textContent).toMatch(/restored/);
  expect(page.getByRole("alert").textContent).toMatch(/Check 3 failed/);
  expect(page.getByText("Review prebuilt files").hasAttribute("disabled")).toBe(false);
  expect(page.queryByText("Server verified")).toBeNull();
});

it("allows reviewing thousands of files and removals without truncating the tail", async () => {
  const test = fixture(true, {
    sourcePath: "D:/sample/site/dist",
    files: Array.from({ length: 3305 }, (_, i) => ({
      ...review.files[0], path: "articles/" + i + ".html", change: i === 3304 ? "changed" : "same",
    })),
    removed: Array.from({ length: 1000 }, (_, i) => "removed/" + i + ".png"),
  });
  const page = test.render();
  await page.findByText("No release yet");
  fireEvent.click(page.getByText("Review prebuilt files"));
  await page.findByText("D:/sample/site/dist");
  fireEvent.click(page.getByText(/Inspect files/));
  expect(page.getByText("1–50 / 3305")).toBeTruthy();
  fireEvent.click(page.getAllByText("Next")[0]);
  expect(page.getByText("51–100 / 3305")).toBeTruthy();
  expect(page.queryByText("articles/3304.html")).toBeNull();
  fireEvent.click(page.getByText("Changes only"));
  expect(page.getByText("articles/3304.html")).toBeTruthy();
  fireEvent.change(page.getByLabelText("Filter removals"), { target: { value: "/999." } });
  expect(page.getByText("removed/999.png")).toBeTruthy();
  expect(page.getByText("Submit release").hasAttribute("disabled")).toBe(true);
  expect(test.calls.some(call => call.action === "confirmDeployment")).toBe(false);
});

it("blocks submission for a search index that still references private routes", async () => {
  const test = fixture(true, { flagged: ["search-index.json"] });
  const page = test.render();
  await page.findByText("No release yet");
  fireEvent.click(page.getByText("Review prebuilt files"));
  expect((await page.findByRole("alert")).textContent).toMatch(/search-index.json/);
  expect(page.queryByText("Submit release")).toBeNull();
  expect(test.calls.some(call => call.action === "confirmDeployment")).toBe(false);
});
