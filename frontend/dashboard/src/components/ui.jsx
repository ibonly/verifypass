import { STATUS_COLORS, REASON_LABELS } from "../constants";

export function StatusPill({ status }) {
  const color = STATUS_COLORS[status] || "#6B7280";
  return (
    <span style={{
      background: color + "22", color,
      padding: "2px 8px", borderRadius: 999, fontSize: 12, fontWeight: 600, whiteSpace: "nowrap"
    }}>{status}</span>
  );
}

export function Card({ title, children, style }) {
  return (
    <div style={{ background: "#fff", borderRadius: 10, padding: 16, marginBottom: 16, boxShadow: "0 1px 3px rgba(0,0,0,0.08)", ...style }}>
      {title && <h3 style={{ margin: "0 0 12px", fontSize: 15 }}>{title}</h3>}
      {children}
    </div>
  );
}

// A span, so it is valid inside <p>; the animation lives in dashboard.css, not in a <style> tag per instance.
export function Spinner() {
  return <span className="vp-spinner" role="status" aria-label="Loading" />;
}

export function ReasonCodes({ codes }) {
  if (!codes || codes.length === 0) return null;
  return (
    <div style={{ marginTop: 8 }}>
      {codes.map((c) => {
        const label = REASON_LABELS[c] || c;
        return (
          <div key={c} style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4, fontSize: 13 }}>
            <span style={{ color: "#DC2626" }}>●</span>
            <span style={{ color: "#374151" }}>{label}</span>
            {label !== c && <code style={{ color: "#9CA3AF", fontSize: 11 }}>{c}</code>}
          </div>
        );
      })}
    </div>
  );
}
