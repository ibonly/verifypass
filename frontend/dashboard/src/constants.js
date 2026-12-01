export const PRIMARY = "#6D28D9";
export const STATUS_COLORS = {
  approved: "#059669", rejected: "#DC2626", manual_review: "#D97706",
  submitted: "#2563EB", started: "#2563EB", created: "#6B7280",
  expired: "#9CA3AF", failed: "#DC2626", abandoned: "#9CA3AF",
  delivered: "#059669", pending: "#D97706", exhausted: "#DC2626",
  matched: "#059669", review: "#D97706", not_matched: "#DC2626", no_match: "#6B7280", no_face: "#6B7280", error: "#DC2626"
};

// Human-readable labels for decision reason codes.
export const REASON_LABELS = {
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
