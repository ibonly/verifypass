import { useState } from "react";
import { api } from "../api";
import { PRIMARY, STATUS_COLORS } from "../constants";
import { useData } from "../hooks/useData";
import { usePolling } from "../hooks/usePolling";
import { useDashboard } from "../context/DashboardContext";
import { StatusPill, Card, Spinner } from "../components/ui";

function Webhooks() {
  const { isAdmin: canManage } = useDashboard();
  const { data, error, reload } = useData("/v1/dashboard/webhook-deliveries");
  usePolling(reload, 5000);
  const [configUrl, setConfigUrl] = useState("");
  const [configMsg, setConfigMsg] = useState(null);
  const [retrying, setRetrying] = useState(null);
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState(null);

  async function testWebhook() {
    setTesting(true);
    setTestMsg(null);
    try {
      const result = await api("/v1/onboarding/webhooks/test", { method: "POST", body: {} });
      setTestMsg(`Test queued (${result.eventId}). The delivery log updates automatically.`);
      reload();
    } catch (err) {
      setTestMsg(err.message);
    } finally {
      setTesting(false);
    }
  }
  const [filterStatus, setFilterStatus] = useState("");

  async function saveWebhookUrl(e) {
    e.preventDefault();
    setConfigMsg(null);
    try {
      // Dashboard session authentication; plaintext secret is returned once.
      const res = await api("/v1/onboarding/webhook", { method: "PUT", body: { url: configUrl } });
      setConfigMsg({ type: "success", text: `Webhook configured. Signing secret (save now): ${res.secret}` });
      reload();
    } catch (err) {
      setConfigMsg({ type: "error", text: err.message });
    }
  }

  async function retryDelivery(eventId) {
    setRetrying(eventId);
    try {
      await api(`/v1/onboarding/webhooks/${eventId}/retry`, { method: "POST", body: {} });
      reload();
    } catch (err) {
      alert(err.message);
    } finally {
      setRetrying(null);
    }
  }

  const deliveries = (data?.deliveries || []).filter((d) => !filterStatus || d.status === filterStatus);

  return (
    <>
      <h2 style={{ marginTop: 0 }}>Webhooks</h2>

      {/* Current webhook URL */}
      <Card title="Webhook endpoint">
        {data?.tenant && <p style={{ fontSize: 13 }}>
          Workspace: <strong>{data.tenant.companyName}</strong> (<code>{data.tenant.tenantUid}</code>).
          This endpoint receives only verifications created with this workspace’s API keys.
        </p>}
        {data?.webhookUrl ? (
          <div style={{ marginBottom: 12, fontSize: 13 }}>
            <span style={{ color: "#6B7280" }}>Current URL: </span>
            <code style={{ color: "#374151" }}>{data.webhookUrl}</code>
          </div>
        ) : (
          <p style={{ color: "#9CA3AF", fontSize: 13, marginTop: 0 }}>No webhook URL configured yet.</p>
        )}
        {canManage && <form onSubmit={saveWebhookUrl} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input
            type="url"
            placeholder="https://your-server.com/webhook"
            value={configUrl}
            onChange={(e) => setConfigUrl(e.target.value)}
            style={{ flex: 1, minWidth: 240, padding: 8, borderRadius: 6, border: "1px solid #D1D5DB", fontSize: 13 }}
          />
          <button type="submit" style={{ padding: "8px 16px", background: PRIMARY, color: "#fff", border: 0, borderRadius: 6, cursor: "pointer", fontSize: 13 }}>
            Save & rotate secret
          </button>
        </form>}
        {configMsg && (
          <div style={{
            marginTop: 10, padding: 10, borderRadius: 6, fontSize: 13, wordBreak: "break-all",
            background: configMsg.type === "success" ? "#ECFDF5" : "#FEF2F2",
            color: configMsg.type === "success" ? "#065F46" : "#991B1B",
            border: `1px solid ${configMsg.type === "success" ? "#6EE7B7" : "#FECACA"}`
          }}>
            {configMsg.text}
          </div>
        )}
        <p style={{ color: "#9CA3AF", fontSize: 12, margin: "10px 0 0" }}>
          Saving rotates the signing secret. Store the new secret immediately — it is not shown again.
          Verify <code>X-Verifypass-Signature</code> using HMAC-SHA256 over <code>timestamp.rawBody</code>, with the timestamp from <code>X-Verifypass-Timestamp</code>. Reject stale timestamps.
        </p>
      </Card>

      {canManage && <div style={{ marginBottom: 16 }}>
        <button className="vp-secondary" disabled={testing || !data?.webhookUrl} onClick={testWebhook}>
          {testing ? "Queuing test…" : "Send test webhook"}
        </button>
        {testMsg && <p role="status">{testMsg}</p>}
        <p className="vp-muted">Saving configures future events. Send a test after installing the signing secret on your server. Tests use the event name webhook.test.</p>
      </div>}

      {/* Delivery log */}
      <Card title={`Delivery log ${data ? `(${data.deliveries.length} total)` : ""}`}>
        <p className="vp-muted" style={{ marginTop: 0 }}>Status updates every 5 seconds while this page is open.</p>
        <div style={{ display: "flex", gap: 8, marginBottom: 12, alignItems: "center" }}>
          <select value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)}
            style={{ padding: "6px 8px", borderRadius: 6, border: "1px solid #D1D5DB", fontSize: 13 }}>
            <option value="">All statuses</option>
            <option value="delivered">Delivered</option>
            <option value="pending">Pending</option>
            <option value="failed">Failed</option>
            <option value="exhausted">Exhausted</option>
            <option value="skipped">Skipped</option>
          </select>
          <button onClick={reload} style={{ padding: "6px 12px", borderRadius: 6, border: "1px solid #D1D5DB", background: "#fff", fontSize: 13, cursor: "pointer" }}>
            ↻ Refresh
          </button>
        </div>

        {error && <p style={{ color: "#DC2626", fontSize: 13 }}>{error.message}</p>}
        {!data && <div style={{ color: "#6B7280", fontSize: 14 }}><Spinner /> Loading…</div>}

        {data && deliveries.length === 0 && (
          <p style={{ color: "#9CA3AF", fontSize: 13, textAlign: "center", padding: "16px 0" }}>
            {filterStatus ? `No ${filterStatus} deliveries.` : "No webhook deliveries yet. Events will appear here after sessions complete."}
          </p>
        )}

        {deliveries.length > 0 && (
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
            <thead>
              <tr style={{ textAlign: "left", color: "#6B7280", borderBottom: "2px solid #F3F4F6" }}>
                <th style={{ padding: "6px 8px" }}>Event</th>
                <th style={{ padding: "6px 8px" }}>Status</th>
                <th style={{ padding: "6px 8px" }}>Attempts</th>
                <th style={{ padding: "6px 8px" }}>HTTP</th>
                <th style={{ padding: "6px 8px" }}>Delivered / Next</th>
                <th style={{ padding: "6px 8px" }}></th>
              </tr>
            </thead>
            <tbody>
              {deliveries.map((d) => (
                <tr key={d.eventId} style={{ borderTop: "1px solid #F3F4F6" }}>
                  <td style={{ padding: "8px 8px" }}>
                    <span style={{ fontWeight: 500 }}>{d.event}</span><br />
                    <code style={{ color: "#9CA3AF", fontSize: 10 }}>{d.eventId}</code>
                  </td>
                  <td style={{ padding: "8px 8px" }}>
                    <StatusPill status={d.status} />
                  </td>
                  <td style={{ padding: "8px 8px", textAlign: "center" }}>{d.attempts}</td>
                  <td style={{ padding: "8px 8px" }}>
                    {d.lastStatusCode ? (
                      <span style={{ color: d.lastStatusCode >= 200 && d.lastStatusCode < 300 ? STATUS_COLORS.approved : STATUS_COLORS.rejected, fontWeight: 600 }}>
                        {d.lastStatusCode}
                      </span>
                    ) : "—"}
                  </td>
                  <td style={{ padding: "8px 8px", color: "#6B7280", fontSize: 11 }}>
                    {d.deliveredAt
                      ? d.deliveredAt.slice(0, 16).replace("T", " ")
                      : d.nextAttemptAt
                      ? `next: ${d.nextAttemptAt.slice(0, 16).replace("T", " ")}`
                      : "—"}
                    {d.lastError && (
                      <div style={{ color: "#DC2626", marginTop: 2, fontSize: 10 }} title={d.lastError}>
                        {d.lastError.slice(0, 40)}{d.lastError.length > 40 ? "…" : ""}
                      </div>
                    )}
                  </td>
                  <td style={{ padding: "8px 8px" }}>
                    {["failed", "exhausted"].includes(d.status) && (
                      <button
                        disabled={!canManage || retrying === d.eventId} onClick={() => retryDelivery(d.eventId)}
                        style={{ padding: "4px 10px", borderRadius: 6, border: "1px solid #D1D5DB", background: "#fff", fontSize: 12, cursor: "pointer" }}>
                        {retrying === d.eventId ? "…" : "Retry"}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}

export default Webhooks;
