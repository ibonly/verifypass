import { useState } from "react";
import { PRIMARY } from "../constants";
import { useData } from "../hooks/useData";
import { useDashboard } from "../context/DashboardContext";
import { StatusPill, Card, Spinner } from "../components/ui";

function Sessions() {
  const { selectSession } = useDashboard();
  const [status, setStatus] = useState("");
  const { data, error } = useData(
    `/v1/dashboard/sessions${status ? `?status=${status}` : ""}`);

  return (
    <>
      <h2 style={{ marginTop: 0 }}>Sessions</h2>
      <select value={status} onChange={(e) => setStatus(e.target.value)}
        style={{ padding: 8, marginBottom: 12, borderRadius: 6, border: "1px solid #D1D5DB" }}>
        <option value="">All statuses</option>
        {["approved","rejected","manual_review","started","created","expired"].map((s) => (
          <option key={s} value={s}>{s}</option>
        ))}
      </select>

      {error && <p style={{ color: "#DC2626" }}>{error.message}</p>}

      <Card>
        {!data && <div style={{ color: "#6B7280", fontSize: 14 }}><Spinner /> Loading sessions…</div>}
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
          <thead>
            <tr style={{ textAlign: "left", color: "#6B7280", borderBottom: "2px solid #F3F4F6" }}>
              <th style={{ padding: "6px 8px" }}>Session</th>
              <th style={{ padding: "6px 8px" }}>Customer ref</th>
              <th style={{ padding: "6px 8px" }}>Status</th>
              <th style={{ padding: "6px 8px" }}>Risk</th>
              <th style={{ padding: "6px 8px" }}>Created</th>
            </tr>
          </thead>
          <tbody>
            {(data?.sessions || []).map((s) => (
              <tr
                key={s.sessionId}
                className="vp-row-link" tabIndex={0}
                onClick={() => selectSession(s.sessionId)}
                onKeyDown={(e) => { if (e.key === "Enter") selectSession(s.sessionId); }}
                style={{ borderTop: "1px solid #F3F4F6" }}
              >
                <td style={{ padding: "8px 8px", fontFamily: "monospace", fontSize: 11, color: PRIMARY }}>
                  {s.sessionId}
                </td>
                <td style={{ padding: "8px 8px" }}>{s.customerReference || <span style={{ color: "#9CA3AF" }}>—</span>}</td>
                <td style={{ padding: "8px 8px" }}><StatusPill status={s.status} /></td>
                <td style={{ padding: "8px 8px" }}>{s.riskLevel ? <StatusPill status={s.riskLevel} /> : <span style={{ color: "#9CA3AF" }}>—</span>}</td>
                <td style={{ padding: "8px 8px", color: "#6B7280", fontSize: 12 }}>
                  {s.createdAt?.slice(0, 16).replace("T", " ")}
                </td>
              </tr>
            ))}
            {data && data.sessions.length === 0 && (
              <tr><td colSpan={5} style={{ padding: 16, textAlign: "center", color: "#9CA3AF" }}>No sessions found.</td></tr>
            )}
          </tbody>
        </table>
      </Card>
    </>
  );
}

export default Sessions;
