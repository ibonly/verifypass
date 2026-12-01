import { STATUS_COLORS } from "../constants";
import { useData } from "../hooks/useData";
import { Card, Spinner } from "../components/ui";

function Overview() {
  const { data, error } = useData("/v1/dashboard/stats");
  if (error) return <p style={{ color: "#DC2626" }}>{error.message}</p>;
  if (!data) return <div style={{ color: "#6B7280", fontSize: 14 }}><Spinner /> Loading…</div>;

  const s = data.byStatus;
  const statCards = [
    { label: "Total", value: data.total, color: "#111827" },
    { label: "Approved", value: s.approved ?? 0, color: STATUS_COLORS.approved },
    { label: "Rejected", value: s.rejected ?? 0, color: STATUS_COLORS.rejected },
    { label: "In Review", value: s.manual_review ?? 0, color: STATUS_COLORS.manual_review },
    { label: "In Progress", value: (s.started ?? 0) + (s.created ?? 0), color: STATUS_COLORS.started }
  ];

  return (
    <>
      <h2 style={{ marginTop: 0 }}>Overview</h2>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 12, marginBottom: 16 }}>
        {statCards.map(({ label, value, color }) => (
          <div key={label} style={{ background: "#fff", borderRadius: 10, padding: "16px 12px", textAlign: "center", boxShadow: "0 1px 3px rgba(0,0,0,0.08)" }}>
            <div style={{ fontSize: 28, fontWeight: 700, color }}>{value}</div>
            <div style={{ fontSize: 12, color: "#6B7280", marginTop: 4 }}>{label}</div>
          </div>
        ))}
      </div>
      <Card>
        <div style={{ fontSize: 14, color: "#374151" }}>
          Average completion time:{" "}
          <strong>{data.avgCompletionSeconds != null ? `${data.avgCompletionSeconds}s` : "—"}</strong>
        </div>
      </Card>
    </>
  );
}

export default Overview;
