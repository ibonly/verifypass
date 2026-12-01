import { expect, test, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useData } from "../src/hooks/useData";
import { usePolling } from "../src/hooks/usePolling";
import { useDashboard } from "../src/context/DashboardContext";
import { deferred, expectConsoleErrors, fail, mockApi } from "./helpers";

function Probe({ path }) {
  const { data, error, reload } = useData(path);
  return <div><output>{error ? `error: ${error.message}` : data ? data.name : "loading"}</output><button onClick={reload}>reload</button></div>;
}

test("useData: loads, shows errors, and reloads on demand", async () => {
  const api = mockApi({ "GET /v1/a": { name: "first" } });
  render(<Probe path="/v1/a" />);
  expect(screen.getByRole("status")).toHaveProperty("textContent", "loading");
  expect(await screen.findByText("first")).toBeTruthy();
  api.routes["GET /v1/a"] = fail(500, "boom");
  await userEvent.click(screen.getByText("reload"));
  expect(await screen.findByText("error: boom")).toBeTruthy();
  api.routes["GET /v1/a"] = { name: "second" };
  await userEvent.click(screen.getByText("reload"));
  expect(await screen.findByText("second")).toBeTruthy();
});

test("useData: an older answer that arrives late never replaces a newer one", async () => {
  const slow = deferred(), fast = deferred();
  mockApi({ "GET /v1/slow": () => slow.promise, "GET /v1/fast": () => fast.promise });
  const view = render(<Probe path="/v1/slow" />);
  view.rerender(<Probe path="/v1/fast" />);
  await act(async () => { fast.resolve({ name: "fast" }); });
  expect(await screen.findByText("fast")).toBeTruthy();
  await act(async () => { slow.resolve({ name: "slow" }); });
  expect(screen.getByRole("status").textContent).toBe("fast");
});

test("useData: an answer after unmount is dropped", async () => {
  const late = deferred();
  mockApi({ "GET /v1/late": () => late.promise });
  const view = render(<Probe path="/v1/late" />);
  view.unmount();
  await act(async () => { late.resolve({ name: "late" }); }); // would log a React warning or throw if state were set
});

test("usePolling: runs while the tab is visible, on becoming visible, and stops on unmount", () => {
  vi.useFakeTimers();
  const fn = vi.fn();
  function Poller() { usePolling(fn, 5000); return null; }
  const view = render(<Poller />);
  vi.advanceTimersByTime(15000);
  expect(fn).toHaveBeenCalledTimes(3);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  vi.advanceTimersByTime(10000);
  expect(fn).toHaveBeenCalledTimes(3);
  visibility.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(fn).toHaveBeenCalledTimes(4);
  view.unmount();
  vi.advanceTimersByTime(20000);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(fn).toHaveBeenCalledTimes(4);
});

test("useDashboard outside the provider fails loudly", () => {
  expectConsoleErrors();
  function Orphan() { useDashboard(); return null; }
  expect(() => render(<Orphan />)).toThrow(/inside <DashboardProvider>/);
});
