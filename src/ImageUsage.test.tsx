import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@zicode/studio-sdk";
import { ImageUsage } from "./ImageUsage";

afterEach(cleanup);

it("scans only on request and clears results when a rescan fails", async () => {
  setLocale("zh-CN");
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({
      unused: ["public/空.png"],
      used: { "public/x.png": ["a.md:2", "b.md:3"] },
      review: ["layout.astro:8"],
    })
    .mockRejectedValueOnce(new Error("site changed"));
  const view = render(<ImageUsage site="sample" invoke={invoke} disabled={false} />);
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(view.getByText("核查图片引用"));
  await view.findByText("public/空.png");
  expect(invoke).toHaveBeenCalledWith({ action: "imageUsage", site: "sample" });
  view.getByText("a.md:2 · b.md:3");
  view.getByText("layout.astro:8");
  expect(view.container.querySelector("img")).toBeNull();
  fireEvent.click(view.getByText("核查图片引用"));
  await view.findByRole("alert");
  expect(view.queryByText("public/空.png")).toBeNull();
});
