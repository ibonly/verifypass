import { useState } from "react";
import { api } from "../api";
import { PRIMARY, STATUS_COLORS } from "../constants";
import { useData } from "../hooks/useData";
import { useDashboard } from "../context/DashboardContext";
import { StatusPill, Card, Spinner, ReasonCodes } from "../components/ui";

function ReviewQueue() {
  const { selectSession } = useDashboard();
  const { data, error, reload } = useData("/v1/manual-review");
  const [notes, setNotes] = useState({});
  const [busy, setBusy] = useState(null);

  async function decideCase(sessionId, decision) {
    setBusy(sessionId);
    try {
      await api(`/v1/manual-review/${sessionId}/decision`, { method: "POST", body: { decision, note: notes[sessionId] || "" } });
      setNotes((n) => ({ ...n, [sessionId]: "" }));
      reload();
    } catch (err) {
      alert(err.message);
    } finally {
      setBusy(null);
    }
  }

  if (error) return <p style={{ color: "#DC2626" }}>{error.message}</p>;
  return (
    <>
      <h2 style={{ marginTop: 0 }}>Manual Review</h2>
      {!data && <p><Spinner /> Loading…</p>}
      {(data?.cases || []).length === 0 && data && <Card>No cases waiting for review. 🎉</Card>}
      {(data?.cases || []).map((c) => (
        <Card key={c.sessionId} title={c.customerReference || c.sessionId}>
          <div style={{ display: "flex", gap: 8, marginBottom: 10, flexWrap: "wrap", alignItems: "center" }}>
            <StatusPill status={c.status} />
            {c.riskLevel && <StatusPill status={c.riskLevel} />}
            <span style={{ fontSize: 12, color: "#6B7280" }}>
              {c.verificationType?.replace(/_/g, " ")} · attempt {c.attemptNumber || 1}
              {c.submittedAt ? ` · submitted ${c.submittedAt.slice(0, 19).replace("T", " ")}` : ""}
            </span>
            <button type="button" onClick={() => selectSession(c.sessionId)}
              style={{ marginLeft: "auto", padding: "6px 12px", background: "#fff", color: PRIMARY, border: `1px solid ${PRIMARY}`, borderRadius: 6, cursor: "pointer", fontSize: 12, fontWeight: 600 }}>
              Full session details
            </button>
          </div>
          <div style={{ fontSize: 11, color: "#9CA3AF", marginBottom: 8, fontFamily: "ui-monospace, monospace" }}>{c.sessionId}</div>
          <div style={{ display: "flex", gap: 24, marginBottom: 10, fontSize: 13, flexWrap: "wrap" }}>
            <div>Liveness: <strong>{c.scores?.liveness != null ? `${(c.scores.liveness * 100).toFixed(1)}%` : "—"}</strong></div>
            <div>Face match: <strong>{c.scores?.faceMatch != null ? `${(c.scores.faceMatch * 100).toFixed(1)}%` : "—"}</strong></div>
            <div>OCR: <strong>{c.scores?.ocrConfidence != null ? `${(c.scores.ocrConfidence * 100).toFixed(1)}%` : "—"}</strong></div>
          </div>

          <ReasonCodes codes={c.reasonCodes} />
          {c.waivedReasonCodes?.length > 0 && (
            <p style={{ fontSize: 12, color: "#6B7280", margin: "6px 0 0" }}>
              Waived by the liveness auto-approve rule: {c.waivedReasonCodes.join(", ")}
            </p>
          )}

          {c.extractedData && (
            <pre style={{ background: "#F9FAFB", padding: 8, borderRadius: 6, fontSize: 11, overflow: "auto", margin: "10px 0" }}>
              {JSON.stringify(c.extractedData, null, 2)}
            </pre>
          )}
          <input
            placeholder="Review note (recorded in audit log)"
            value={notes[c.sessionId] || ""}
            onChange={(e) => setNotes((n) => ({ ...n, [c.sessionId]: e.target.value }))}
            style={{ width: "100%", padding: 8, marginTop: 10, marginBottom: 8, borderRadius: 6, border: "1px solid #D1D5DB", boxSizing: "border-box" }}
          />
          <div style={{ display: "flex", gap: 8 }}>
            <button disabled={busy === c.sessionId} onClick={() => decideCase(c.sessionId, "approved")}
              style={{ padding: "8px 16px", background: STATUS_COLORS.approved, color: "#fff", border: 0, borderRadius: 6, cursor: "pointer" }}>Approve</button>
            <button disabled={busy === c.sessionId} onClick={() => decideCase(c.sessionId, "rejected")}
              style={{ padding: "8px 16px", background: STATUS_COLORS.rejected, color: "#fff", border: 0, borderRadius: 6, cursor: "pointer" }}>Reject</button>
            <button disabled={busy === c.sessionId} onClick={() => decideCase(c.sessionId, "recapture")}
              style={{ padding: "8px 16px", background: "#fff", color: "#111827", border: "1px solid #D1D5DB", borderRadius: 6, cursor: "pointer" }}>
              Request recapture
            </button>
          </div>
        </Card>
      ))}
    </>
  );
}

export default ReviewQueue;
