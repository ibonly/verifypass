import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { api, apiDownload, setAuth, getToken } from "./api";
import Auth from "./Auth";
import Onboarding from "./Onboarding";

const PRIMARY = "#6D28D9";
const STATUS_COLORS = {
  approved: "#059669", rejected: "#DC2626", manual_review: "#D97706",
  submitted: "#2563EB", started: "#2563EB", created: "#6B7280",
  expired: "#9CA3AF", failed: "#DC2626", abandoned: "#9CA3AF",
  delivered: "#059669", pending: "#D97706", exhausted: "#DC2626",
  matched: "#059669", review: "#D97706", not_matched: "#DC2626", no_match: "#6B7280", no_face: "#6B7280", error: "#DC2626"
};

// Human-readable labels for decision reason codes.
const REASON_LABELS = {
  SESSION_EXPIRED: "Session expired before submission",
  LIVENESS_POLICY_UNVERIFIED: "Liveness policy requires validation for automatic approval",
  LIVENESS_EVIDENCE_INSUFFICIENT: "Insufficient distinct movement evidence",
  LIVENESS_IDENTITY_UNAVAILABLE: "Challenge identity could not be verified",
  LIVENESS_CHALLENGE_SEQUENCE_INVALID: "Challenge actions out of order or too slow",
  LIVENESS_DIRECTION_INCONSISTENT: "Left/right turns were not in opposite directions",
  LIVENESS_FAILED: "Liveness check failed",
  LIVENESS_BORDERLINE: "Liveness score in borderline range",
  LIVENESS_CHALLENGE_FAILED: "Liveness challenge failed",
  LIVENESS_CHALLENGE_INCOMPLETE: "Liveness challenge not completed",
  FACE_MATCH_FAILED: "Face does not match ID document",
  FACE_MATCH_BORDERLINE: "Face match score in borderline range",
  NO_FACE_ON_SELFIE: "No face detected in selfie",
  NO_FACE_ON_DOCUMENT: "No face detected on ID document",
  MULTIPLE_FACES_DETECTED: "Multiple faces detected",
  DOCUMENT_OCR_FAILED: "Could not read ID document text",
  DOCUMENT_UNVERIFIED: "Document text extracted but not verified — confirm against the photo",
  DOCUMENT_IS_LIVE_FACE: "The 'ID' image appears to be a live face, not a document",
  DOCUMENT_EXPIRED: "ID document appears expired",
  DEVICE_SHARED_ACROSS_IDENTITIES: "Device flagged for multiple identities",
  TOO_MANY_FAILED_ATTEMPTS: "Too many failed attempts from this user",
  IP_RATE_LIMIT: "Too many attempts from this IP address"
};

export default function App() {
  const [user, setUser] = useState(null);
  const [view, setView] = useState("overview");
  const [selectedSession, setSelectedSession] = useState(null);

  const [restoring, setRestoring] = useState(Boolean(getToken()));
  const [authError, setAuthError] = useState("");
  useEffect(() => {
    if (!getToken()) return;
    let active = true;
    api("/v1/auth/me").then(u => { if (active) setUser(u); }).catch(e => {
      if (!active) return;
      if (e.status === 401 || e.status === 403) setAuth(null);
      else setAuthError(e.message);
    }).finally(() => { if (active) setRestoring(false); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!user || !["tenant_admin", "super_admin"].includes(user.role)) return;
    let active = true;
    api("/v1/onboarding").then(d => { if (active && (!d.completedAt || !d.ready)) setView("onboarding"); }).catch(() => {});
    return () => { active = false; };
  }, [user]);
  if (restoring) return <p role="status" style={{ padding: 32 }}>Restoring your workspace…</p>;
  if (authError) return <div className="vp-setup" style={{ padding: 32 }}><p role="alert">{authError}</p><button onClick={() => window.location.reload()}>Retry connection</button><button onClick={() => { setAuth(null); setAuthError(""); }}>Sign in again</button></div>;
  if (!getToken() || !user) return <Auth onLogin={u => { setView("overview"); setSelectedSession(null); setUser(u); }} />;
  const isAdmin = ["tenant_admin", "super_admin"].includes(user.role);

  const views = {
    overview: <Overview />,
    sessions: <Sessions onSelectSession={setSelectedSession} />,
    ...(["super_admin", "tenant_admin", "compliance_reviewer"].includes(user.role) ? { review: <ReviewQueue onSelectSession={setSelectedSession} /> } : {}),
    ...(user.role !== "developer" ? { reports: <Reports />, faceCompare: <FaceCompare isAdmin={isAdmin} canReview={["super_admin", "tenant_admin", "compliance_reviewer"].includes(user.role)} onSelectSession={setSelectedSession} onOpenSettings={() => setView("settings")} /> } : {}),
    ...(isAdmin ? { onboarding: <Onboarding onExit={() => setView("overview")} onSelectSession={setSelectedSession} />, settings: <Settings /> } : {}),
    webhooks: <Webhooks canManage={isAdmin} />
  };

  const NAV_LABELS = {
    overview: "Overview", sessions: "Sessions", review: "Manual Review",
    reports: "Reports", faceCompare: "Face Compare", settings: "Settings", webhooks: "Webhooks", onboarding: "Get started"
  };

  return (
    <div className="vp-dashboard-shell" style={{ display: "flex", minHeight: "100vh", fontFamily: "system-ui, -apple-system, sans-serif" }}>
      <nav className="vp-dashboard-nav" style={{ width: 200, background: "#111827", color: "#D1D5DB", padding: 16, flexShrink: 0 }}>
        <h3 style={{ color: "#fff", margin: "0 0 20px", fontSize: 16 }}>Verix</h3>
        {Object.keys(views).map((v) => (
          <button key={v} type="button" aria-current={view === v ? "page" : undefined}
            onClick={() => { setView(v); setSelectedSession(null); }}
            style={{
              padding: "8px 10px", border: 0, borderRadius: 6, marginBottom: 4, cursor: "pointer",
              background: view === v ? PRIMARY : "transparent",
              color: view === v ? "#fff" : "#D1D5DB"
            }}>
            {NAV_LABELS[v]}
          </button>
        ))}
        <div style={{ marginTop: 32, fontSize: 12 }}>
          {user.email}<br />
          <span style={{ color: "#9CA3AF" }}>{user.role}</span><br />
          <button onClick={() => { setAuth(null); setSelectedSession(null); setUser(null); }}
            style={{ marginTop: 8, background: "none", border: "1px solid #4B5563", color: "#D1D5DB", borderRadius: 4, padding: "4px 8px" }}>
            Sign out
          </button>
        </div>
      </nav>

      <main style={{ flex: 1, minWidth: 0, padding: 24, maxWidth: 1200, overflowY: "auto" }}>
        {views[view]}
      </main>

      {/* Session Detail Slide-in Panel */}
      {selectedSession && (
        <SessionDetail
          key={selectedSession}
          sessionId={selectedSession}
          onClose={() => setSelectedSession(null)}
        />
      )}
    </div>
  );
}

// ─── Login ────────────────────────────────────────────────────────────────────

// ─── Shared hooks & components ────────────────────────────────────────────────

function useData(path, deps = []) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const reqIdRef = useRef(0);
  const reload = useCallback(() => {
    const id = ++reqIdRef.current;
    api(path).then((d) => {
      if (id === reqIdRef.current) {
        setData(d);
        setError(null);
      }
    }).catch((err) => {
      if (id === reqIdRef.current) setError(err);
    });
    return () => { if (id === reqIdRef.current) reqIdRef.current++; };
  }, [path]);
  useEffect(() => {
    return reload();
  }, deps.concat(reload));
  return { data, error, reload };
}

function StatusPill({ status }) {
  const color = STATUS_COLORS[status] || "#6B7280";
  return (
    <span style={{
      background: color + "22", color,
      padding: "2px 8px", borderRadius: 999, fontSize: 12, fontWeight: 600, whiteSpace: "nowrap"
    }}>{status}</span>
  );
}

function Card({ title, children, style }) {
  return (
    <div style={{ background: "#fff", borderRadius: 10, padding: 16, marginBottom: 16, boxShadow: "0 1px 3px rgba(0,0,0,0.08)", ...style }}>
      {title && <h3 style={{ margin: "0 0 12px", fontSize: 15 }}>{title}</h3>}
      {children}
    </div>
  );
}

function Spinner() {
  return (
    <div style={{ width: 20, height: 20, borderRadius: "50%", border: "2px solid #E5E7EB", borderTopColor: PRIMARY, animation: "spin .6s linear infinite", display: "inline-block" }}>
      <style>{"@keyframes spin{to{transform:rotate(360deg)}}"}</style>
    </div>
  );
}

function ReasonCodes({ codes }) {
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

// ─── Overview ─────────────────────────────────────────────────────────────────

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

// ─── Sessions ─────────────────────────────────────────────────────────────────

function Sessions({ onSelectSession }) {
  const [status, setStatus] = useState("");
  const { data, error } = useData(
    `/v1/dashboard/sessions${status ? `?status=${status}` : ""}`,
    [status]
  );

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
                onClick={() => onSelectSession(s.sessionId)}
                style={{
                  borderTop: "1px solid #F3F4F6", cursor: "pointer",
                  transition: "background .1s"
                }}
                onMouseEnter={(e) => e.currentTarget.style.background = "#F9FAFB"}
                onMouseLeave={(e) => e.currentTarget.style.background = "transparent"}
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

// ─── Session Detail Panel ─────────────────────────────────────────────────────

function SessionDetail({ sessionId, onClose }) {
  const [resultId, setResultId] = useState("");
  const history = useData(`/v1/dashboard/sessions/${sessionId}/results`, [sessionId]);
  return <SessionDetailContent key={`${sessionId}:${resultId}`} sessionId={sessionId} onClose={onClose}
    resultId={resultId} onSelectResult={setResultId} history={history} />;
}

function SessionDetailContent({ sessionId, onClose, resultId, onSelectResult, history }) {
  const query = resultId ? `?resultId=${encodeURIComponent(resultId)}` : "";
  const { data, error } = useData(`/v1/dashboard/sessions/${sessionId}${query}`, [sessionId, resultId]);
  const attempts = useData(`/v1/dashboard/sessions/${sessionId}/attempts`, [sessionId]);
  const panelRef = useRef(null);

  // Close on outside click
  useEffect(() => {
    function handler(e) {
      if (panelRef.current && !panelRef.current.contains(e.target)) onClose();
    }
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [onClose]);

  const rowStyle = { display: "flex", justifyContent: "space-between", padding: "6px 0", borderBottom: "1px solid #F3F4F6", fontSize: 13 };
  const labelStyle = { color: "#6B7280" };
  const valStyle = { fontWeight: 500, textAlign: "right", maxWidth: "55%" };

  function ScoreBar({ label, value }) {
    if (value == null) return null;
    const pct = Math.round(value * 100);
    const color = value >= 0.85 ? STATUS_COLORS.approved : value >= 0.7 ? STATUS_COLORS.manual_review : STATUS_COLORS.rejected;
    return (
      <div style={{ marginBottom: 10 }}>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 3 }}>
          <span style={{ color: "#6B7280" }}>{label}</span>
          <span style={{ fontWeight: 600, color }}>{pct}%</span>
        </div>
        <div style={{ height: 6, background: "#F3F4F6", borderRadius: 3, overflow: "hidden" }}>
          <div style={{ height: "100%", width: `${pct}%`, background: color, borderRadius: 3, transition: "width .4s" }} />
        </div>
      </div>
    );
  }

  return (
    <>
      {/* Overlay backdrop */}
      <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.3)", zIndex: 100 }} />

      {/* Slide-in panel */}
      <div ref={panelRef} style={{
        position: "fixed", top: 0, right: 0, bottom: 0, width: 440, maxWidth: "100vw", boxSizing: "border-box",
        background: "#fff", boxShadow: "-4px 0 24px rgba(0,0,0,0.15)",
        zIndex: 101, overflowY: "auto", padding: 24
      }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
          <h3 style={{ margin: 0, fontSize: 16 }}>Session Detail</h3>
          <button onClick={onClose} style={{ background: "none", border: 0, cursor: "pointer", fontSize: 20, color: "#6B7280", lineHeight: 1 }}>✕</button>
        </div>

        <label style={{ display: "block", fontSize: 13, marginBottom: 16 }}>
          Result / Attempt
          <select aria-label="Result / Attempt" value={resultId} onChange={event => onSelectResult(event.target.value)}
            style={{ display: "block", width: "100%", minWidth: 0, marginTop: 6, padding: 8, border: "1px solid #D1D5DB", borderRadius: 4 }}>
            <option value="">Current attempt</option>
            {(history.data?.results || []).map((result, index) => (
              <option key={result.resultId} value={result.resultId}>
                Result {history.data.results.length - index} | {result.createdAt.slice(0, 19).replace("T", " ")} | {(result.attemptId || "").slice(0, 8)}
              </option>
            ))}
          </select>
        </label>
        {history.error && <p role="alert" style={{ color: "#DC2626", fontSize: 13 }}>Result history: {history.error.message}</p>}
        {error && <p style={{ color: "#DC2626", fontSize: 14 }}>{error.message}</p>}
        {!data && !error && <div style={{ textAlign: "center", padding: 32 }}><Spinner /></div>}

        {data && (
          <>
            <div style={{ marginBottom: 16 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                <StatusPill status={data.status} />
                {data.riskLevel && <StatusPill status={data.riskLevel} />}
              </div>
              <code style={{ fontSize: 11, color: "#6B7280", wordBreak: "break-all" }}>{data.sessionId}</code>
              {data.historicalResult && <p style={{ fontSize: 12, color: "#6B7280" }}>Stored result | Current session: {data.currentStatus}</p>}
              {!data.resultId && <p style={{ fontSize: 12, color: "#6B7280" }}>No result for the current attempt.</p>}
              {data.overdue && <p style={{ fontSize: 12, color: "#B45309" }}>Session overdue; expiry cleanup pending.</p>}
            </div>

            {/* Basic info */}
            <div style={{ marginBottom: 16 }}>
              <div style={rowStyle}>
                <span style={labelStyle}>Customer ref</span>
                <span style={valStyle}>{data.customerReference || "—"}</span>
              </div>
              <div style={rowStyle}>
                <span style={labelStyle}>Type</span>
                <span style={valStyle}>{data.verificationType || "—"}</span>
              </div>
              <div style={rowStyle}>
                <span style={labelStyle}>Environment</span>
                <span style={valStyle}>{data.isLive ? "🟢 Live" : "🧪 Test"}</span>
              </div>
              <div style={rowStyle}>
                <span style={labelStyle}>Created</span>
                <span style={valStyle}>{data.createdAt?.slice(0, 19).replace("T", " ")}</span>
              </div>
              <div style={rowStyle}>
                <span style={labelStyle}>Completed</span>
                <span style={valStyle}>{data.completedAt ? data.completedAt.slice(0, 19).replace("T", " ") : "—"}</span>
              </div>
              {data.resultAt && <div style={rowStyle}><span style={labelStyle}>Result recorded</span><span style={valStyle}>{data.resultAt.slice(0, 19).replace("T", " ")}</span></div>}
              {data.expiresAt && !data.completedAt && (
                <div style={rowStyle}>
                  <span style={labelStyle}>Expires</span>
                  <span style={valStyle}>{data.expiresAt.slice(0, 19).replace("T", " ")}</span>
                </div>
              )}
            </div>

            {/* Scores */}
            {(data.liveness || data.faceMatch || data.document) && (
              <div style={{ marginBottom: 16 }}>
                <h4 style={{ margin: "0 0 10px", fontSize: 13, color: "#374151", textTransform: "uppercase", letterSpacing: 0.5 }}>Scores</h4>
                {/* Sections are OMITTED by the API for non-applicable types:
                    ID_ONLY has no liveness/face-match, FACE_ONLY no document */}
                {data.liveness !== undefined && <ScoreBar label="Liveness" value={data.liveness?.score} />}
                {data.faceMatch !== undefined && <ScoreBar label="Face Match" value={data.faceMatch?.similarityScore} />}
                {data.document !== undefined && <ScoreBar label="OCR Confidence" value={data.document?.ocrConfidence} />}

                {data.liveness && (
                  <div style={rowStyle}>
                    <span style={labelStyle}>Liveness status</span>
                    <span style={valStyle}>{data.liveness.status || "—"}</span>
                  </div>
                )}
                {data.faceMatch && (
                  <div style={rowStyle}>
                    <span style={labelStyle}>Face match status</span>
                    <span style={valStyle}>{data.faceMatch.status || "—"}</span>
                  </div>
                )}
                {data.document && (
                  <div style={rowStyle}>
                    <span style={labelStyle}>Document status</span>
                    <span style={valStyle}>{data.document.status || "—"}</span>
                  </div>
                )}
              </div>
            )}

            {/* Attempt history (retry flow) */}
            {attempts.data?.attempts?.length > 1 && (
              <div style={{ marginBottom: 16 }}>
                <h4 style={{ margin: "0 0 10px", fontSize: 13, color: "#374151", textTransform: "uppercase", letterSpacing: 0.5 }}>
                  Attempts ({attempts.data.attemptCount})
                </h4>
                {attempts.data.attempts.map((a) => (
                  <div key={a.attempt} style={{ marginBottom: 8, paddingLeft: 10, borderLeft: "2px solid #E5E7EB" }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>
                      #{a.attempt} <span style={{ color: "#6B7280", fontWeight: 400 }}>
                        {a.trigger === "initial" ? "first attempt" : a.trigger === "retry_manual_upload" ? "retry (manual upload)" : "retry"}
                        {a.startedAt ? ` · ${a.startedAt.slice(0, 19).replace("T", " ")}` : ""}
                      </span>
                    </div>
                    {a.events.map((e, i) => (
                      <div key={i} style={{ fontSize: 12, color: "#6B7280" }}>
                        {e.action}{e.status ? ` → ${e.status}` : ""}{e.reasonCodes?.length ? ` (${e.reasonCodes.join(", ")})` : ""}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}

            {/* Liveness auto-approve waiver (codes the rule overrode) */}
            {data.decision?.waivedReasonCodes?.length > 0 && (
              <div style={{ marginBottom: 16, padding: "8px 10px", background: "#F3F4F6", borderRadius: 6, fontSize: 12, color: "#374151" }}>
                <strong>Liveness auto-approve rule applied</strong>
                {data.decision.livenessWaiver === "score" ? " (passive score above the auto-approve threshold)" : data.decision.livenessWaiver === "challenge" ? " (active challenge passed)" : ""}.
                Overrode: {data.decision.waivedReasonCodes.join(", ")}
              </div>
            )}

            {/* Decision reason codes */}
            {data.decision?.reasonCodes?.length > 0 && (
              <div style={{ marginBottom: 16 }}>
                <h4 style={{ margin: "0 0 8px", fontSize: 13, color: "#374151", textTransform: "uppercase", letterSpacing: 0.5 }}>
                  Decision Reasons
                </h4>
                <ReasonCodes codes={data.decision.reasonCodes} />
                {data.decision.reasonCodes.includes("MISSING_CAPTURES") && data.diagnostics?.missing && (
                  <p style={{ fontSize: 12, color: "#B45309", margin: "6px 0 0" }}>
                    Worker saw evidence: {(data.diagnostics.evidenceTypesSeen || []).join(", ") || "none"} —
                    missing: {Object.entries(data.diagnostics.missing).filter(([, v]) => v).map(([k]) => k).join(", ") || "?"}
                  </p>
                )}
                {data.decision.reasonCodes.includes("MISSING_CAPTURES") && data.diagnostics && !data.diagnostics.pipelineVersion && (
                  <p style={{ fontSize: 12, color: "#B45309", margin: "6px 0 0" }}>
                    This decision was made by an OUTDATED worker process (no pipeline
                    version recorded). Restart the worker and create a new session.
                  </p>
                )}
              </div>
            )}
            {data.diagnostics?.pipelineVersion && (
              <p style={{ fontSize: 11, color: "#6B7280", margin: "0 0 12px", overflowWrap: "anywhere" }}>
                Judged by pipeline {data.diagnostics.pipelineVersion}{data.release?.commit ? ` · build ${String(data.release.commit).slice(0, 7)}` : ""}{data.release?.policyVersion && data.release.policyVersion !== data.diagnostics.pipelineVersion ? ` · policy ${data.release.policyVersion}` : ""}
                <br />Source digest: {data.release?.sourceDigest || "Not recorded"}
              </p>
            )}
            {data.policy && <div style={{ padding: 12, background: "#F9FAFB", borderRadius: 8, marginBottom: 12, fontSize: 13 }}>
              <strong>Liveness policy {data.policy.version}</strong>
              <p>Capture order is enforced. Direction consistency is {data.policy.consistency === "reject" || data.policy.consistency === "enforced" ? "enforced" : data.policy.consistency === "review" ? "reviewed, not auto-rejected" : "recorded only (the pose model's turn direction is not reliable enough to act on)"}. Each action needs at least {data.policy.minimumDistinctFrames} distinct observations. Identity continuity is judged on the best frontal frame; missing frontal evidence requires review.</p>
              <p>Screen illumination and texture measurements are experimental; screen illumination is opt-in per user, so an enforcing tenant sees users who decline it here. Camera labels and capture timing are advisory signals.</p>
              <p>{data.policy.validated && data.policy.fingerprint ? "Matching release validation recorded." : "No matching release validation recorded."}</p>
              {data.policy.fingerprint && <details style={{ overflowWrap: "anywhere" }}><summary>Validation record</summary>
                <p>Fingerprint: {data.policy.fingerprint}</p><p>Dataset: {data.policy.dataset || "Not recorded"}</p><p>Evaluation: {data.policy.evaluation || "Not recorded"}</p>
              </details>}
            </div>}
            {data.livenessSignals?.passive && <div style={{ marginBottom: 16, fontSize: 12 }}>
              <h4 style={{ margin: "0 0 8px", fontSize: 13 }}>Passive Diagnostics</h4>
              <div style={rowStyle}><span style={labelStyle}>Selfie score</span><span style={valStyle}>{data.livenessSignals.passive.score?.toFixed(3) ?? "Not recorded"}</span></div>
              <div style={rowStyle}><span style={labelStyle}>Frontal median (record only)</span><span style={valStyle}>{data.livenessSignals.passive.passiveAggregate?.frontalMedian?.toFixed(3) ?? "Not recorded"}</span></div>
              <div style={rowStyle}><span style={labelStyle}>Frontal frame scores</span><span style={{ ...valStyle, overflowWrap: "anywhere" }}>{data.livenessSignals.passive.passiveAggregate?.frameScores?.map(score => score.toFixed(3)).join(", ") || "Not recorded"}</span></div>
            </div>}
            {/* v5 E2: active-liveness evidence for the reviewer */}
            {data.livenessChallenge && <ChallengeDetail lc={data.livenessChallenge} identity={data.livenessIdentity} telemetry={data.captureTelemetry} signals={data.livenessSignals} />}
            <div style={rowStyle}>
              <span style={labelStyle}>Consent</span>
              <span style={valStyle}>
                {data.consent
                  ? `Recorded ${new Date(data.consent.at).toLocaleString()}${data.consent.copyVersion ? ` (v${data.consent.copyVersion})` : ""}`
                  : "Not recorded"}
              </span>
            </div>

            {/* Extracted document data */}
            {data.document && (
              <div style={{ marginBottom: 16 }}>
                <h4 style={{ margin: "0 0 8px", fontSize: 13, color: "#374151", textTransform: "uppercase", letterSpacing: 0.5 }}>
                  ID Details
                </h4>
                {typeof data.document.extractedData?.source === "string" && data.document.extractedData.source.includes("not validated") && (
                  <p style={{ fontSize: 12, color: "#B45309", margin: "0 0 8px" }}>
                    Extraction-only OCR: the fields below were read off the image but
                    not verified against any authority (verification phase pending).
                  </p>
                )}
                {data.document.extractedData && typeof data.document.extractedData === "object" ? (
                  <>
                    {Object.entries(data.document.extractedData).filter(([k]) => k !== "rawText").map(([k, v]) => (
                      <div key={k} style={rowStyle}>
                        <span style={labelStyle}>{k.replace(/[_-]/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase())}</span>
                        <span style={valStyle}>{v == null ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v)}</span>
                      </div>
                    ))}
                    {data.document.extractedData.rawText && (
                      <details style={{ marginTop: 8 }}>
                        <summary style={{ fontSize: 12, color: "#6B7280", cursor: "pointer" }}>Raw OCR text</summary>
                        <pre style={{ background: "#F9FAFB", padding: 10, borderRadius: 6, fontSize: 11, overflow: "auto", margin: "6px 0 0", whiteSpace: "pre-wrap" }}>
                          {data.document.extractedData.rawText}
                        </pre>
                      </details>
                    )}
                  </>
                ) : (
                  <p style={{ fontSize: 12, color: "#9CA3AF", margin: 0 }}>
                    {data.diagnostics?.document?.available === false
                      ? "No text extracted from this document because ID OCR is not available in the current worker provider/configuration. Configure FACEPLUGIN_IDOCR_URL with the Faceplugin ID OCR service to extract document text. Scores and evidence photos are unaffected."
                      : "No text extracted from this document. The ID OCR service could not read the image. Scores and evidence photos are unaffected."}
                  </p>
                )}
              </div>
            )}

            {/* Evidence photos */}
            <EvidenceGallery sessionId={sessionId} resultId={data.resultId || ""} />
          </>
        )}
      </div>
    </>
  );
}

// ─── Evidence Gallery ─────────────────────────────────────────────────────────

const FILE_TYPE_LABELS = {
  id_front: "ID Front",
  id_back: "ID Back",
  selfie: "Selfie",
  liveness_frame: "Liveness Frame"
};

/* __VP_API_BASE__ is injected by Vite at build time (same as in api.js) */
function EvidenceGallery({ sessionId, resultId = "" }) {
  const query = resultId ? `?resultId=${encodeURIComponent(resultId)}` : "";
  const { data, error } = useData(`/v1/dashboard/sessions/${sessionId}/evidence${query}`, [sessionId, resultId]);
  const [lightbox, setLightbox] = useState(null); // full-size image URL

  if (error) return <p style={{ color: "#DC2626", fontSize: 13 }}>Could not load evidence: {error.message}</p>;
  if (!data) return <div style={{ color: "#6B7280", fontSize: 13, padding: "8px 0" }}><Spinner /> Loading photos…</div>;
  if (!data.evidence || data.evidence.length === 0) {
    return <p style={{ color: "#9CA3AF", fontSize: 13 }}>No evidence files captured for this session.</p>;
  }

  return (
    <div style={{ marginBottom: 16 }}>
      <h4 style={{ margin: "0 0 10px", fontSize: 13, color: "#374151", textTransform: "uppercase", letterSpacing: 0.5 }}>
        Evidence Photos ({data.evidence.length})
      </h4>
      <p style={{ fontSize: 12, color: data.attribution === "consumed" ? "#6B7280" : "#B45309", overflowWrap: "anywhere" }}>
        {data.attribution === "consumed" ? "Consumed by this result" : "Attempt evidence: exact result attribution unavailable"}
        {data.attemptId ? ` | ${data.attemptId}` : ""}
      </p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
        {data.evidence.map((ev) => {
          const imgSrc = `${__VP_API_BASE__}${ev.serveUrl}`;
          const title = FILE_TYPE_LABELS[ev.fileType] || ev.fileType;
          const subtitle = ev.label ? ` — ${ev.label.replace(/_/g, " ")}` : "";
          return (
            <div key={ev.evidenceId}
              onClick={() => setLightbox(imgSrc)}
              style={{ cursor: "pointer", borderRadius: 8, overflow: "hidden", border: "1px solid #E5E7EB", background: "#F9FAFB" }}>
              <img
                src={imgSrc}
                alt={title + subtitle}
                style={{ width: "100%", height: 110, objectFit: "contain", display: "block" }}
                onError={(e) => { e.target.style.display = "none"; e.target.nextSibling.style.display = "flex"; }}
              />
              <div style={{ display: "none", height: 110, alignItems: "center", justifyContent: "center", color: "#9CA3AF", fontSize: 12 }}>
                ⚠️ Load failed
              </div>
              <div style={{ padding: "4px 8px", fontSize: 11, color: "#6B7280", fontWeight: 500, overflowWrap: "anywhere" }}>
                {title}{subtitle}
                <br />{ev.attemptId ? `Attempt ${ev.attemptId.slice(0, 8)}` : ""}
                <br />{ev.createdAt?.slice(0, 19).replace("T", " ")}
              </div>
            </div>
          );
        })}
      </div>

      {/* Lightbox */}
      {lightbox && (
        <div
          onClick={() => setLightbox(null)}
          style={{
            position: "fixed", inset: 0, background: "rgba(0,0,0,0.85)",
            zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center"
          }}>
          <img src={lightbox} alt="Evidence"
            style={{ maxWidth: "90vw", maxHeight: "90vh", borderRadius: 8, objectFit: "contain" }} />
          <button
            onClick={() => setLightbox(null)}
            style={{
              position: "absolute", top: 16, right: 16, background: "rgba(255,255,255,0.15)",
              border: 0, color: "#fff", fontSize: 24, cursor: "pointer", borderRadius: "50%",
              width: 40, height: 40, display: "flex", alignItems: "center", justifyContent: "center"
            }}>✕</button>
        </div>
      )}
    </div>
  );
}


/** Per-action active-liveness evidence (v5 E2) — why the challenge passed or failed. */
function ChallengeDetail({ lc, identity, telemetry, signals }) {
  const telByAction = new Map((telemetry?.actions || []).map((a) => [a.action, a]));
  const cell = { padding: "4px 8px", borderBottom: "1px solid #F3F4F6", fontSize: 12, whiteSpace: "nowrap" };
  const head = { ...cell, fontWeight: 600, color: "#6B7280", textTransform: "uppercase", fontSize: 10, letterSpacing: 0.5 };
  const yes = (v) => (v === true ? "✓" : v === false ? "✗" : "–");
  return (
    <div style={{ marginBottom: 16 }}>
      <h4 style={{ margin: "0 0 8px", fontSize: 13, color: "#374151", textTransform: "uppercase", letterSpacing: 0.5 }}>
        Liveness challenge {lc.ok ? <span style={{ color: "#059669" }}>passed</span> : <span style={{ color: "#DC2626" }}>failed</span>}
        {lc.reasonCodes?.length ? <span style={{ color: "#6B7280", fontWeight: 400 }}> — {lc.reasonCodes.join(", ")}</span> : null}
      </h4>
      <div style={{ overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", width: "100%" }}>
          <thead><tr>
            {["Action", "Face", "Live", "Pose", "Yaw°", "Pitch°", "Motion", "3D", "Expr", "Frames", "Mode", "Trigger", "Coaching"].map((h) => <th key={h} style={head}>{h}</th>)}
          </tr></thead>
          <tbody>
            {(lc.actions || []).map((a) => {
              const pa = lc.perAction?.[a] || {};
              const t = telByAction.get(a);
              return (
                <tr key={a}>
                  <td style={cell}>{a}</td>
                  <td style={cell}>{yes(pa.present)}</td>
                  <td style={cell} title={pa.failureStage === "passive_floor" ? `Passive maximum ${pa.score?.toFixed(3)} below floor ${pa.passiveFloor}` : ""}>
                    {pa.failureStage === "passive_floor" ? `Below ${pa.passiveFloor}` : yes(pa.live)}
                  </td>
                  <td style={cell}>{pa.failureStage === "passive_floor" ? "not evaluated" : pa.poseChecked ? yes(pa.poseOk) : pa.poseProviderUnavailable ? "no provider" : "n/a"}</td>
                  <td style={cell}>{pa.peakYaw != null ? `${pa.peakYaw > 0 ? "+" : ""}${pa.peakYaw}` : "–"}</td>
                  <td style={cell}>{pa.peakPitch != null ? `${pa.peakPitch > 0 ? "+" : ""}${pa.peakPitch}` : "–"}</td>
                  <td style={cell}>{pa.trajectoryChecked ? (pa.trajectoryOk ? "ok" : "static") : "–"}</td>
                  <td style={cell} title={pa.rigidity ? `nose residual ${pa.rigidity.maxResidual} / IOD, motion ${pa.rigidity.motion}` : ""}>{pa.rigidity ? (pa.rigidity.ok ? "ok" : "FLAT") : "–"}</td>
                  <td style={cell} title={pa.expression ? JSON.stringify(pa.expression) : ""}>{pa.expression ? (pa.expression.ok ? "ok" : "✗") : "–"}</td>
                  <td style={cell}>{t?.frames ?? "–"}{pa.manualFrames ? ` (${pa.manualFrames} manual)` : ""}</td>
                  <td style={cell}>{t?.mode || "–"}{t?.reissued ? " · reissued" : ""}</td>
                  <td style={cell}>{t?.msToTrigger != null ? `${t.msToTrigger} ms` : "–"}</td>
                  <td style={cell}>{t?.hints?.length ? t.hints.join(", ") : "–"}{t?.wrongWay ? ` (wrong way ×${t.wrongWay})` : ""}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p style={{ fontSize: 12, color: "#6B7280", margin: "8px 0 0" }}>
        Direction consistency: {lc.consistency ? (lc.consistency.ok ? "ok" : "INCONSISTENT") : "n/a"} ·
        Sequence: {lc.sequence ? (lc.sequence.ok ? `ok (${Math.round((lc.sequence.challengeSpanMs || 0) / 1000)} s)` : "INVALID") : "n/a"} ·
        Binding rejects: {lc.bindingRejected || 0} ·
        Performer ↔ selfie: {identity && typeof identity.score === "number" ? identity.score.toFixed(2) : "n/a"}
        {telemetry?.detectMs ? ` · detect ${telemetry.detectMs} ms/pass` : ""}
      </p>
      {signals && (signals.flash || signals.texture || signals.telemetryAnomaly) && (
        <p style={{ fontSize: 12, color: "#6B7280", margin: "4px 0 0" }}>
          Screen flash: {signals.flash ? (signals.flash.ok === true ? `responded (r=${signals.flash.score})` : signals.flash.ok === false ? `${signals.flash.reason} (r=${signals.flash.score}, Δ=${signals.flash.magnitude})` : `inconclusive (${signals.flash.reason})`) : "not captured"}
          {signals.flash?.enforced ? " · enforced" : ""}
          {signals.texture ? ` · texture: moiré ${signals.texture.moire ?? "–"}, HF ${signals.texture.hfRatio ?? "–"}, glow ${signals.texture.glowFrac ?? "–"}` : ""}
          {signals.telemetryAnomaly ? ` · telemetry anomaly: ${(signals.telemetryAnomaly.flags || []).join(", ")}` : ""}
        </p>
      )}
    </div>
  );
}

function ReviewQueue({ onSelectSession }) {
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
            <button type="button" onClick={() => onSelectSession?.(c.sessionId)}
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

// ─── Reports ──────────────────────────────────────────────────────────────────

function Reports() {
  const [days, setDays] = useState(30);
  const volume = useData(`/v1/reports/volume?days=${days}`, [days]);
  const reasons = useData(`/v1/reports/rejection-reasons?days=${days}`, [days]);
  const usage = useData("/v1/reports/usage?months=6", []);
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

// ─── Face Compare ─────────────────────────────────────────────────────────────

const FC_ERRORS = [
  ["400", "VALIDATION_ERROR", "Bad or missing URL or base64, both sent for one image, image host error, not an image, over the size limit"],
  ["401", "INVALID_API_KEY", "Missing key, or a public key (a secret key is required)"],
  ["404", "SESSION_NOT_FOUND / NOT_FOUND", "sessionId is not yours, or the session has no stored selfie"],
  ["422", "MULTIPLE_FACES_DETECTED", "An image holds more than one face (details.field, details.faceCount)"],
  ["429", "RATE_LIMITED", "20 calls/min single, 5 calls/min batch, per tenant (Retry-After header)"],
  ["503", "PROVIDER_UNAVAILABLE", "Face engine down; retry later"]
];

function FaceCompare({ isAdmin, canReview, onSelectSession, onOpenSettings }) {
  const [days, setDays] = useState(30);
  const [open, setOpen] = useState(null); // id of the expanded call
  const { data, error, reload } = useData(`/v1/reports/face-compares?days=${days}`, [days]);
  const cfg = data?.config;
  const pre = { background: "#111827", color: "#E5E7EB", padding: 12, borderRadius: 8, fontSize: 12, overflowX: "auto", margin: "0 0 12px" };
  const th = { textAlign: "left", padding: "6px 8px", color: "#6B7280", fontWeight: 600, fontSize: 12, borderBottom: "1px solid #E5E7EB", whiteSpace: "nowrap" };
  const td = { padding: "6px 8px", borderBottom: "1px solid #F3F4F6", fontSize: 13, verticalAlign: "top" };
  const btn = { padding: "8px 12px", borderRadius: 6, border: "1px solid #D1D5DB", background: "#fff", fontSize: 13, cursor: "pointer" };
  const curl = (path, body) => `curl -X POST ${__VP_API_BASE__}${path} \\\n  -H "Authorization: Bearer $VERIFYPASS_SECRET_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '${body}'`;

  return (
    <>
      <h2 style={{ marginTop: 0 }}>Face Compare</h2>
      {error && <p role="alert" style={{ color: "#DC2626" }}>{error.message}</p>}

      <Card title="Integration">
        <p style={{ fontSize: 13, color: "#374151", marginTop: 0 }}>
          Compares two face photos from your server. Each photo is an https URL or base64. Authenticate with a <strong>secret</strong> API key
          {isAdmin ? <> (<button type="button" onClick={onOpenSettings} style={{ background: "none", border: 0, padding: 0, color: PRIMARY, cursor: "pointer", fontSize: 13 }}>manage keys in Settings</button>)</> : " (ask an admin for one)"}.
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
                {data.calls.map((c, i) => (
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
                        <button type="button" onClick={() => onSelectSession(c.referenceSessionId)} style={{ background: "none", border: 0, padding: 0, marginLeft: 6, color: PRIMARY, cursor: "pointer", fontSize: 12 }}>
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
                        <FaceCompareDetail call={c} canReview={canReview} onChanged={reload} th={th} td={td} btn={btn} />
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

function FaceCompareDetail({ call: c, canReview, onChanged, th, td, btn }) {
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
          {c.reviews.map((r, n) => (
            <div key={n} style={{ marginTop: 4 }}>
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

// ─── Settings ─────────────────────────────────────────────────────────────────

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

function Settings() {
  const { data, error, reload } = useData("/v1/settings");
  const [draft, setDraft] = useState(null);
  const [retentionDraft, setRetentionDraft] = useState(null);
  const [msg, setMsg] = useState(null);
  const [newKey, setNewKey] = useState(null);
  const [confirmPending, setConfirmPending] = useState(null); // { id, action }
  const keys = useData("/v1/settings/api-keys");

  useEffect(() => {
    if (data && !draft) {
      const o = data.thresholds.overrides;
      setDraft({
        livenessReject: o.liveness?.reject ?? null, livenessPass: o.liveness?.pass ?? null,
        livenessAutoApprove: o.liveness?.autoApprove ?? null,
        challengePassApproves: o.liveness?.challengePassApproves ?? null,
        faceReject: o.faceMatch?.reject ?? null, facePass: o.faceMatch?.pass ?? null,
        maxFailedAttempts: o.maxFailedAttempts ?? null,
        maxIdentitiesPerDevice: o.risk?.maxIdentitiesPerDevice ?? null,
        maxSessionsPerIpPerHour: o.risk?.maxSessionsPerIpPerHour ?? null
      });
      setRetentionDraft({ ...data.retention.overrides });
    }
  }, [data, draft]);

  async function saveThresholds() {
    setMsg(null);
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
    try {
      await api("/v1/settings/thresholds", { method: "PUT", body });
      setMsg("Thresholds saved — applied to the next verification.");
      setDraft(null);
      reload();
    } catch (e) {
      setMsg(`Error: ${e.message}`);
    }
  }

  async function saveRetention() {
    setMsg(null);
    try {
      await api("/v1/settings/retention", { method: "PUT", body: retentionDraft });
      setMsg("Retention policy saved.");
      setRetentionDraft(null);
      reload();
    } catch (e) {
      setMsg(`Error: ${e.message}`);
    }
  }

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
  if (!data || !draft) return <div style={{ color: "#6B7280", fontSize: 14 }}><Spinner /> Loading…</div>;
  const eff = data.thresholds.effective;

  return (
    <>
      <h2 style={{ marginTop: 0 }}>Settings</h2>
      {msg && <p style={{ color: msg.startsWith("Error") ? "#DC2626" : "#059669", fontSize: 14 }}>{msg}</p>}

      <Card title="Decision thresholds (risk rules)">
        <p style={{ color: "#6B7280", fontSize: 13, marginTop: 0 }}>
          Blank = platform default. Effective now: liveness {eff.liveness.reject}–{eff.liveness.pass},
          face match {eff.faceMatch.reject}–{eff.faceMatch.pass}. Scores below "reject" are rejected,
          between the two go to manual review. Liveness auto-approve: a passive score above {eff.liveness.autoApprove}
          {eff.liveness.challengePassApproves !== false ? " or a passed active challenge" : ""} approves the liveness gate
          and waives liveness-quality flags (identity, replay and tamper flags still apply).
        </p>
        <NumField label="Liveness: auto-approve above (1 = off)" value={draft.livenessAutoApprove}
          onChange={(v) => setDraft({ ...draft, livenessAutoApprove: v })}
          hint={`${data.thresholds.bounds.liveness.autoApproveMin ?? 0.3}–${data.thresholds.bounds.liveness.autoApproveMax ?? 1}, default ${data.thresholds.defaults.liveness.autoApprove}`} />
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, margin: "4px 0 10px" }}>
          <input type="checkbox"
            checked={draft.challengePassApproves ?? eff.liveness.challengePassApproves !== false}
            onChange={(e) => setDraft({ ...draft, challengePassApproves: e.target.checked })} />
          A passed active liveness challenge approves the liveness gate
        </label>
        <NumField label="Liveness: reject below" value={draft.livenessReject}
          onChange={(v) => setDraft({ ...draft, livenessReject: v })} hint={`min ${data.thresholds.bounds.liveness.rejectMin}`} />
        <NumField label="Liveness: pass at or above" value={draft.livenessPass}
          onChange={(v) => setDraft({ ...draft, livenessPass: v })} hint={`max ${data.thresholds.bounds.liveness.passMax}`} />
        <NumField label="Face match: reject below" value={draft.faceReject}
          onChange={(v) => setDraft({ ...draft, faceReject: v })} hint={`min ${data.thresholds.bounds.faceMatch.rejectMin}`} />
        <NumField label="Face match: pass at or above" value={draft.facePass}
          onChange={(v) => setDraft({ ...draft, facePass: v })} hint={`max ${data.thresholds.bounds.faceMatch.passMax}`} />
        <NumField label="Max failed attempts before flag" value={draft.maxFailedAttempts} step={1}
          onChange={(v) => setDraft({ ...draft, maxFailedAttempts: v })}
          hint={`${data.thresholds.bounds.risk.maxFailedAttempts.min}–${data.thresholds.bounds.risk.maxFailedAttempts.max}`} />
        <NumField label="Max identities per device (7 days)" value={draft.maxIdentitiesPerDevice} step={1}
          onChange={(v) => setDraft({ ...draft, maxIdentitiesPerDevice: v })}
          hint={`${data.thresholds.bounds.risk.maxIdentitiesPerDevice.min}–${data.thresholds.bounds.risk.maxIdentitiesPerDevice.max}`} />
        <NumField label="Max sessions per IP per hour" value={draft.maxSessionsPerIpPerHour} step={1}
          onChange={(v) => setDraft({ ...draft, maxSessionsPerIpPerHour: v })}
          hint={`${data.thresholds.bounds.risk.maxSessionsPerIpPerHour.min}–${data.thresholds.bounds.risk.maxSessionsPerIpPerHour.max}`} />
        <button onClick={saveThresholds}
          style={{ marginTop: 8, padding: "8px 16px", background: PRIMARY, color: "#fff", border: 0, borderRadius: 6, cursor: "pointer" }}>
          Save thresholds
        </button>
      </Card>

      <Card title="Data retention">
        <NumField label="Raw evidence retention (days)" step={1}
          value={retentionDraft?.rawEvidenceDays ?? null}
          onChange={(v) => setRetentionDraft({ ...retentionDraft, rawEvidenceDays: v })}
          hint={`${data.retention.bounds.rawEvidenceDays.min}–${data.retention.bounds.rawEvidenceDays.max}; effective ${data.retention.effective.rawEvidenceDays}`} />
        <NumField label="Failed-session evidence (days)" step={1}
          value={retentionDraft?.failedSessionDays ?? null}
          onChange={(v) => setRetentionDraft({ ...retentionDraft, failedSessionDays: v })}
          hint={`${data.retention.bounds.failedSessionDays.min}–${data.retention.bounds.failedSessionDays.max}; effective ${data.retention.effective.failedSessionDays}`} />
        <button onClick={saveRetention}
          style={{ marginTop: 8, padding: "8px 16px", background: PRIMARY, color: "#fff", border: 0, borderRadius: 6, cursor: "pointer" }}>
          Save retention
        </button>
      </Card>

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

// ─── Webhooks ─────────────────────────────────────────────────────────────────

function Webhooks({ canManage }) {
  const { data, error, reload } = useData("/v1/dashboard/webhook-deliveries");
  useEffect(() => {
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") reload();
    };
    const timer = window.setInterval(refreshWhenVisible, 5000);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [reload]);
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
