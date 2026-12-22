import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { GitHubRelease } from "./GitHubRelease";
afterEach(cleanup);

it("requires a verified pushed revision and offers separate GitHub review links", async () => {
  const commit = "a".repeat(40);
  const invoke = vi
    .fn()
    .mockRejectedValueOnce("blog_release_commit_mismatch")
    .mockResolvedValue({
      repository: "example/test",
      branch: "main",
      commit,
      workflows: ["Release site.yml"],
    });
  const panel = render(<GitHubRelease site="fixture" invoke={invoke} disabled={false} />);
  fireEvent.click(panel.getByText(/GitHub Actions/));
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(panel.getByRole("button"));
  await panel.findByRole("alert");
  expect(panel.queryAllByRole("link")).toHaveLength(0);
  fireEvent.click(panel.getByRole("button"));
  expect((await panel.findByText("Release site.yml")).getAttribute("href")).toBe(
    "https://github.com/example/test/actions/workflows/Release%20site.yml",
  );
  expect(panel.container.querySelector('a[href$="/checks"]')!.getAttribute("href")).toBe(
    "https://github.com/example/test/commit/" + commit + "/checks",
  );
  expect(invoke.mock.calls).toEqual([
    [{ action: "releaseReview", site: "fixture" }],
    [{ action: "releaseReview", site: "fixture" }],
  ]);
});

it("does not offer a previous release after editing starts or a stale verification finishes", async () => {
  let finish!: (value: unknown) => void;
  const receipt = { repository: "example/test", branch: "main", commit: "a".repeat(40), workflows: ["site.yml"] };
  const invoke = vi.fn().mockResolvedValueOnce(receipt).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const panel = (disabled: boolean) => <GitHubRelease site="fixture" invoke={invoke} disabled={disabled} />;
  const view = render(panel(false));
  fireEvent.click(view.getByText(/GitHub Actions/));
  fireEvent.click(view.getByRole("button"));
  await view.findByText("site.yml");
  view.rerender(panel(true));
  expect(view.queryAllByRole("link")).toHaveLength(0);
  view.rerender(panel(false));
  expect(view.queryAllByRole("link")).toHaveLength(0);
  fireEvent.click(view.getByRole("button"));
  view.rerender(panel(true));
  view.rerender(panel(false));
  await act(async () => finish(receipt));
  expect(view.queryAllByRole("link")).toHaveLength(0);
  expect((view.getByRole("button") as HTMLButtonElement).disabled).toBe(false);
});
