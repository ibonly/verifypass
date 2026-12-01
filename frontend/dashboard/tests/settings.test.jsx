import { expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Settings from "../src/pages/Settings";
import { fail, mockApi, renderInDashboard } from "./helpers";

const range = { min: 1, max: 100 };
const settings = (thresholdOverrides = {}, retentionOverrides = {}) => ({
  thresholds: {
    overrides: thresholdOverrides,
    effective: { liveness: { reject: 0.7, pass: 0.85, autoApprove: 0.9, challengePassApproves: true }, faceMatch: { reject: 0.65, pass: thresholdOverrides.faceMatch?.pass ?? 0.82 } },
    defaults: { liveness: { autoApprove: 0.9 } },
    bounds: { liveness: { rejectMin: 0.3, passMax: 0.99, autoApproveMin: 0.3, autoApproveMax: 1 }, faceMatch: { rejectMin: 0.3, passMax: 0.99 }, risk: { maxFailedAttempts: range, maxIdentitiesPerDevice: range, maxSessionsPerIpPerHour: range } }
  },
  retention: { overrides: retentionOverrides, effective: { rawEvidenceDays: 30, failedSessionDays: 14, ...retentionOverrides }, bounds: { rawEvidenceDays: { min: 1, max: 365 }, failedSessionDays: { min: 1, max: 90 } } }
});
const key = (id, status) => ({ id, prefix: `vp_sec_test_${id}`, keyType: "secret", isLive: false, status, createdAt: "2026-11-20T10:00:00Z" });

/** A server that stores what is saved and returns it on the next GET, like the real one. */
function server({ keys = [] } = {}) {
  let thresholds = {}, retention = {};
  const api = mockApi({
    "GET /v1/settings": () => settings(thresholds, retention),
    "PUT /v1/settings/thresholds": ({ body }) => { thresholds = body; return { success: true }; },
    "PUT /v1/settings/retention": ({ body }) => { retention = body; return { success: true }; },
    "GET /v1/settings/api-keys": () => ({ keys })
  });
  return { api, keys };
}
const facePass = () => screen.getByLabelText(/Face match: pass at or above/);
const rawDays = () => screen.getByLabelText(/Raw evidence retention/);

test("both forms render when neither has an override (their keys must differ)", async () => {
  server();
  renderInDashboard(<Settings />);
  expect(await screen.findByRole("heading", { name: "Decision thresholds (risk rules)" })).toBeTruthy();
  expect(screen.getAllByRole("heading", { name: "Data retention" })).toHaveLength(1);
  expect(screen.getAllByRole("button", { name: "Save thresholds" })).toHaveLength(1);
  expect(facePass().value).toBe("");
  expect(screen.getByText(/face match 0.65–0.82/)).toBeTruthy();
});

test("saved thresholds stay in the form, and an unsaved retention edit survives", async () => {
  const { api } = server();
  renderInDashboard(<Settings />);
  await userEvent.type(await screen.findByLabelText(/Face match: pass at or above/), "0.8");
  await userEvent.type(rawDays(), "45");
  await userEvent.click(screen.getByRole("button", { name: "Save thresholds" }));
  expect(await screen.findByText("Thresholds saved — applied to the next verification.")).toBeTruthy();
  await screen.findByText(/face match 0.65–0.8\./); // the reloaded server values are on screen
  expect(facePass().value).toBe("0.8"); // regression: the form used to snap back to the old value
  expect(rawDays().value).toBe("45");
  expect(api.calls.find(c => c.method === "PUT").body).toEqual({ faceMatch: { pass: 0.8 } });
  expect(api.writes()).toEqual(["PUT /v1/settings/thresholds"]);
});

test("saved retention stays in the form", async () => {
  const { api } = server();
  renderInDashboard(<Settings />);
  await userEvent.type(await screen.findByLabelText(/Raw evidence retention/), "45");
  await userEvent.click(screen.getByRole("button", { name: "Save retention" }));
  expect(await screen.findByText("Retention policy saved.")).toBeTruthy();
  await screen.findByText(/effective 45/);
  expect(rawDays().value).toBe("45"); // regression: the fields used to go blank after a save
  expect(api.calls.find(c => c.method === "PUT").body).toEqual({ rawEvidenceDays: 45 });
});

test("the form follows the server when it stores a different value than was typed", async () => {
  const { api } = server();
  // the server rounds: what comes back is not what was sent
  api.routes["PUT /v1/settings/retention"] = () => { api.routes["GET /v1/settings"] = settings({}, { rawEvidenceDays: 60 }); return { success: true }; };
  renderInDashboard(<Settings />);
  await userEvent.type(await screen.findByLabelText(/Raw evidence retention/), "59");
  await userEvent.click(screen.getByRole("button", { name: "Save retention" }));
  await waitFor(() => expect(rawDays().value).toBe("60"));
});

test("a rejected save shows the reason and keeps what was typed", async () => {
  const { api } = server();
  api.routes["PUT /v1/settings/thresholds"] = fail(400, "Invalid settings: faceMatch.pass must be <= 0.99");
  renderInDashboard(<Settings />);
  await userEvent.type(await screen.findByLabelText(/Face match: pass at or above/), "5");
  await userEvent.click(screen.getByRole("button", { name: "Save thresholds" }));
  expect(await screen.findByText("Error: Invalid settings: faceMatch.pass must be <= 0.99")).toBeTruthy();
  expect(facePass().value).toBe("5");
});

test("only the fields that were set are sent; the challenge checkbox follows the effective value until changed", async () => {
  const { api } = server();
  renderInDashboard(<Settings />);
  const box = await screen.findByRole("checkbox");
  expect(box.checked).toBe(true);
  await userEvent.click(box);
  await userEvent.type(screen.getByLabelText(/Max failed attempts/), "4");
  await userEvent.click(screen.getByRole("button", { name: "Save thresholds" }));
  await screen.findByText(/Thresholds saved/);
  expect(api.calls.find(c => c.method === "PUT").body).toEqual({ liveness: { challengePassApproves: false }, maxFailedAttempts: 4 });
});

test("API keys: create shows the key once; revoke and delete ask first", async () => {
  const { api, keys } = server({ keys: [key("a1", "active"), key("b2", "revoked")] });
  api.routes["POST /v1/settings/api-keys"] = ({ body }) => { keys.push(key("c3", "active")); return { key: `vp_sec_test_FULLSECRET_${body.keyType}` }; };
  api.routes["POST /v1/settings/api-keys/a1/revoke"] = () => { keys[0].status = "revoked"; return {}; };
  api.routes["DELETE /v1/settings/api-keys/b2"] = () => { keys.splice(1, 1); return {}; };
  renderInDashboard(<Settings />);
  const row = async (prefix) => (await screen.findByText(`${prefix}…`)).closest("tr");

  await userEvent.click(await screen.findByRole("button", { name: "+ Create key" }));
  expect(await screen.findByText("vp_sec_test_FULLSECRET_secret")).toBeTruthy();
  expect(await row("vp_sec_test_c3")).toBeTruthy();

  // revoke: first click only asks
  await userEvent.click(within(await row("vp_sec_test_a1")).getByRole("button", { name: "Revoke" }));
  expect(api.writes()).toEqual(["POST /v1/settings/api-keys"]);
  await userEvent.click(within(await row("vp_sec_test_a1")).getByRole("button", { name: "Cancel" }));
  await userEvent.click(within(await row("vp_sec_test_a1")).getByRole("button", { name: "Revoke" }));
  await userEvent.click(within(await row("vp_sec_test_a1")).getByRole("button", { name: "Yes, revoke" }));
  await waitFor(() => expect(api.writes()).toContain("POST /v1/settings/api-keys/a1/revoke"));

  await userEvent.click(within(await row("vp_sec_test_b2")).getByRole("button", { name: "🗑 Delete" }));
  await userEvent.click(within(await row("vp_sec_test_b2")).getByRole("button", { name: "Yes, delete" }));
  await waitFor(() => expect(screen.queryByText("vp_sec_test_b2…")).toBeNull());
  expect(api.writes().filter(w => w.startsWith("DELETE"))).toEqual(["DELETE /v1/settings/api-keys/b2"]);
});

test("a failed settings load shows the error", async () => {
  mockApi({ "GET /v1/settings": fail(403, "Not allowed", "FORBIDDEN"), "GET /v1/settings/api-keys": { keys: [] } });
  renderInDashboard(<Settings />);
  expect(await screen.findByText("Not allowed")).toBeTruthy();
});
