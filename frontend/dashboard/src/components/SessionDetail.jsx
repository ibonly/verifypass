import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { STATUS_COLORS } from "../constants";
import { useData } from "../hooks/useData";
import { StatusPill, Spinner, ReasonCodes } from "./ui";
import EvidenceGallery from "./EvidenceGallery";
import ChallengeDetail from "./ChallengeDetail";

// Module scope: a component declared inside another is a new type on every render, so React remounts it each time.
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

function SessionDetail({ sessionId, onClose }) {
  const [resultId, setResultId] = useState("");
  const history = useData(`/v1/dashboard/sessions/${sessionId}/results`);
  return <SessionDetailContent key={`${sessionId}:${resultId}`} sessionId={sessionId} onClose={onClose}
    resultId={resultId} onSelectResult={setResultId} history={history} />;
}

function SessionDetailContent({ sessionId, onClose, resultId, onSelectResult, history }) {
  const query = resultId ? `?resultId=${encodeURIComponent(resultId)}` : "";
  const { data, error } = useData(`/v1/dashboard/sessions/${sessionId}${query}`);
  const attempts = useData(`/v1/dashboard/sessions/${sessionId}/attempts`);
  const panelRef = useRef(null);

  // Close on outside click
  const titleId = useId();

  // Close on outside click or Escape
  useEffect(() => {
    function onMouseDown(e) {
      if (panelRef.current && !panelRef.current.contains(e.target)) onClose();
    }
    function onKeyDown(e) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  // Portal: the panel is a child of <body>, so no ancestor's overflow or stacking context can clip it.
  return createPortal(
    <>
      {/* Overlay backdrop */}
      <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.3)", zIndex: 100 }} />

      {/* Slide-in panel */}
      <div ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={titleId} style={{
        position: "fixed", top: 0, right: 0, bottom: 0, width: 440, maxWidth: "100vw", boxSizing: "border-box",
        background: "#fff", boxShadow: "-4px 0 24px rgba(0,0,0,0.15)",
        zIndex: 101, overflowY: "auto", padding: 24
      }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
          <h3 id={titleId} style={{ margin: 0, fontSize: 16 }}>Session Detail</h3>
          <button type="button" aria-label="Close" onClick={onClose} style={{ background: "none", border: 0, cursor: "pointer", fontSize: 20, color: "#6B7280", lineHeight: 1 }}>✕</button>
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
                    {a.events.map((e) => (
                      <div key={e.id} style={{ fontSize: 12, color: "#6B7280" }}>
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
    </>,
    document.body
  );
}

export default SessionDetail;
