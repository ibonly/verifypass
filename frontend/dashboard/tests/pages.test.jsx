import { expect, test, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Overview from "../src/pages/Overview";
import Sessions from "../src/pages/Sessions";
import ReviewQueue from "../src/pages/ReviewQueue";
import Reports from "../src/pages/Reports";
import Webhooks from "../src/pages/Webhooks";
import { fail, mockApi, renderInDashboard } from "./helpers";

// ---- Overview ----

test("Overview: totals, and in-progress adds started and created", async () => {
  mockApi({ "GET /v1/dashboard/stats": { total: 12, byStatus: { approved: 5, rejected: 2, manual_review: 1, started: 3, created: 1 }, avgCompletionSeconds: null } });
  renderInDashboard(<Overview />);
  const card = async (label) => (await screen.findByText(label)).parentElement.firstChild.textContent;
  expect(await card("Total")).toBe("12");
  expect(await card("In Progress")).toBe("4");
  expect(screen.getByText("—")).toBeTruthy();
});

// ---- Sessions ----

const sessions = [
  { sessionId: "vps_a", customerReference: "cust-1", status: "approved", riskLevel: "low", createdAt: "2026-11-20T09:30:00.000Z" },
  { sessionId: "vps_b", customerReference: null, status: "rejected", riskLevel: null, createdAt: "2026-11-21T09:30:00.000Z" }
];

test("Sessions: a row opens the panel by click or Enter; the filter refetches", async () => {
  const api = mockApi({ "GET /v1/dashboard/sessions": { sessions }, "GET /v1/dashboard/sessions?status=rejected": { sessions: [sessions[1]] } });
  const { dashboard } = renderInDashboard(<Sessions />);
  const row = (await screen.findByText("vps_a")).closest("tr");
  expect(row.tabIndex).toBe(0);
  await userEvent.click(row);
  fireEvent.keyDown(row, { key: "Enter" });
  fireEvent.keyDown(row, { key: "a" });
  expect(dashboard.selectSession.mock.calls).toEqual([["vps_a"], ["vps_a"]]);
  await userEvent.selectOptions(screen.getByRole("combobox"), "rejected");
  await waitFor(() => expect(screen.queryByText("vps_a")).toBeNull());
  expect(screen.getByText("vps_b")).toBeTruthy();
  expect(api.calls.map(c => c.path)).toEqual(["/v1/dashboard/sessions", "/v1/dashboard/sessions?status=rejected"]);
});

test("Sessions: empty list and load error", async () => {
  mockApi({ "GET /v1/dashboard/sessions": { sessions: [] } });
  const first = renderInDashboard(<Sessions />);
  expect(await screen.findByText("No sessions found.")).toBeTruthy();
  first.unmount();
  mockApi({ "GET /v1/dashboard/sessions": fail(500, "database unavailable") });
  renderInDashboard(<Sessions />);
  expect(await screen.findByText("database unavailable")).toBeTruthy();
});

// ---- Manual Review ----

const reviewCase = (id) => ({ sessionId: id, customerReference: `ref-${id}`, status: "manual_review", riskLevel: "medium", verificationType: "FACE_ONLY", attemptNumber: 2,
  scores: { liveness: 0.812, faceMatch: null }, reasonCodes: ["LIVENESS_BORDERLINE"] });

test("Manual Review: a decision is sent once with that case's note, then the queue reloads", async () => {
  const cases = [reviewCase("vps_1"), reviewCase("vps_2")];
  const api = mockApi({ "GET /v1/manual-review": () => ({ cases: [...cases] }) });
  api.routes["POST /v1/manual-review/vps_2/decision"] = () => { cases.pop(); return { success: true }; };
  const { dashboard } = renderInDashboard(<ReviewQueue />, { role: "compliance_reviewer" });
  const card = async (ref) => (await screen.findByRole("heading", { name: ref })).parentElement;
  expect(within(await card("ref-vps_1")).getByText("81.2%")).toBeTruthy();
  expect(within(await card("ref-vps_1")).getByText("Liveness score in borderline range")).toBeTruthy();
  await userEvent.type(within(await card("ref-vps_1")).getByPlaceholderText(/Review note/), "note for one");
  await userEvent.type(within(await card("ref-vps_2")).getByPlaceholderText(/Review note/), "note for two");
  await userEvent.click(within(await card("ref-vps_2")).getByRole("button", { name: "Reject" }));
  await waitFor(() => expect(screen.queryByRole("heading", { name: "ref-vps_2" })).toBeNull());
  expect(api.writes()).toEqual(["POST /v1/manual-review/vps_2/decision"]);
  expect(api.calls.find(c => c.method === "POST").body).toEqual({ decision: "rejected", note: "note for two" });
  expect(within(await card("ref-vps_1")).getByPlaceholderText(/Review note/).value).toBe("note for one"); // the other case keeps its draft
  await userEvent.click(within(await card("ref-vps_1")).getByRole("button", { name: "Full session details" }));
  expect(dashboard.selectSession).toHaveBeenCalledWith("vps_1");
});

test("Manual Review: a refused decision is reported and the case stays; an empty queue says so", async () => {
  const api = mockApi({ "GET /v1/manual-review": { cases: [reviewCase("vps_1")] }, "POST /v1/manual-review/vps_1/decision": fail(409, "A second approver is required") });
  const first = renderInDashboard(<ReviewQueue />);
  await userEvent.click(await screen.findByRole("button", { name: "Approve" }));
  await waitFor(() => expect(window.alert).toHaveBeenCalledWith("A second approver is required"));
  expect(screen.getByRole("heading", { name: "ref-vps_1" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Approve" }).disabled).toBe(false);
  expect(api.writes()).toHaveLength(1);
  first.unmount();
  mockApi({ "GET /v1/manual-review": { cases: [] } });
  renderInDashboard(<ReviewQueue />);
  expect(await screen.findByText("No cases waiting for review. 🎉")).toBeTruthy();
});

// ---- Reports ----

test("Reports: every CSV button downloads its own report for the selected window", async () => {
  vi.useFakeTimers({ toFake: ["Date"] }); // only the clock: the file name carries today's date
  vi.setSystemTime(new Date("2026-11-30T12:00:00Z"));
  URL.createObjectURL = vi.fn(() => "blob:report");
  URL.revokeObjectURL = vi.fn();
  const saved = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function () { saved.push(this.download); });
  const api = mockApi({
    "GET /v1/reports/volume": { days: [{ date: "2026-11-29", total: 4, approved: 3, rejected: 1 }] },
    "GET /v1/reports/rejection-reasons": { reasons: [{ reasonCode: "LIVENESS_FAILED", count: 2 }] },
    "GET /v1/reports/usage": { months: [{ month: "2026-11", billable: 7, total: 9, faceCompares: 4, byType: { FACE_ONLY: 9 } }] },
    ...Object.fromEntries(["risk-events", "audit-log", "webhook-failures", "score-distribution"].map(n => [`GET /v1/reports/${n}`, {}]))
  });
  renderInDashboard(<Reports />);
  expect(await screen.findByText("7 billable")).toBeTruthy();
  expect(screen.getByText("· 4 face compares")).toBeTruthy();
  expect(await screen.findByText("Liveness check failed")).toBeTruthy();
  await userEvent.selectOptions(screen.getByRole("combobox"), "7");
  await waitFor(() => expect(api.gets("/v1/reports/volume?days=7")).toBe(1));
  expect(api.gets("/v1/reports/usage")).toBe(1); // usage does not depend on the window
  const names = ["volume", "rejection-reasons", "risk-events", "audit-log", "webhook-failures", "usage", "score-distribution"];
  for (const name of names) await userEvent.click(screen.getByRole("button", { name: `⬇ ${name}.csv` }));
  await waitFor(() => expect(saved).toHaveLength(7));
  expect(saved).toEqual(names.map(n => `verifypass-${n}-2026-11-30.csv`));
  expect(api.calls.filter(c => c.path.includes("format=csv")).map(c => c.path)).toEqual(names.map(n => `/v1/reports/${n}?days=7&format=csv`));
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(7);
});

test("Reports: a failed download is reported", async () => {
  mockApi({ "GET /v1/reports/volume": { days: [] }, "GET /v1/reports/rejection-reasons": { reasons: [] }, "GET /v1/reports/usage": { months: [] }, "GET /v1/reports/audit-log": fail(403, "Not allowed") });
  renderInDashboard(<Reports />);
  expect(await screen.findByText("No usage yet.")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "⬇ audit-log.csv" }));
  await waitFor(() => expect(window.alert).toHaveBeenCalledWith("Download failed (HTTP 403)"));
});

// ---- Webhooks ----

const delivery = (eventId, status, extra = {}) => ({ eventId, event: "verification.completed", status, attempts: 1, lastStatusCode: status === "delivered" ? 200 : 500, deliveredAt: status === "delivered" ? "2026-11-30T10:00:00.000Z" : null, nextAttemptAt: null, lastError: status === "delivered" ? null : "connect ECONNREFUSED 203.0.113.9:443 after three tries", ...extra });
const hooks = (extra = {}) => ({ tenant: { companyName: "Demo", tenantUid: "tnt_demo" }, webhookUrl: "https://hooks.example.com/vp", deliveries: [delivery("evt_ok", "delivered"), delivery("evt_bad", "failed"), delivery("evt_done", "exhausted")], ...extra });
const deliveriesPath = "/v1/dashboard/webhook-deliveries";

test("Webhooks: save URL, send a test and retry a delivery each send one request", async () => {
  const api = mockApi({
    [`GET ${deliveriesPath}`]: hooks(),
    "PUT /v1/onboarding/webhook": { secret: "whsec_NEW" },
    "POST /v1/onboarding/webhooks/test": { eventId: "evt_test" },
    "POST /v1/onboarding/webhooks/evt_bad/retry": { success: true }
  });
  renderInDashboard(<Webhooks />);
  expect(await screen.findByText("https://hooks.example.com/vp")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Delivery log (3 total)" })).toBeTruthy();

  await userEvent.type(screen.getByPlaceholderText("https://your-server.com/webhook"), "https://new.example.com/hook");
  await userEvent.click(screen.getByRole("button", { name: "Save & rotate secret" }));
  expect(await screen.findByText("Webhook configured. Signing secret (save now): whsec_NEW")).toBeTruthy();
  expect(api.calls.find(c => c.method === "PUT").body).toEqual({ url: "https://new.example.com/hook" });

  await userEvent.click(screen.getByRole("button", { name: "Send test webhook" }));
  expect(await screen.findByText("Test queued (evt_test). The delivery log updates automatically.")).toBeTruthy();

  const failedRow = screen.getByText("evt_bad").closest("tr");
  const shortError = within(failedRow).getByText(/^connect ECONNREFUSED/); // long errors are cut to 40 characters, full text in the tooltip
  const fullError = "connect ECONNREFUSED 203.0.113.9:443 after three tries";
  expect(shortError.textContent).toBe(`${fullError.slice(0, 40)}…`);
  expect(shortError.getAttribute("title")).toBe(fullError);
  expect(within(screen.getByText("evt_ok").closest("tr")).queryByRole("button", { name: "Retry" })).toBeNull();
  await userEvent.click(within(failedRow).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(api.writes()).toEqual(["PUT /v1/onboarding/webhook", "POST /v1/onboarding/webhooks/test", "POST /v1/onboarding/webhooks/evt_bad/retry"]));
});

test("Webhooks: status filter, refused URL, and no test button without a URL", async () => {
  const api = mockApi({ [`GET ${deliveriesPath}`]: hooks(), "PUT /v1/onboarding/webhook": fail(400, "url: must be a public https URL") });
  const first = renderInDashboard(<Webhooks />);
  await screen.findByText("evt_ok");
  await userEvent.selectOptions(screen.getByRole("combobox"), "failed");
  expect(screen.queryByText("evt_ok")).toBeNull();
  expect(screen.getByText("evt_bad")).toBeTruthy();
  await userEvent.selectOptions(screen.getByRole("combobox"), "skipped");
  expect(screen.getByText("No skipped deliveries.")).toBeTruthy();
  expect(api.gets(deliveriesPath)).toBe(1); // filtering is local
  await userEvent.type(screen.getByPlaceholderText("https://your-server.com/webhook"), "https://10.0.0.1/hook");
  await userEvent.click(screen.getByRole("button", { name: "Save & rotate secret" }));
  expect(await screen.findByText("url: must be a public https URL")).toBeTruthy();
  first.unmount();

  mockApi({ [`GET ${deliveriesPath}`]: hooks({ webhookUrl: null, deliveries: [] }) });
  renderInDashboard(<Webhooks />);
  expect(await screen.findByText("No webhook URL configured yet.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Send test webhook" }).disabled).toBe(true);
});

test("Webhooks: a non-admin can read the log but not change anything", async () => {
  mockApi({ [`GET ${deliveriesPath}`]: hooks() });
  renderInDashboard(<Webhooks />, { role: "developer" });
  await screen.findByText("evt_bad");
  expect(screen.queryByRole("button", { name: "Save & rotate secret" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Send test webhook" })).toBeNull();
  expect(within(screen.getByText("evt_bad").closest("tr")).getByRole("button", { name: "Retry" }).disabled).toBe(true);
});

test("Webhooks: the log refreshes every 5 seconds and stops when the page is left", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const api = mockApi({ [`GET ${deliveriesPath}`]: hooks() });
  const view = renderInDashboard(<Webhooks />);
  await screen.findByText("evt_ok");
  expect(api.gets(deliveriesPath)).toBe(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(api.gets(deliveriesPath)).toBe(3);
  view.unmount();
  await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
  expect(api.gets(deliveriesPath)).toBe(3);
});
