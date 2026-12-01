import { lazy, Suspense } from "react";
import { expect, test } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "../src/App";
import ErrorBoundary from "../src/components/ErrorBoundary";
import { getToken, setAuth } from "../src/api";
import { expectConsoleErrors, fail, mockApi } from "./helpers";

const stats = { total: 3, byStatus: { approved: 2 }, avgCompletionSeconds: 41 };
const shell = (role, extra = {}) => mockApi({
  "GET /v1/auth/me": { email: `${role}@demo.test`, role },
  "GET /v1/dashboard/stats": stats,
  "GET /v1/onboarding": { completedAt: "2026-11-01T00:00:00Z", ready: true },
  "GET /v1/dashboard/sessions": { sessions: [] },
  "GET /v1/dashboard/webhook-deliveries": { deliveries: [], webhookUrl: null },
  ...extra
});
const menu = () => within(screen.getByRole("navigation")).getAllByRole("button").map(b => b.textContent.trim());

test.each([
  ["developer", ["Overview", "Sessions", "Webhooks", "Sign out"]],
  ["compliance_reviewer", ["Overview", "Sessions", "Manual Review", "Reports", "Face Compare", "Webhooks", "Sign out"]],
  ["tenant_admin", ["Overview", "Sessions", "Manual Review", "Reports", "Face Compare", "Get started", "Settings", "Webhooks", "Sign out"]]
])("a restored %s session shows its menu and the lazy Overview page", async (role, expected) => {
  setAuth("tok");
  shell(role);
  render(<App />);
  expect(screen.getByRole("status").textContent).toBe("Restoring your workspace…");
  expect(await screen.findByRole("heading", { name: "Overview" })).toBeTruthy();
  expect(menu()).toEqual(expected);
  expect(screen.getByText("41s")).toBeTruthy();
});

test("the menu switches pages and marks the current one", async () => {
  setAuth("tok");
  shell("developer");
  render(<App />);
  await screen.findByRole("heading", { name: "Overview" });
  await userEvent.click(screen.getByRole("button", { name: "Sessions" }));
  expect(await screen.findByRole("heading", { name: "Sessions" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Sessions" }).getAttribute("aria-current")).toBe("page");
  expect(screen.getByRole("button", { name: "Overview" }).getAttribute("aria-current")).toBeNull();
});

test("an admin whose setup is unfinished lands on Get started; a failed setup check changes nothing", async () => {
  setAuth("tok");
  let asked = 0;
  // the shell asks first; the page's own request is left pending so only the shell's decision is under test
  shell("tenant_admin", { "GET /v1/onboarding": () => (asked++ === 0 ? { completedAt: null, ready: false } : new Promise(() => {})) });
  const first = render(<App />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Get started" }).getAttribute("aria-current")).toBe("page"));
  first.unmount();

  setAuth("tok");
  shell("tenant_admin", { "GET /v1/onboarding": fail(500, "setup data unavailable") });
  render(<App />);
  await screen.findByRole("heading", { name: "Overview" });
  expect(screen.getByRole("button", { name: "Overview" }).getAttribute("aria-current")).toBe("page");
});

test("sign out clears the token and returns to the login screen", async () => {
  setAuth("tok");
  shell("developer");
  render(<App />);
  await screen.findByRole("heading", { name: "Overview" });
  await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
  expect(await screen.findByText("Know who’s on the other side.")).toBeTruthy();
  expect(getToken()).toBeNull();
  expect(screen.queryByRole("navigation")).toBeNull();
});

test("an expired token goes to the login screen; a server fault offers a retry", async () => {
  setAuth("tok");
  mockApi({ "GET /v1/auth/me": fail(401, "expired", "UNAUTHORIZED") });
  const first = render(<App />);
  expect(await screen.findByText("Know who’s on the other side.")).toBeTruthy();
  expect(getToken()).toBeNull();
  first.unmount();

  setAuth("tok");
  mockApi({ "GET /v1/auth/me": fail(503, "API is down") });
  render(<App />);
  expect((await screen.findByRole("alert")).textContent).toBe("API is down");
  expect(getToken()).toBe("tok"); // kept: the token may still be good
  await userEvent.click(screen.getByRole("button", { name: "Sign in again" }));
  expect(await screen.findByText("Know who’s on the other side.")).toBeTruthy();
});

test("with no token the login screen shows at once and nothing is requested", () => {
  const api = mockApi({});
  render(<App />);
  expect(screen.getByText("Know who’s on the other side.")).toBeTruthy();
  expect(api.calls).toEqual([]);
});

// ---- error boundary ----

function Bomb({ message }) { throw new Error(message); }

test("a crashed page shows its error, and leaving the page clears it", async () => {
  expectConsoleErrors();
  const view = render(<ErrorBoundary key="a"><Bomb message="row 7 is broken" /></ErrorBoundary>);
  expect(screen.getByRole("alert").textContent).toContain("row 7 is broken");
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  view.rerender(<ErrorBoundary key="b"><p>other page</p></ErrorBoundary>);
  expect(screen.getByText("other page")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("Try again re-renders the page", async () => {
  expectConsoleErrors();
  let broken = true;
  function Flaky() { if (broken) throw new Error("flaky"); return <p>recovered</p>; }
  render(<ErrorBoundary><Flaky /></ErrorBoundary>);
  broken = false;
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(screen.getByText("recovered")).toBeTruthy();
});

test("a page chunk that fails to download offers a reload, not a retry that cannot work", async () => {
  expectConsoleErrors();
  const Missing = lazy(() => Promise.reject(new TypeError("Failed to fetch dynamically imported module: /assets/Settings-abc.js")));
  render(<ErrorBoundary><Suspense fallback={<p>loading</p>}><Missing /></Suspense></ErrorBoundary>);
  expect((await screen.findByRole("alert")).textContent).toContain("could not be downloaded");
  expect(screen.getByRole("button", { name: "Reload the dashboard" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});
