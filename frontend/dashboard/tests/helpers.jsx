import { vi } from "vitest";
import { render } from "@testing-library/react";
import { DashboardProvider } from "../src/context/DashboardContext";

export const API = __VP_API_BASE__; // whatever the build points at: CI sets VP_API_BASE

/** For tests that deliberately crash a component: React logs the caught error. */
export function expectConsoleErrors() { globalThis.__expectConsoleErrors = true; }

/** A failed API answer for mockApi. */
export const fail = (status, message, code = "VALIDATION_ERROR") => ({ __status: status, error: { code, message } });

/**
 * Replace fetch with a route table: { "GET /v1/x": body | (req) => body }.
 * A key may include the query string; without one it matches any query.
 * Routes can be reassigned during a test to change what the server returns next.
 */
export function mockApi(routes) {
  const calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url, options = {}) => {
    const u = new URL(url);
    const method = options.method || "GET";
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ method, path: u.pathname + u.search, body, headers: options.headers || {} });
    let answer = routes[`${method} ${u.pathname}${u.search}`] ?? routes[`${method} ${u.pathname}`];
    if (answer === undefined) answer = fail(404, `no mock for ${method} ${u.pathname}${u.search}`, "NOT_FOUND");
    if (typeof answer === "function") answer = await answer({ method, url: u, body });
    const status = answer?.__status || 200;
    return { ok: status < 400, status, json: async () => answer, blob: async () => new Blob(["a,b\n1,2\n"]) };
  }));
  return {
    routes, calls,
    writes: () => calls.filter(c => c.method !== "GET").map(c => `${c.method} ${c.path}`),
    gets: (path) => calls.filter(c => c.method === "GET" && c.path.startsWith(path)).length
  };
}

/** Render a page the way the shell does: inside the dashboard context. */
export function renderInDashboard(ui, { role = "tenant_admin", ...overrides } = {}) {
  const dashboard = {
    user: { email: `${role}@demo.test`, role },
    isAdmin: ["tenant_admin", "super_admin"].includes(role),
    canReview: ["tenant_admin", "super_admin", "compliance_reviewer"].includes(role),
    selectSession: vi.fn(),
    navigate: vi.fn(),
    ...overrides
  };
  return { dashboard, ...render(<DashboardProvider value={dashboard}>{ui}</DashboardProvider>) };
}

/** A promise resolved from outside, to control the order in which requests answer. */
export function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}
