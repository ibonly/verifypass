import { useReducer, useState } from "react";
import { api } from "../api";
import { PRIMARY } from "../constants";
import { useData } from "../hooks/useData";
import { Card, Spinner } from "../components/ui";

function NumField({ label, value, onChange, step = 0.01, hint }) {
  return (
    <label style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8, fontSize: 14 }}>
      <span style={{ width: 260, color: "#374151" }}>{label}</span>
      <input
        type="number" step={step} value={value ?? ""} placeholder="default"
        onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
        style={{ width: 110, padding: 6, borderRadius: 6, border: "1px solid #D1D5DB" }}
      />
      {hint && <span style={{ color: "#9CA3AF", fontSize: 12 }}>{hint}</span>}
    </label>
  );
}

// Form state is seeded from props once, when the form mounts. The page gives each
// form a key made from the saved values, so new server values remount it. This
// replaces an effect that copied fetched data into state: after a save that effect
// re-seeded the form from the old data, and the retention form was never re-seeded.

/** One action sets one field. Nine fields with one update shape: a reducer keeps every update in one place. */
function draftReducer(draft, { field, value }) {
  return { ...draft, [field]: value };
}

function thresholdDraft(o) {
  return {
    livenessReject: o.liveness?.reject ?? null, livenessPass: o.liveness?.pass ?? null,
    livenessAutoApprove: o.liveness?.autoApprove ?? null,
    challengePassApproves: o.liveness?.challengePassApproves ?? null,
    faceReject: o.faceMatch?.reject ?? null, facePass: o.faceMatch?.pass ?? null,
    maxFailedAttempts: o.maxFailedAttempts ?? null,
    maxIdentitiesPerDevice: o.risk?.maxIdentitiesPerDevice ?? null,
    maxSessionsPerIpPerHour: o.risk?.maxSessionsPerIpPerHour ?? null
  };
}

/** Request body from a draft: only the fields the admin set. */
function thresholdBody(draft) {
  const body = {};
  if (draft.livenessReject != null || draft.livenessPass != null || draft.livenessAutoApprove != null || draft.challengePassApproves != null) {
    body.liveness = {};
    if (draft.livenessReject != null) body.liveness.reject = draft.livenessReject;
    if (draft.livenessPass != null) body.liveness.pass = draft.livenessPass;
    if (draft.livenessAutoApprove != null) body.liveness.autoApprove = draft.livenessAutoApprove;
    if (draft.challengePassApproves != null) body.liveness.challengePassApproves = draft.challengePassApproves;
  }
  if (draft.faceReject != null || draft.facePass != null) {
    body.faceMatch = {};
    if (draft.faceReject != null) body.faceMatch.reject = draft.faceReject;
    if (draft.facePass != null) body.faceMatch.pass = draft.facePass;
  }
  if (draft.maxFailedAttempts != null) body.maxFailedAttempts = draft.maxFailedAttempts;
  if (draft.maxIdentitiesPerDevice != null || draft.maxSessionsPerIpPerHour != null) {
    body.risk = {};
    if (draft.maxIdentitiesPerDevice != null) body.risk.maxIdentitiesPerDevice = draft.maxIdentitiesPerDevice;
    if (draft.maxSessionsPerIpPerHour != null) body.risk.maxSessionsPerIpPerHour = draft.maxSessionsPerIpPerHour;
  }
  return body;
}

function ThresholdsForm({ thresholds, onSaved, onError }) {
  const [draft, dispatch] = useReducer(draftReducer, thresholds.overrides, thresholdDraft);
  const set = (field) => (value) => dispatch({ field, value });
  const eff = thresholds.effective;

  function saveThresholds() {
    api("/v1/settings/thresholds", { method: "PUT", body: thresholdBody(draft) })
      .then(() => onSaved("Thresholds saved — applied to the next verification."))
      .catch(onError);
  }

  return (
    <Card title="Decision thresholds (risk rules)">
      <p style={{ color: "#6B7280", fontSize: 13, marginTop: 0 }}>
        Blank = platform default. Effective now: liveness {eff.liveness.reject}–{eff.liveness.pass},
        face match {eff.faceMatch.reject}–{eff.faceMatch.pass}. Scores below "reject" are rejected,
        between the two go to manual review. Liveness auto-approve: a passive score above {eff.liveness.autoApprove}
        {eff.liveness.challengePassApproves !== false ? " or a passed active challenge" : ""} approves the liveness gate
        and waives liveness-quality flags (identity, replay and tamper flags still apply).
      </p>
      <NumField label="Liveness: auto-approve above (1 = off)" value={draft.livenessAutoApprove}
        onChange={set("livenessAutoApprove")}
        hint={`${thresholds.bounds.liveness.autoApproveMin ?? 0.3}–${thresholds.bounds.liveness.autoApproveMax ?? 1}, default ${thresholds.defaults.liveness.autoApprove}`} />
      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, margin: "4px 0 10px" }}>
        <input type="checkbox"
          checked={draft.challengePassApproves ?? eff.liveness.challengePassApproves !== false}
          onChange={(e) => set("challengePassApproves")(e.target.checked)} />
        A passed active liveness challenge approves the liveness gate
      </label>
      <NumField label="Liveness: reject below" value={draft.livenessReject}
        onChange={set("livenessReject")} hint={`min ${thresholds.bounds.liveness.rejectMin}`} />
      <NumField label="Liveness: pass at or above" value={draft.livenessPass}
        onChange={set("livenessPass")} hint={`max ${thresholds.bounds.liveness.passMax}`} />
      <NumField label="Face match: reject below" value={draft.faceReject}
        onChange={set("faceReject")} hint={`min ${thresholds.bounds.faceMatch.rejectMin}`} />
      <NumField label="Face match: pass at or above" value={draft.facePass}
        onChange={set("facePass")} hint={`max ${thresholds.bounds.faceMatch.passMax}`} />
      <NumField label="Max failed attempts before flag" value={draft.maxFailedAttempts} step={1}
        onChange={set("maxFailedAttempts")}
        hint={`${thresholds.bounds.risk.maxFailedAttempts.min}–${thresholds.bounds.risk.maxFailedAttempts.max}`} />
      <NumField label="Max identities per device (7 days)" value={draft.maxIdentitiesPerDevice} step={1}
        onChange={set("maxIdentitiesPerDevice")}
        hint={`${thresholds.bounds.risk.maxIdentitiesPerDevice.min}–${thresholds.bounds.risk.maxIdentitiesPerDevice.max}`} />
      <NumField label="Max sessions per IP per hour" value={draft.maxSessionsPerIpPerHour} step={1}
        onChange={set("maxSessionsPerIpPerHour")}
        hint={`${thresholds.bounds.risk.maxSessionsPerIpPerHour.min}–${thresholds.bounds.risk.maxSessionsPerIpPerHour.max}`} />
      <button onClick={saveThresholds}
        style={{ marginTop: 8, padding: "8px 16px", background: PRIMARY, color: "#fff", border: 0, borderRadius: 6, cursor: "pointer" }}>
        Save thresholds
      </button>
    </Card>
  );
}

function RetentionForm({ retention, onSaved, onError }) {
  const [draft, setDraft] = useState(() => ({ ...retention.overrides }));

  function saveRetention() {
    api("/v1/settings/retention", { method: "PUT", body: draft })
      .then(() => onSaved("Retention policy saved."))
      .catch(onError);
  }

  return (
    <Card title="Data retention">
      <NumField label="Raw evidence retention (days)" step={1}
        value={draft.rawEvidenceDays ?? null}
        onChange={(v) => setDraft({ ...draft, rawEvidenceDays: v })}
        hint={`${retention.bounds.rawEvidenceDays.min}–${retention.bounds.rawEvidenceDays.max}; effective ${retention.effective.rawEvidenceDays}`} />
      <NumField label="Failed-session evidence (days)" step={1}
        value={draft.failedSessionDays ?? null}
        onChange={(v) => setDraft({ ...draft, failedSessionDays: v })}
        hint={`${retention.bounds.failedSessionDays.min}–${retention.bounds.failedSessionDays.max}; effective ${retention.effective.failedSessionDays}`} />
      <button onClick={saveRetention}
        style={{ marginTop: 8, padding: "8px 16px", background: PRIMARY, color: "#fff", border: 0, borderRadius: 6, cursor: "pointer" }}>
        Save retention
      </button>
    </Card>
  );
}

function Settings() {
  const { data, error, reload } = useData("/v1/settings");
  const [msg, setMsg] = useState(null);
  const [newKey, setNewKey] = useState(null);
  const [confirmPending, setConfirmPending] = useState(null); // { id, action }
  const keys = useData("/v1/settings/api-keys");
  const saved = (text) => { setMsg(text); reload(); };
  const failed = (err) => setMsg(`Error: ${err.message}`);

  async function keyAction(path) {
    setNewKey(null);
    try {
      const res = await api(path, { method: "POST", body: {} });
      if (res.key) setNewKey(res.key);
      keys.reload();
    } catch (e) {
      alert(e.message);
    }
  }

  if (error) return <p style={{ color: "#DC2626" }}>{error.message}</p>;
  if (!data) return <div style={{ color: "#6B7280", fontSize: 14 }}><Spinner /> Loading…</div>;

  return (
    <>
      <h2 style={{ marginTop: 0 }}>Settings</h2>
      {msg && <p style={{ color: msg.startsWith("Error") ? "#DC2626" : "#059669", fontSize: 14 }}>{msg}</p>}

      {/* key: when saved values come back from the server, the form remounts and starts from them */}
      <ThresholdsForm key={`thresholds:${JSON.stringify(data.thresholds.overrides)}`} thresholds={data.thresholds} onSaved={saved} onError={failed} />
      <RetentionForm key={`retention:${JSON.stringify(data.retention.overrides)}`} retention={data.retention} onSaved={saved} onError={failed} />

      <Card title="API keys">
        {newKey && (
          <div style={{ background: "#FEF3C7", border: "1px solid #FCD34D", padding: 12, borderRadius: 6, fontSize: 13, marginBottom: 12 }}>
            <strong>New key — copy now, it will not be shown again:</strong><br />
            <code style={{ wordBreak: "break-all", display: "block", marginTop: 6 }}>{newKey}</code>
          </div>
        )}

        {/* Create new key form */}
        <CreateKeyForm onCreated={(key) => { setNewKey(key); keys.reload(); }} />

        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, marginTop: 16 }}>
          <thead>
            <tr style={{ textAlign: "left", color: "#6B7280", borderBottom: "2px solid #F3F4F6" }}>
              <th style={{ padding: 6 }}>Prefix</th><th>Type</th><th>Env</th><th>Status</th><th>Created</th><th></th>
            </tr>
          </thead>
          <tbody>
            {(keys.data?.keys || []).map((k) => (
              <tr key={k.id} style={{ borderTop: "1px solid #F3F4F6" }}>
                <td style={{ padding: 6 }}><code>{k.prefix}…</code></td>
                <td>{k.keyType}</td>
                <td>{k.isLive ? "🟢 live" : "🧪 test"}</td>
                <td>
                  <span style={{
                    background: k.status === "active" ? "#D1FAE5" : "#FEE2E2",
                    color: k.status === "active" ? "#065F46" : "#991B1B",
                    padding: "2px 8px", borderRadius: 999, fontSize: 11, fontWeight: 600
                  }}>{k.status}</span>
                </td>
                <td style={{ color: "#6B7280" }}>{String(k.createdAt).slice(0, 10)}</td>
                <td style={{ display: "flex", gap: 6, padding: "6px 0", flexWrap: "wrap", alignItems: "center" }}>
                  {k.status === "active" && (
                    <>
                      <button onClick={() => keyAction(`/v1/settings/api-keys/${k.id}/rotate`)}
                        style={{ padding: "4px 10px", borderRadius: 6, border: "1px solid #D1D5DB", background: "#fff", cursor: "pointer", fontSize: 12 }}>
                        Rotate
                      </button>
                      {confirmPending?.id === k.id && confirmPending.action === "revoke" ? (
                        <>
                          <span style={{ fontSize: 12, color: "#DC2626" }}>Revoke?</span>
                          <button onClick={() => { setConfirmPending(null); keyAction(`/v1/settings/api-keys/${k.id}/revoke`); }}
                            style={{ padding: "4px 10px", borderRadius: 6, border: "1px solid #DC2626", background: "#DC2626", color: "#fff", cursor: "pointer", fontSize: 12 }}>
                            Yes, revoke
                          </button>
                          <button onClick={() => setConfirmPending(null)}
                            style={{ padding: "4px 10px", borderRadius: 6, border: "1px solid #D1D5DB", background: "#fff", cursor: "pointer", fontSize: 12 }}>
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button onClick={() => setConfirmPending({ id: k.id, action: "revoke" })}
                          style={{ padding: "4px 10px", borderRadius: 6, border: "1px solid #FCA5A5", background: "#fff", color: "#DC2626", cursor: "pointer", fontSize: 12 }}>
                          Revoke
                        </button>
                      )}
                    </>
                  )}
                  {k.status === "revoked" && (
                    confirmPending?.id === k.id && confirmPending.action === "delete" ? (
                      <>
                        <span style={{ fontSize: 12, color: "#991B1B" }}>Delete permanently?</span>
                        <button onClick={() => {
                          setConfirmPending(null);
                          api(`/v1/settings/api-keys/${k.id}`, { method: "DELETE" })
                            .then(() => keys.reload())
                            .catch((e) => alert(e.message));
                        }}
                          style={{ padding: "4px 10px", borderRadius: 6, border: "1px solid #991B1B", background: "#991B1B", color: "#fff", cursor: "pointer", fontSize: 12 }}>
                          Yes, delete
                        </button>
                        <button onClick={() => setConfirmPending(null)}
                          style={{ padding: "4px 10px", borderRadius: 6, border: "1px solid #D1D5DB", background: "#fff", cursor: "pointer", fontSize: 12 }}>
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button onClick={() => setConfirmPending({ id: k.id, action: "delete" })}
                        style={{ padding: "4px 10px", borderRadius: 6, border: "1px solid #FCA5A5", background: "#FEF2F2", color: "#991B1B", cursor: "pointer", fontSize: 12 }}>
                        🗑 Delete
                      </button>
                    )
                  )}
                </td>
              </tr>
            ))}
            {keys.data && keys.data.keys.length === 0 && (
              <tr><td colSpan={6} style={{ padding: 16, textAlign: "center", color: "#9CA3AF" }}>No API keys yet.</td></tr>
            )}
          </tbody>
        </table>
      </Card>
    </>
  );
}

// ─── Create API Key Form ──────────────────────────────────────────────────────

function CreateKeyForm({ onCreated }) {
  const [keyType, setKeyType] = useState("secret");
  const [isLive, setIsLive] = useState(false);
  const [busy, setBusy] = useState(false);

  async function create(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api("/v1/settings/api-keys", { method: "POST", body: { keyType, isLive } });
      if (res.key) onCreated(res.key);
    } catch (err) {
      alert(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={create} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", padding: "10px 0", borderBottom: "1px solid #F3F4F6" }}>
      <select value={keyType} onChange={(e) => setKeyType(e.target.value)}
        style={{ padding: "6px 10px", borderRadius: 6, border: "1px solid #D1D5DB", fontSize: 13 }}>
        <option value="secret">secret key</option>
        <option value="public">public key</option>
      </select>
      <select value={String(isLive)} onChange={(e) => setIsLive(e.target.value === "true")}
        style={{ padding: "6px 10px", borderRadius: 6, border: "1px solid #D1D5DB", fontSize: 13 }}>
        <option value="false">🧪 test</option>
        <option value="true">🟢 live</option>
      </select>
      <button type="submit" disabled={busy}
        style={{ padding: "6px 14px", background: PRIMARY, color: "#fff", border: 0, borderRadius: 6, fontSize: 13, cursor: "pointer", opacity: busy ? 0.6 : 1 }}>
        {busy ? "Creating…" : "+ Create key"}
      </button>
    </form>
  );
}

export default Settings;
