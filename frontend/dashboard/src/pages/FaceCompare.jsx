import { Fragment, useState } from "react";
import { api, apiDownload } from "../api";
import { PRIMARY, STATUS_COLORS } from "../constants";
import { useData } from "../hooks/useData";
import { useDashboard } from "../context/DashboardContext";
import { StatusPill, Card, Spinner } from "../components/ui";

const FC_ERRORS = [
  ["400", "VALIDATION_ERROR", "Bad or missing URL or base64, both sent for one image, image host error, not an image, over the size limit"],
  ["401", "INVALID_API_KEY", "Missing key, or a public key (a secret key is required)"],
  ["404", "SESSION_NOT_FOUND / NOT_FOUND", "sessionId is not yours, or the session has no stored selfie"],
  ["422", "MULTIPLE_FACES_DETECTED", "An image holds more than one face (details.field, details.faceCount)"],
  ["429", "RATE_LIMITED", "20 calls/min single, 5 calls/min batch, per tenant (Retry-After header)"],
  ["503", "PROVIDER_UNAVAILABLE", "Face engine down; retry later"]
];

// Static styles and helpers live at module scope: created once, not on every render, and shared by both components.
const pre = { background: "#111827", color: "#E5E7EB", padding: 12, borderRadius: 8, fontSize: 12, overflowX: "auto", margin: "0 0 12px" };
const th = { textAlign: "left", padding: "6px 8px", color: "#6B7280", fontWeight: 600, fontSize: 12, borderBottom: "1px solid #E5E7EB", whiteSpace: "nowrap" };
const td = { padding: "6px 8px", borderBottom: "1px solid #F3F4F6", fontSize: 13, verticalAlign: "top" };
const btn = { padding: "8px 12px", borderRadius: 6, border: "1px solid #D1D5DB", background: "#fff", fontSize: 13, cursor: "pointer" };
const curl = (path, body) => `curl -X POST ${__VP_API_BASE__}${path} \\\n  -H "Authorization: Bearer $VERIFYPASS_SECRET_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '${body}'`;

function FaceCompare() {
  const { isAdmin, selectSession, navigate } = useDashboard();
  const [days, setDays] = useState(30);
  const [open, setOpen] = useState(null); // id of the expanded call
  const { data, error, reload } = useData(`/v1/reports/face-compares?days=${days}`);
  const cfg = data?.config;

  return (
    <>
      <h2 style={{ marginTop: 0 }}>Face Compare</h2>
      {error && <p role="alert" style={{ color: "#DC2626" }}>{error.message}</p>}

      <Card title="Integration">
        <p style={{ fontSize: 13, color: "#374151", marginTop: 0 }}>
          Compares two face photos from your server. Each photo is an https URL or base64. Authenticate with a <strong>secret</strong> API key
          {isAdmin ? <> (<button type="button" onClick={() => navigate("settings")} style={{ background: "none", border: 0, padding: 0, color: PRIMARY, cursor: "pointer", fontSize: 13 }}>manage keys in Settings</button>)</> : " (ask an admin for one)"}.
          Never call it from a browser or mobile app.
        </p>
        <p role="note" style={{ fontSize: 13, background: "#FEF3C7", color: "#92400E", padding: 10, borderRadius: 6 }}>
          No liveness check runs. A photo of a person matches that person. "matched" is a similarity verdict, not an identity verification.
        </p>
        <h4 style={{ margin: "12px 0 6px", fontSize: 13 }}>Two images</h4>
        <pre style={pre}>{curl("/v1/face-compare", '{"image1Url":"https://example.com/a.jpg","image2Url":"https://example.com/b.jpg"}')}</pre>
        <h4 style={{ margin: "12px 0 6px", fontSize: 13 }}>Base64 images (against base64 or a URL)</h4>
        <pre style={pre}>{curl("/v1/face-compare", '{"image1Base64":"/9j/4AAQ...","image2Base64":"/9j/4AAQ..."}') + "\n\n" + curl("/v1/face-compare", '{"image1Base64":"/9j/4AAQ...","image2Url":"https://example.com/b.jpg"}')}</pre>
        <h4 style={{ margin: "12px 0 6px", fontSize: 13 }}>Image against the selfie of an approved session</h4>
        <pre style={pre}>{curl("/v1/face-compare", '{"image1Url":"https://example.com/a.jpg","sessionId":"vps_..."}')}</pre>
        <h4 style={{ margin: "12px 0 6px", fontSize: 13 }}>One image against up to {cfg?.maxCandidates ?? 10} candidates</h4>
        <pre style={pre}>{curl("/v1/face-compare/batch", '{"imageUrl":"https://example.com/a.jpg","candidateUrls":["https://example.com/b.jpg","https://example.com/c.jpg"]}')}</pre>
        <h4 style={{ margin: "12px 0 6px", fontSize: 13 }}>Response</h4>
        <pre style={pre}>{`{
  "status": "matched",            // matched | review | not_matched | no_face
  "score": 0.69,                  // null when status is no_face
  "warnings": [],                 // NO_FACE_*, ROTATED_*, SMALL_FACE_*
  "reference": "url",             // url | base64 | session (how image 2 was given)
  "faces": { "image1": { "count": 1, "widthPx": 310, "rotated": 0 }, "image2": { ... } },
  "thresholds": { "reject": ${cfg?.thresholds.reject ?? "…"}, "pass": ${cfg?.thresholds.pass ?? "…"} },
  "provider": "${cfg?.provider ?? "…"}", "modelVersion": null
}
// batch: { "bestMatch": 0 | null, "probe": {...}, "results": [...], ... }
//   result: { "index", "status", "score", "warnings", "face" }
//   failed: { "index", "status": "error", "score": null, "error": { "code", "message" } }`}</pre>
        <ul style={{ fontSize: 13, color: "#374151", paddingLeft: 18, margin: "0 0 12px" }}>
          <li><strong>Your thresholds:</strong> score below {cfg?.thresholds.reject ?? "…"} is not_matched, {cfg?.thresholds.pass ?? "…"} or above is matched, between is review{isAdmin ? " (face match thresholds in Settings)" : ""}. Engine: {cfg?.provider ?? "…"}.</li>
          <li><strong>Images:</strong> https URL on port 443, public host, no redirects, JPEG / PNG / WebP, up to {cfg ? cfg.maxImageBytes / 1024 / 1024 : 8}MB, fetched within 8 s. Or base64 of the same formats in <code>image1Base64</code> / <code>image2Base64</code> (batch probe: <code>imageBase64</code>; candidates are URLs only), one source per image; a data URI prefix is allowed. The whole request must stay under 6MB, about 4MB of image data in total.</li>
          <li><strong>Faces:</strong> exactly one face per image. Send upright photos: a sideways photo can return not_matched for the same person.</li>
          <li><strong>Privacy:</strong> images are not stored. The log below keeps the image URLs you sent, so reviewers can open them; do not send URLs whose access tokens must stay secret. For a base64 image it keeps only the size and SHA-256, so that image cannot be viewed or revalidated later.</li>
        </ul>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr><th style={th}>HTTP</th><th style={th}>Code</th><th style={th}>When</th></tr></thead>
          <tbody>{FC_ERRORS.map(([http, code, when]) => (
            <tr key={code}><td style={td}>{http}</td><td style={td}><code style={{ fontSize: 12 }}>{code}</code></td><td style={td}>{when}</td></tr>
          ))}</tbody>
        </table>
      </Card>

      <div style={{ marginBottom: 12, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <select aria-label="Log window" value={days} onChange={(e) => { setOpen(null); setDays(Number(e.target.value)); }} style={{ padding: 8, borderRadius: 6, border: "1px solid #D1D5DB" }}>
          <option value={1}>Last 24 hours</option>
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
          <option value={90}>Last 90 days</option>
        </select>
        <button type="button" onClick={() => { setOpen(null); reload(); }} style={btn}>Refresh</button>
        <button type="button" style={btn} onClick={() => apiDownload(`/v1/reports/face-compares?days=${days}&format=csv`, `verifypass-face-compares-${new Date().toISOString().slice(0, 10)}.csv`).catch((e) => alert(e.message))}>
          ⬇ face-compares.csv
        </button>
      </div>

      <Card title="Summary">
        {!data && !error && <Spinner />}
        {data && (
          <div style={{ display: "flex", gap: 20, flexWrap: "wrap", fontSize: 13, alignItems: "center" }}>
            <span><strong style={{ fontSize: 20 }}>{data.calls.length}</strong> calls</span>
            <span><strong style={{ fontSize: 20 }}>{data.comparisons}</strong> comparisons (metered)</span>
            {Object.entries(data.byOutcome).map(([o, n]) => <span key={o}><StatusPill status={o} /> {n}</span>)}
            {data.calls.length >= 500 && <span style={{ color: "#6B7280" }}>Showing the newest 500 calls.</span>}
          </div>
        )}
      </Card>

      <Card title="Call log (select a call for image details)">
        {data && data.calls.length === 0 && <p style={{ color: "#6B7280" }}>No face compare calls in this window.</p>}
        {data && data.calls.length > 0 && (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead><tr>{["Time", "Mode", "Outcome", "Score", "Detail", "Image hosts", "API key", "IP"].map((h) => <th key={h} style={th}>{h}</th>)}</tr></thead>
              <tbody>
                {data.calls.map((c) => (
                  <Fragment key={c.id}>
                  <tr style={{ background: open === c.id ? "#F5F3FF" : undefined }}>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>
                      <button type="button" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}
                        style={{ background: "none", border: 0, padding: 0, color: PRIMARY, cursor: "pointer", fontSize: 13 }}>
                        {open === c.id ? "▾" : "▸"} {c.createdAt ? new Date(c.createdAt).toLocaleString() : "—"}
                      </button>
                    </td>
                    <td style={td}>{c.mode || "—"}</td>
                    <td style={td}>
                      <StatusPill status={c.outcome} />
                      {c.reviewDecision && <div style={{ marginTop: 4 }}><StatusPill status={c.reviewDecision} /></div>}
                    </td>
                    <td style={td}>{c.score != null ? c.score.toFixed(3) : "—"}</td>
                    <td style={td}>
                      {c.revalidationOf && <span style={{ fontSize: 11, color: "#6B7280", marginRight: 6 }}>revalidation</span>}
                      {c.errorCode && <code style={{ fontSize: 11, color: "#DC2626", marginRight: 6 }}>{c.errorCode}</code>}
                      {c.detail}
                      {c.referenceSessionId && (
                        <button type="button" onClick={() => selectSession(c.referenceSessionId)} style={{ background: "none", border: 0, padding: 0, marginLeft: 6, color: PRIMARY, cursor: "pointer", fontSize: 12 }}>
                          {c.referenceSessionId}
                        </button>
                      )}
                    </td>
                    <td style={td}>{c.hosts || "—"}</td>
                    <td style={td}><code style={{ fontSize: 11 }}>{c.apiKey || "—"}</code></td>
                    <td style={td}>{c.ipAddress || "—"}</td>
                  </tr>
                  {open === c.id && (
                    <tr>
                      <td colSpan={8} style={{ ...td, background: "#FAFAFA", padding: 12 }}>
                        <FaceCompareDetail call={c} onChanged={reload} />
                      </td>
                    </tr>
                  )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

function FaceCompareDetail({ call: c, onChanged }) {
  const { canReview } = useDashboard();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const run = (verb, body, done) => {
    setBusy(true); setMsg(null);
    api(`/v1/manual-review/face-compares/${c.id}/${verb}`, { method: "POST", body: body || {} })
      .then((r) => { setMsg({ ok: true, text: done(r) }); setNote(""); })
      .catch((e) => setMsg({ ok: false, text: e.message }))
      .finally(() => { setBusy(false); onChanged(); }); // a failed revalidation is logged too
  };
  // Only images the API fetched successfully are loaded; a URL that failed validation is shown as text.
  // A pair call fetches both URLs before it counts faces, so a multi-face failure still has loadable images.
  // Other failures stay hidden: the server may have refused that URL.
  const fetched = !c.errorCode || (c.errorCode === "MULTIPLE_FACES_DETECTED" && c.mode !== "batch");
  const showable = (im) => im.url && fetched && im.status !== "error";
  const images = c.images || Object.entries(c.request || {}).flatMap(([label, v]) =>
    label === "sessionId" || v == null ? [] : v.source === "base64" ? [{ label, ...v }]
      : [].concat(v).map((url, n) => ({ label: Array.isArray(v) ? `${label}[${n}]` : label, url })));
  // base64 images are never stored, so there is nothing to show or to run again
  const sentBase64 = Object.values(c.request || {}).some((v) => v && v.source === "base64");
  const batch = c.mode === "batch";

  return (
    <>
      <div style={{ fontSize: 12, color: "#6B7280", marginBottom: 8 }}>
        {c.thresholds && <>Thresholds at call time: reject {c.thresholds.reject}, pass {c.thresholds.pass} · </>}
        Engine: {c.provider || "—"}{c.modelVersion ? ` (${c.modelVersion})` : ""}
        {c.field && <> · Failed on: <code>{c.field}</code></>}
        {c.revalidationOf && <> · Revalidation of an earlier call</>}
      </div>
      {images.length === 0 && <span style={{ fontSize: 13, color: "#6B7280" }}>No image details recorded for this call.</span>}
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        {images.map((im) => (
          <div key={im.label} style={{ width: 220, background: "#fff", border: "1px solid #E5E7EB", borderRadius: 8, padding: 8, fontSize: 12 }}>
            {showable(im)
              ? <a href={im.url} target="_blank" rel="noreferrer noopener"><img src={im.url} alt={im.label} loading="lazy" referrerPolicy="no-referrer" style={{ width: "100%", height: 160, objectFit: "contain", background: "#F3F4F6", borderRadius: 4 }} /></a>
              : <div style={{ height: 160, display: "flex", alignItems: "center", justifyContent: "center", background: "#F3F4F6", borderRadius: 4, color: "#6B7280", textAlign: "center", padding: 8 }}>{im.url ? "Not loaded: this image failed" : im.source === "base64" ? "Sent as base64: not stored" : "Stored session selfie (open the session)"}</div>}
            <div style={{ marginTop: 6 }}><code>{im.label}</code>{batch && im.status && <> <StatusPill status={im.status} /></>}</div>
            {im.url && <div style={{ color: "#6B7280", wordBreak: "break-all", maxHeight: 48, overflow: "hidden" }} title={im.url}>{im.url}</div>}
            {im.source === "base64" && <div style={{ color: "#6B7280", wordBreak: "break-all" }} title={im.sha256}>{Math.ceil(im.bytes / 1024)} KB · sha256 {String(im.sha256).slice(0, 16)}…</div>}
            {im.count != null && <div>Faces: {im.count} · width {im.widthPx != null ? `${Math.round(im.widthPx)} px` : "—"}{im.rotated ? ` · rotated ${im.rotated}°` : ""}</div>}
            {batch && im.score != null && <div>Score: {im.score.toFixed(3)}</div>}
            {(im.error || (im.warnings || []).length > 0) && <div style={{ color: "#B45309" }}>{im.error || im.warnings.join(" ")}</div>}
          </div>
        ))}
      </div>

      {c.reviews.length > 0 && (
        <div style={{ marginTop: 12, fontSize: 13 }}>
          <strong>Review history</strong>
          {c.reviews.map((r) => (
            <div key={r.id} style={{ marginTop: 4 }}>
              <StatusPill status={r.decision} /> {r.reviewer} · {new Date(r.createdAt).toLocaleString()} — {r.note}
            </div>
          ))}
        </div>
      )}

      {canReview && (
        <div style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <input aria-label="Review note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000}
            placeholder="Review note (required, recorded in audit log)"
            style={{ flex: 1, minWidth: 220, padding: 8, borderRadius: 6, border: "1px solid #D1D5DB", fontSize: 13 }} />
          <button type="button" disabled={busy || !note.trim()} onClick={() => run("decision", { decision: "approved", note }, () => "Recorded: approved")}
            style={{ ...btn, background: STATUS_COLORS.approved, color: "#fff", border: 0, opacity: busy || !note.trim() ? 0.5 : 1 }}>Approve</button>
          <button type="button" disabled={busy || !note.trim()} onClick={() => run("decision", { decision: "rejected", note }, () => "Recorded: rejected")}
            style={{ ...btn, background: STATUS_COLORS.rejected, color: "#fff", border: 0, opacity: busy || !note.trim() ? 0.5 : 1 }}>Reject</button>
          <button type="button" disabled={busy || !c.request || sentBase64} onClick={() => run("revalidate", null, (r) => `Revalidated: ${r.result.status || (r.result.bestMatch != null ? "matched" : "no match")}${r.result.score != null ? ` (score ${r.result.score.toFixed(3)})` : ""}. See the new row at the top of the log.`)}
            style={{ ...btn, opacity: busy || !c.request || sentBase64 ? 0.5 : 1 }} title={sentBase64 ? "Sent as base64: the image was not stored, so it cannot be run again" : c.request ? "Fetch the images again and re-run the comparison" : "No stored image URLs for this call"}>
            {busy ? "Working…" : "Revalidate"}
          </button>
        </div>
      )}
      {msg && <p role={msg.ok ? "status" : "alert"} style={{ margin: "8px 0 0", fontSize: 13, color: msg.ok ? "#059669" : "#DC2626" }}>{msg.text}</p>}
    </>
  );
}

export default FaceCompare;
