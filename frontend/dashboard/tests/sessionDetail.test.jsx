import { expect, test, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SessionDetail from "../src/components/SessionDetail";
import { API, fail, mockApi } from "./helpers";

const base = "/v1/dashboard/sessions/vps_1";
const session = (extra = {}) => ({
  sessionId: "vps_1", status: "approved", resultId: "res_2", customerReference: "cust-9", verificationType: "ID_AND_FACE", isLive: false,
  createdAt: "2026-11-20T09:30:00.000Z", completedAt: "2026-11-20T09:31:00.000Z",
  liveness: { score: 0.91, status: "passed" }, faceMatch: { similarityScore: 0.72, status: "review" },
  decision: { reasonCodes: ["FACE_MATCH_BORDERLINE"] }, ...extra
});
const routes = (extra = {}) => ({
  [`GET ${base}`]: session(),
  [`GET ${base}?resultId=res_1`]: session({ resultId: "res_1", status: "rejected", historicalResult: true, currentStatus: "approved" }),
  [`GET ${base}/results`]: { results: [{ resultId: "res_2", createdAt: "2026-11-20T09:31:00.000Z", attemptId: "attempt-bbbb" }, { resultId: "res_1", createdAt: "2026-11-20T09:20:00.000Z", attemptId: "attempt-aaaa" }] },
  [`GET ${base}/attempts`]: { attemptCount: 2, attempts: [
    { attempt: 1, trigger: "initial", startedAt: "2026-11-20T09:19:00.000Z", events: [{ id: "e1", action: "session.submitted" }, { id: "e2", action: "verification.decided", status: "rejected", reasonCodes: ["LIVENESS_FAILED"] }] },
    { attempt: 2, trigger: "retry", startedAt: "2026-11-20T09:30:00.000Z", events: [{ id: "e3", action: "session.submitted" }, { id: "e4", action: "session.submitted" }] }
  ] },
  [`GET ${base}/evidence`]: { attribution: "consumed", attemptId: "attempt-bbbb", evidence: [{ evidenceId: "ev1", serveUrl: "/v1/evidence/ev1?t=x", fileType: "selfie", createdAt: "2026-11-20T09:30:30.000Z" }] },
  ...extra
});
const open = (onClose = vi.fn()) => ({ onClose, ...render(<div data-testid="shell"><SessionDetail sessionId="vps_1" onClose={onClose} /></div>) });

test("renders as a labelled dialog outside its parent, with scores, reasons, attempts and evidence", async () => {
  mockApi(routes());
  open();
  const dialog = await screen.findByRole("dialog", { name: "Session Detail" });
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  expect(dialog.parentElement).toBe(document.body); // portal: not inside the shell
  expect(screen.getByTestId("shell").contains(dialog)).toBe(false);
  expect(await within(dialog).findByText("cust-9")).toBeTruthy();
  expect(within(dialog).getByText("91%")).toBeTruthy();
  expect(within(dialog).getByText("72%")).toBeTruthy();
  expect(within(dialog).getByText("Face match score in borderline range")).toBeTruthy();
  expect(within(dialog).getByText("Attempts (2)")).toBeTruthy();
  expect(within(dialog).getAllByText("session.submitted")).toHaveLength(3); // two identical events in one attempt keep distinct keys
  const photo = await within(dialog).findByAltText("Selfie");
  expect(photo.getAttribute("src")).toBe(`${API}/v1/evidence/ev1?t=x`);
});

test("closes on Escape, on the close button and on a click outside, but not on a click inside", async () => {
  mockApi(routes());
  const { onClose } = open();
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText("cust-9");
  fireEvent.mouseDown(within(dialog).getByText("cust-9"));
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(document.body, { key: "a" });
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(1);
  await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(onClose).toHaveBeenCalledTimes(2);
  fireEvent.mouseDown(screen.getByTestId("shell"));
  expect(onClose).toHaveBeenCalledTimes(3);
});

test("Escape closes the enlarged photo first and leaves the panel open", async () => {
  mockApi(routes());
  const { onClose } = open();
  const dialog = await screen.findByRole("dialog");
  await userEvent.click(await within(dialog).findByAltText("Selfie"));
  expect(screen.getByAltText("Evidence")).toBeTruthy();
  fireEvent.keyDown(document.body, { key: "Escape" });
  await waitFor(() => expect(screen.queryByAltText("Evidence")).toBeNull());
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("unmounting removes the document listeners", async () => {
  mockApi(routes());
  const { onClose, unmount } = open();
  await screen.findByRole("dialog");
  unmount();
  fireEvent.keyDown(document.body, { key: "Escape" });
  fireEvent.mouseDown(document.body);
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("choosing an earlier result loads that result and its evidence", async () => {
  const api = mockApi(routes({ [`GET ${base}/evidence?resultId=res_1`]: { attribution: "attempt", evidence: [] } }));
  open();
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText("cust-9");
  await userEvent.selectOptions(within(dialog).getByLabelText("Result / Attempt"), "res_1");
  expect(await screen.findByText(/Stored result \| Current session: approved/)).toBeTruthy();
  expect(await screen.findByText("No evidence files captured for this session.")).toBeTruthy();
  expect(api.gets(`${base}?resultId=res_1`)).toBe(1);
  expect(api.gets(`${base}/results`)).toBe(1); // the history list is not refetched when the selection changes
});

test("load failures are shown inside the panel", async () => {
  mockApi(routes({ [`GET ${base}`]: fail(404, "Verification session not found", "SESSION_NOT_FOUND"), [`GET ${base}/results`]: fail(500, "history unavailable") }));
  open();
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText("Verification session not found")).toBeTruthy();
  expect((await within(dialog).findByRole("alert")).textContent).toBe("Result history: history unavailable");
});
