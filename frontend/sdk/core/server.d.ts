// Server-side VerifyPass client (secret key). Never import this in browser code.

export type FaceCompareStatus = "matched" | "review" | "not_matched" | "no_face";

export interface FaceInfo {
  /** Faces found in the image (0 when status is "no_face"). */
  count: number;
  /** Width of the face in pixels; small faces give less reliable scores. */
  widthPx: number | null;
  /** Degrees the image was turned to find a face (0, 90, 180 or 270). */
  rotated: number;
}

export interface FaceCompareResult {
  status: FaceCompareStatus;
  /** Similarity on the engine's own scale; null when a face is missing. Compare against `thresholds`, not a fixed number. */
  score: number | null;
  /** NO_FACE_*, ROTATED_*, SMALL_FACE_* */
  warnings: string[];
  reference: "url" | "session";
  faces: { image1: FaceInfo; image2: FaceInfo };
  thresholds: { reject: number; pass: number };
  provider: string;
  modelVersion: string | null;
}

export type FaceCompareBatchItem =
  | { index: number; status: FaceCompareStatus; score: number | null; warnings: string[]; face: FaceInfo }
  | { index: number; status: "error"; score: null; error: { code: string; message: string } };

export interface FaceCompareBatchResult {
  /** Index into candidateUrls of the best outright match, or null when none matched. */
  bestMatch: number | null;
  probe: FaceInfo;
  results: FaceCompareBatchItem[];
  thresholds: { reject: number; pass: number };
  provider: string;
  modelVersion: string | null;
}

/** Thrown for every non-2xx answer. `code` is the server code, e.g. MULTIPLE_FACES_DETECTED, VALIDATION_ERROR, RATE_LIMITED, PROVIDER_UNAVAILABLE. */
export interface FaceCompareApiError extends Error {
  code: string;
  http: number;
  details: Record<string, unknown> | null;
  /** MULTIPLE_FACES_DETECTED: the request field of the offending image. */
  field: string | null;
  faceCount: number | null;
  /** RATE_LIMITED: seconds to wait. */
  retryAfterSeconds: number | null;
  correlationId: string | null;
}

export interface ServerClientOptions {
  /** vp_sec_... Keep it in your server environment. */
  secretKey: string;
  /** VerifyPass API origin. https required (http allowed for localhost). */
  baseUrl: string;
  fetchImpl?: typeof fetch;
  /** Default 45000. */
  timeoutMs?: number;
}

export interface ServerClient {
  compareFaces(input: { image1Url: string; image2Url: string } | { image1Url: string; sessionId: string }): Promise<FaceCompareResult>;
  compareFacesBatch(input: { imageUrl: string; candidateUrls: string[] }): Promise<FaceCompareBatchResult>;
}

export function createServerClient(options: ServerClientOptions): ServerClient;
export const MAX_CANDIDATES: 10;
