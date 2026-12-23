import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@zicode/studio-sdk";
import { ScheduledSync } from "./ScheduledSync";

afterEach(cleanup);

function openPanel(invoke: ReturnType<typeof vi.fn>) {
  setLocale("en");
  const view = render(<ScheduledSync root="fixture" blocked={false} invoke={invoke}
    refresh={vi.fn()} />);
  const summary = view.getByText("Scheduled GitHub sync");
  fireEvent.click(summary);
  return { ...view, summary };
}

it("does not offer writable defaults after a failed read and retries with the site's actual mode", async () => {
  const invoke = vi.fn().mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce([{ root: "fixture", mode: "pull", minutes: 60 }])
    .mockResolvedValueOnce(undefined);
  const view = openPanel(invoke);
  await view.findByText("Could not load sync settings.");
  expect(view.queryAllByRole("combobox")).toHaveLength(0);
  fireEvent.click(view.getByRole("button", { name: "Retry loading sync settings" }));
  const interval = await view.findByLabelText("Interval (minutes)");
  expect((interval as HTMLSelectElement).value).toBe("60");
  fireEvent.change(interval, { target: { value: "15" } });
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
  expect(invoke.mock.calls[2][0]).toEqual({
    action: "configureSchedule", site: "fixture", text: JSON.stringify({ mode: "pull", minutes: 15 }),
  });
  expect(view.queryByRole("alert")).toBeNull();
});

it("reads back the current schedule after a failed save without repeating the write", async () => {
  const invoke = vi.fn().mockResolvedValueOnce([])
    .mockRejectedValueOnce(Error("lost reply"))
    .mockResolvedValueOnce([{ root: "fixture", mode: "check", minutes: 30 }]);
  const view = openPanel(invoke);
  fireEvent.change(await view.findByLabelText("Sync mode"), { target: { value: "check" } });
  await view.findByText("Could not save sync settings.");
  expect(view.queryAllByRole("combobox")).toHaveLength(0);
  fireEvent.click(view.getByText("Retry loading sync settings"));
  expect((await view.findByLabelText("Sync mode") as HTMLSelectElement).value).toBe("check");
  expect(invoke.mock.calls.map(([request]) => request.action)).toEqual([
    "listSchedules", "configureSchedule", "listSchedules",
  ]);
});

it("does not reload stale settings over a pending save when reopening the panel", async () => {
  let finish!: () => void;
  const invoke = vi.fn().mockResolvedValueOnce([])
    .mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }))
    .mockResolvedValue([]);
  const view = openPanel(invoke);
  const mode = await view.findByLabelText("Sync mode") as HTMLSelectElement;
  fireEvent.change(mode, { target: { value: "check" } });
  const panel = view.summary.closest("details")!;
  fireEvent.click(view.summary);
  const toggled = new Promise<void>(resolve => panel.addEventListener("toggle", () => resolve(), { once: true }));
  fireEvent.click(view.summary);
  await act(async () => toggled);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(mode.disabled).toBe(true);
  await act(async () => finish());
  expect(mode.value).toBe("check");
  expect(mode.disabled).toBe(false);
});
