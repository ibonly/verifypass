import { expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import FaceCompare from "../src/pages/FaceCompare";
import { fail, mockApi, renderInDashboard } from "./helpers";

const print = { source: "base64", bytes: 28829, sha256: "8c690d9022722ba8420b14cd8ab28ceddf76b0d207896c023715d17a4f980ec2" };
const A = "https://cdn.example.com/a.jpg", B = "https://cdn.example.com/b.jpg";
const call = (id, extra) => ({
  id, createdAt: "2026-11-30T10:00:00.000Z", mode: "pair", outcome: "matched", score: 0.756, errorCode: null, detail: null, comparisons: 1,
  hosts: "cdn.example.com", referenceSessionId: null, apiKey: "key:vp_sec_test_ab12", ipAddress: "203.0.113.7", provider: "onnx", modelVersion: null,
  field: null, thresholds: { reject: 0.28, pass: 0.42 }, images: null, request: null, revalidationOf: null, reviewDecision: null, reviews: [], ...extra
});
const calls = () => [
  call("c1", { images: [{ label: "image1Url", url: A, count: 1, widthPx: 200, rotated: 0 }, { label: "image2Url", url: B, count: 1, widthPx: 180, rotated: 90 }], request: { image1Url: A, image2Url: B } }),
  call("c2", { outcome: "error", score: null, errorCode: "MULTIPLE_FACES_DETECTED", detail: "image2Url: 2 faces detected", field: "image2Url", request: { image1Url: A, image2Url: B } }),
  call("c3", { outcome: "error", score: null, errorCode: "VALIDATION_ERROR", detail: "image2Url: must be a public host", request: { image1Url: A, image2Url: "https://169.254.169.254/x" } }),
  call("c4", { images: [{ label: "image1Base64", url: null, count: 1, widthPx: 151, rotated: 0, ...print }, { label: "image2Url", url: B, count: 1, widthPx: 180, rotated: 0 }], request: { image1Base64: print, image2Url: B } }),
  call("c5", { mode: "session", outcome: "review", score: 0.35, referenceSessionId: "vps_ref", images: [{ label: "image1Url", url: A, count: 1 }, { label: "session selfie", url: null, count: 1 }], request: { image1Url: A, sessionId: "vps_ref" } })
];
const log = (list = calls()) => ({ calls: list, byOutcome: { matched: 2, error: 2, review: 1 }, comparisons: 3, config: { provider: "onnx", thresholds: { reject: 0.28, pass: 0.42 }, maxCandidates: 10, maxImageBytes: 8 * 1024 * 1024 } });
const path = "/v1/reports/face-compares";

async function expand(index) {
  const toggles = await screen.findAllByRole("button", { expanded: false });
  await userEvent.click(toggles[index]);
  return screen.getByRole("button", { expanded: true }).closest("tr").nextElementSibling;
}
const thumbs = (detail) => within(detail).queryAllByRole("img").map(i => i.getAttribute("alt"));

test("summary, integration reference and the call log render from one request", async () => {
  const api = mockApi({ [`GET ${path}`]: log() });
  renderInDashboard(<FaceCompare />);
  expect(await screen.findByText("comparisons (metered)")).toBeTruthy();
  expect(screen.getByText(/score below 0.28 is not_matched, 0.42 or above is matched/)).toBeTruthy();
  expect(screen.getByText(/image1Base64":"\/9j\/4AAQ/)).toBeTruthy();
  expect(screen.getAllByRole("button", { expanded: false })).toHaveLength(5);
  expect(api.gets(path)).toBe(1);
  await userEvent.selectOptions(screen.getByRole("combobox"), "7");
  await waitFor(() => expect(api.calls.at(-1).path).toBe(`${path}?days=7`));
});

test("thumbnails load only for images the server fetched", async () => {
  mockApi({ [`GET ${path}`]: log() });
  renderInDashboard(<FaceCompare />);
  expect(thumbs(await expand(0))).toEqual(["image1Url", "image2Url"]);
  await userEvent.click(screen.getByRole("button", { expanded: true }));
  // multi-face failure on a pair: both URLs were fetched before the faces were counted
  expect(thumbs(await expand(1))).toEqual(["image1Url", "image2Url"]);
  await userEvent.click(screen.getByRole("button", { expanded: true }));
  // a URL the server refused is never loaded by the reviewer's browser
  const refused = await expand(2);
  expect(thumbs(refused)).toEqual([]);
  expect(within(refused).getAllByText("Not loaded: this image failed")).toHaveLength(2);
  expect(within(refused).getByText("https://169.254.169.254/x")).toBeTruthy();
});

test("a base64 image shows size and hash, and the call cannot be revalidated", async () => {
  mockApi({ [`GET ${path}`]: log() });
  renderInDashboard(<FaceCompare />);
  const detail = await expand(3);
  expect(thumbs(detail)).toEqual(["image2Url"]);
  expect(within(detail).getByText("Sent as base64: not stored")).toBeTruthy();
  expect(within(detail).getByText("29 KB · sha256 8c690d9022722ba8…")).toBeTruthy();
  const revalidate = within(detail).getByRole("button", { name: "Revalidate" });
  expect(revalidate.disabled).toBe(true);
  expect(revalidate.getAttribute("title")).toMatch(/Sent as base64/);
});

test("a decision needs a note, is sent once, and the log reloads with the review", async () => {
  const api = mockApi({ [`GET ${path}`]: log() });
  api.routes["POST /v1/manual-review/face-compares/c1/decision"] = ({ body }) => {
    const list = calls();
    list[0] = { ...list[0], reviewDecision: body.decision, reviews: [{ id: "r1", decision: body.decision, note: body.note, reviewer: "rev@demo.test", createdAt: "2026-11-30T11:00:00.000Z" }] };
    api.routes[`GET ${path}`] = log(list);
    return { success: true };
  };
  renderInDashboard(<FaceCompare />);
  const detail = await expand(0);
  const reject = within(detail).getByRole("button", { name: "Reject" });
  expect(reject.disabled).toBe(true);
  await userEvent.type(within(detail).getByLabelText("Review note"), "not the same person");
  await userEvent.click(reject);
  expect((await screen.findByRole("status")).textContent).toBe("Recorded: rejected");
  expect(await screen.findByText(/rev@demo.test · .* — not the same person/)).toBeTruthy();
  expect(api.writes()).toEqual(["POST /v1/manual-review/face-compares/c1/decision"]);
  expect(api.calls.find(c => c.method === "POST").body).toEqual({ decision: "rejected", note: "not the same person" });
  expect(screen.getByLabelText("Review note").value).toBe("");
});

test("revalidate reports the new result; a failed rerun shows the reason", async () => {
  const api = mockApi({ [`GET ${path}`]: log(), "POST /v1/manual-review/face-compares/c1/revalidate": { success: true, result: { status: "matched", score: 0.7561 } } });
  renderInDashboard(<FaceCompare />);
  const detail = await expand(0);
  await userEvent.click(within(detail).getByRole("button", { name: "Revalidate" }));
  expect((await screen.findByRole("status")).textContent).toBe("Revalidated: matched (score 0.756). See the new row at the top of the log.");
  api.routes["POST /v1/manual-review/face-compares/c1/revalidate"] = fail(400, "image1Url: image host returned HTTP 404");
  await userEvent.click(screen.getByRole("button", { name: "Revalidate" }));
  expect((await screen.findByRole("alert")).textContent).toBe("image1Url: image host returned HTTP 404");
  expect(api.writes()).toHaveLength(2);
});

test("roles: a reader has no review controls; only an admin gets the settings link; the session link opens the panel", async () => {
  mockApi({ [`GET ${path}`]: log() });
  const reader = renderInDashboard(<FaceCompare />, { role: "auditor" });
  const detail = await expand(4);
  expect(within(detail).queryByRole("button", { name: "Approve" })).toBeNull();
  expect(within(detail).getByText("Stored session selfie (open the session)")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "manage keys in Settings" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "vps_ref" }));
  expect(reader.dashboard.selectSession).toHaveBeenCalledWith("vps_ref");
  reader.unmount();

  const admin = renderInDashboard(<FaceCompare />, { role: "tenant_admin" });
  await userEvent.click(await screen.findByRole("button", { name: "manage keys in Settings" }));
  expect(admin.dashboard.navigate).toHaveBeenCalledWith("settings");
});

test("an empty window and a failed load", async () => {
  mockApi({ [`GET ${path}`]: log([]) });
  const first = renderInDashboard(<FaceCompare />);
  expect(await screen.findByText("No face compare calls in this window.")).toBeTruthy();
  first.unmount();
  mockApi({ [`GET ${path}`]: fail(403, "Not allowed", "FORBIDDEN") });
  renderInDashboard(<FaceCompare />);
  expect((await screen.findByRole("alert")).textContent).toBe("Not allowed");
});
