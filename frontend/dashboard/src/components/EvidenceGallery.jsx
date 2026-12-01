import { useEffect, useState } from "react";
import { useData } from "../hooks/useData";
import { Spinner } from "./ui";

const FILE_TYPE_LABELS = {
  id_front: "ID Front",
  id_back: "ID Back",
  selfie: "Selfie",
  liveness_frame: "Liveness Frame"
};

/* __VP_API_BASE__ is injected by Vite at build time (same as in api.js) */
function EvidenceGallery({ sessionId, resultId = "" }) {
  const query = resultId ? `?resultId=${encodeURIComponent(resultId)}` : "";
  const { data, error } = useData(`/v1/dashboard/sessions/${sessionId}/evidence${query}`);
  const [lightbox, setLightbox] = useState(null); // full-size image URL

  // Escape closes the enlarged image only. Capture phase + stopPropagation: the session panel's own Escape listener must not also fire.
  useEffect(() => {
    if (!lightbox) return;
    const onKeyDown = (e) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setLightbox(null);
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [lightbox]);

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

export default EvidenceGallery;
