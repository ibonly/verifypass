import { useState } from "react";
import { apiDownload } from "../api";
import { STATUS_COLORS, REASON_LABELS } from "../constants";
import { useData } from "../hooks/useData";
import { Card } from "../components/ui";

function Reports() {
  const [days, setDays] = useState(30);
  const volume = useData(`/v1/reports/volume?days=${days}`);
  const reasons = useData(`/v1/reports/rejection-reasons?days=${days}`);
  const usage = useData("/v1/reports/usage?months=6");
  const today = new Date().toISOString().slice(0, 10);

  const dl = (name) => () =>
    apiDownload(`/v1/reports/${name}?days=${days}&format=csv`, `verifypass-${name}-${today}.csv`)
      .catch((e) => alert(e.message));

  const maxTotal = Math.max(1, ...(volume.data?.days || []).map((d) => d.total));

  return (
    <>
      <h2 style={{ marginTop: 0 }}>Reports</h2>
      <div style={{ marginBottom: 12, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} style={{ padding: 8, borderRadius: 6, border: "1px solid #D1D5DB" }}>
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
          <option value={90}>Last 90 days</option>
        </select>
        {["volume", "rejection-reasons", "risk-events", "audit-log", "webhook-failures", "usage", "score-distribution"].map((n) => (
          <button key={n} onClick={dl(n)}
            style={{ padding: "8px 12px", borderRadius: 6, border: "1px solid #D1D5DB", background: "#fff", fontSize: 13, cursor: "pointer" }}>
            ⬇ {n}.csv
          </button>
        ))}
      </div>

      <Card title="Usage (per month — billable = reached a decision)">
        {(usage.data?.months || []).length === 0 && <p style={{ color: "#6B7280" }}>No usage yet.</p>}
        {(usage.data?.months || []).map((m) => (
          <div key={m.month} style={{ display: "flex", gap: 12, fontSize: 13, marginBottom: 4, alignItems: "baseline" }}>
            <span style={{ width: 70, color: "#6B7280", fontSize: 12 }}>{m.month}</span>
            <span style={{ fontWeight: 600 }}>{m.billable} billable</span>
            <span style={{ color: "#6B7280" }}>of {m.total} created</span>
            {m.faceCompares > 0 && <span style={{ color: "#6B7280" }}>· {m.faceCompares} face compares</span>}
            <span style={{ color: "#6B7280", fontSize: 12 }}>
              {Object.entries(m.byType || {}).map(([t, c]) => `${t}: ${c}`).join(" · ")}
            </span>
          </div>
        ))}
      </Card>

      <Card title="Daily volume">
        {(volume.data?.days || []).length === 0 && <p style={{ color: "#6B7280" }}>No sessions in this window.</p>}
        {(volume.data?.days || []).map((d) => (
          <div key={d.date} style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4, fontSize: 13 }}>
            <span style={{ width: 84, color: "#6B7280", fontSize: 12 }}>{d.date}</span>
            <div style={{ flex: 1, display: "flex", height: 16, borderRadius: 4, overflow: "hidden", background: "#F3F4F6" }}>
              <div style={{ width: `${(d.approved / maxTotal) * 100}%`, background: STATUS_COLORS.approved }} />
              <div style={{ width: `${(d.manual_review / maxTotal) * 100}%`, background: STATUS_COLORS.manual_review }} />
              <div style={{ width: `${(d.rejected / maxTotal) * 100}%`, background: STATUS_COLORS.rejected }} />
            </div>
            <span style={{ width: 36, textAlign: "right", fontWeight: 600 }}>{d.total}</span>
          </div>
        ))}
      </Card>

      <Card title="Top rejection / review reasons">
        {(reasons.data?.reasons || []).length === 0 && <p style={{ color: "#6B7280" }}>None in this window. 🎉</p>}
        {(reasons.data?.reasons || []).map((r) => (
          <div key={r.reasonCode} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "7px 0", borderBottom: "1px solid #F3F4F6", fontSize: 13 }}>
            <span>
              <code style={{ color: "#6B7280", fontSize: 11, marginRight: 6 }}>{r.reasonCode}</code>
              <span style={{ color: "#374151" }}>{REASON_LABELS[r.reasonCode] || ""}</span>
            </span>
            <strong>{r.count}</strong>
          </div>
        ))}
      </Card>
    </>
  );
}

export default Reports;
