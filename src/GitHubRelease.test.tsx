import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { setLocale } from "@zicode/studio-sdk";
import { afterEach, expect, it, vi } from "vitest";
import { GitHubRelease } from "./GitHubRelease";
afterEach(() => {
  cleanup();
  setLocale("en");
});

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
  expect(panel.getByText("Checking the commit does not start or confirm a deployment.")).toBeTruthy();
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
  expect(panel.getByText(/Check whether the push already triggered deployment/)).toBeTruthy();
  expect(invoke.mock.calls).toEqual([
    [{ action: "releaseReview", site: "fixture" }],
    [{ action: "releaseReview", site: "fixture" }],
  ]);
});

it("explains recovery and a missing site workflow in Chinese without dispatching a deployment", async () => {
  setLocale("zh-CN");
  const invoke = vi.fn().mockResolvedValue({
    repository: "example/test", branch: "main", commit: "c".repeat(40), workflows: [],
  });
  const panel = (needsSync: boolean) =>
    <GitHubRelease site="fixture" invoke={invoke} disabled={false} needsSync={needsSync} />;
  const view = render(panel(true));
  fireEvent.click(view.getByText("通过 GitHub Actions 发布"));
  expect(view.getByText(/请先刷新 Git 状态或完成待推送的提交/)).toBeTruthy();
  expect(view.queryByRole("button")).toBeNull();
  view.rerender(panel(false));
  expect(view.getByText("核对提交不会触发部署，也无法确认站点已上线。")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "核对已推送的提交" }));
  await view.findByText("此提交没有 GitHub Actions 工作流。");
  expect(view.getByText(/请检查站点的托管设置/)).toBeTruthy();
  expect(view.queryAllByRole("link")).toHaveLength(2);
  view.rerender(panel(true));
  expect(view.queryAllByRole("link")).toHaveLength(0);
  expect(invoke.mock.calls).toEqual([[{ action: "releaseReview", site: "fixture" }]]);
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
