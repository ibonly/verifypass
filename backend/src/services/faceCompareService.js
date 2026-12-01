"use strict";

// Standalone face comparison from image URLs: similarity out.
// No liveness check runs and no image is stored.

const { AppError, resolveThresholds } = require("@verifypass/shared");
const { sanitizeImage, sniffImageType } = require("./uploadService");
const { fetchImage: defaultFetchImage } = require("../lib/fetchImage");

// The ONNX provider refuses images above 16MP (decompression-bomb guard) while
// sanitizeImage admits up to 24MP, so anything in between is shrunk to fit.
const MAX_PIXELS = 16_000_000;
// Below this face width the embedding is computed from an upscaled crop and
// genuine pairs start scoring low (measured on one pair: 56px → 0.66, 37px → 0.39, 29px → 0.28).
const MIN_FACE_PX = 48;
const MAX_CANDIDATES = 10;
// Under the API Lambda's 30s timeout, with room to respond.
const BATCH_DEADLINE_MS = 20_000;

let cached = null;
// Lazy so onnxruntime and the models load on the first compare, not at API startup.
function defaultProvider() {
  if (!cached) {
    const config = require("../worker/config");
    cached = config.provider === "faceplugin"
      ? require("../worker/providers/faceplugin").createFacepluginProvider(config.faceplugin)
      : require("../worker/providers/onnx").createOnnxProvider({ modelsDir: config.onnx.modelsDir, matchThreshold: config.onnx.matchThreshold });
  }
  return cached;
}

function optionalSharp() {
  try { return require("sharp"); } catch (_) { return null; } // dev without sharp: same fallback as sanitizeImage
}

/** Any failure inside the provider (model missing, container down, timeout) is a 503, not a 500. */
async function viaProvider(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AppError) throw err;
    console.error("FACE_PROVIDER_ERROR", { err: err.stack });
    throw new AppError("PROVIDER_UNAVAILABLE");
  }
}

async function fitPixelLimit(buffer) {
  const sharp = optionalSharp();
  if (!sharp) return buffer;
  const { width, height } = await sharp(buffer).metadata();
  if (!width || !height || width * height <= MAX_PIXELS) return buffer;
  const scale = Math.sqrt(MAX_PIXELS / (width * height));
  return sharp(buffer, { limitInputPixels: 24_000_000 })
    .resize(Math.floor(width * scale), Math.floor(height * scale), { fit: "inside" })
    .jpeg({ quality: 90 })
    .toBuffer();
}

/** Same sanitize as session uploads: the EXIF rotate matters for phone photos. */
async function normalize(raw, field) {
  if (!sniffImageType(raw)) throw new AppError("VALIDATION_ERROR", `${field}: unsupported image format (jpeg/png/webp only)`);
  try {
    return await fitPixelLimit((await sanitizeImage(raw)).buffer);
  } catch (err) {
    if (err instanceof AppError) throw new AppError(err.code, `${field}: ${err.message}`);
    throw err;
  }
}

function requireUrl(value, field) {
  if (typeof value !== "string" || !value) throw new AppError("VALIDATION_ERROR", `${field} is required (https URL of a JPEG, PNG or WebP image)`);
}

/** Face count and best-face width. Throws when the provider cannot count faces: the single-face rule fails closed. */
async function inspect(provider, buffer) {
  return viaProvider(async () => {
    if (typeof provider.faceLandmarks === "function") {
      const lm = await provider.faceLandmarks(buffer);
      return lm ? { count: lm.faceCount, widthPx: lm.box ? Math.round(lm.box.x2 - lm.box.x1) : null } : { count: 0, widthPx: null };
    }
    const lv = typeof provider.checkLiveness === "function" ? await provider.checkLiveness(buffer) : null;
    if (!Number.isInteger(lv?.faceCount)) throw new Error("provider cannot count faces");
    return { count: lv.faceCount, widthPx: null };
  });
}

/**
 * Enforce exactly one face. A photo with no face is retried at 90/180/270°
 * (sideways upload without an EXIF tag) before it is reported as faceless.
 * @returns {{buffer: Buffer, face: {count, widthPx, rotated}}}
 */
async function singleFace(provider, buffer, field) {
  const original = buffer;
  let face = await inspect(provider, buffer);
  let rotated = 0;
  const sharp = face.count === 0 ? optionalSharp() : null;
  if (sharp) {
    for (const angle of [90, 270, 180]) {
      const turned = await sharp(buffer).rotate(angle).jpeg({ quality: 92 }).toBuffer();
      const found = await inspect(provider, turned);
      if (found.count > 0) { buffer = turned; face = found; rotated = angle; break; }
    }
  }
  if (face.count > 1) {
    throw new AppError("MULTIPLE_FACES_DETECTED", `${field}: ${face.count} faces detected; the image must contain exactly one face`, { field, faceCount: face.count });
  }
  // `original` is kept so the non-match retry can try the other turns from the same starting point.
  return { buffer, original, face: { ...face, rotated } };
}

/** The stored selfie of an APPROVED session of this tenant (re-authentication reference). */
async function loadSessionSelfie(scopedDb, sessionId, provider, readEvidence) {
  if (typeof sessionId !== "string") throw new AppError("VALIDATION_ERROR", "sessionId must be a string");
  const session = await scopedDb.sessions.findByUid(sessionId); // tenant-scoped: another tenant's session is a 404
  if (!session) throw new AppError("SESSION_NOT_FOUND");
  // Only an approved session is a trustworthy reference; a rejected spoof must never become one.
  if (session.status !== "approved") throw new AppError("VALIDATION_ERROR", "sessionId: only an approved session can be used as a reference");
  const selfie = (await scopedDb.evidence.listForSession(session.id))
    .filter(f => f.fileType === "selfie" && (!session.attemptId || f.attemptId === session.attemptId))
    .sort((x, y) => new Date(y.createdAt) - new Date(x.createdAt))[0];
  if (!selfie) throw new AppError("NOT_FOUND", "sessionId: this session has no stored selfie (never captured, or removed by retention)");
  let raw;
  try { raw = await readEvidence(selfie.storagePath); }
  catch (err) {
    // Logged because a wrong evidence key looks the same to the caller as a deleted file.
    console.error("FACE_COMPARE_SELFIE_READ_FAILED", { sessionId, err: err.message });
    throw new AppError("NOT_FOUND", "sessionId: the stored selfie is no longer available");
  }
  return singleFace(provider, await fitPixelLimit(raw), "sessionId");
}

function verdict(score, faces, { reject, pass }) {
  const scored = Number.isFinite(score);
  const warnings = [];
  for (const [name, face] of faces) {
    if (face.count === 0) warnings.push(`NO_FACE_${name}`);
    if (face.rotated) warnings.push(`ROTATED_${name}`);
    if (face.widthPx !== null && face.widthPx < MIN_FACE_PX) warnings.push(`SMALL_FACE_${name}`);
  }
  // A low score from a too-small face is unreliable: review, not reject
  // (the decision engine treats unreliable signals the same way).
  const unreliable = warnings.some(w => w.startsWith("SMALL_FACE_"));
  return {
    // A missing face is not a mismatch: no score means no verdict.
    status: !scored ? "no_face" : score < pass && unreliable ? "review" : score < reject ? "not_matched" : score < pass ? "review" : "matched",
    score: scored ? score : null,
    warnings
  };
}

const TURNS = [90, 270, 180];

/** `img` at another angle, or null unless it then shows exactly one face. Cached on the image. */
/**
 * Similarity of two prepared images, or null when a face is missing.
 * A non-match is final. It was once retried with the images turned, but a turned
 * face yields a meaningless embedding, and two such embeddings can score above
 * "pass": different people came back "matched". Never retry toward a match.
 */
async function score(provider, a, b) {
  if (a.face.count === 0 || b.face.count === 0) return null;
  return (await viaProvider(() => provider.compareFaces(a.buffer, b.buffer))).score;
}

function context(provider, tenantSettings) {
  // Tenant thresholds on the provider's own score scale, same bands as session face match.
  const { reject, pass } = resolveThresholds(tenantSettings || {}, provider.name).faceMatch;
  // Scores from different model versions are not comparable.
  return { thresholds: { reject, pass }, provider: provider.name, modelVersion: process.env.PROVIDER_MODEL_VERSION || null };
}

function rejectBase64(body) {
  if (body.image1 !== undefined || body.image2 !== undefined || body.image !== undefined) {
    throw new AppError("VALIDATION_ERROR", "base64 images are not accepted; send image URLs (image1Url, image2Url)");
  }
}

/**
 * 1:1 compare. The reference is a second URL or the stored selfie of an approved session.
 * @param {object} args {body: {image1Url, image2Url | sessionId}, tenantSettings, scopedDb}
 */
async function compareImages({ body, tenantSettings, scopedDb, provider = defaultProvider(), fetchImage = defaultFetchImage, readEvidence = require("./evidenceStore").readEvidence }) {
  const { image1Url, image2Url, sessionId } = body || {};
  rejectBase64(body || {});
  requireUrl(image1Url, "image1Url");
  if ((image2Url === undefined) === (sessionId === undefined)) {
    throw new AppError("VALIDATION_ERROR", "send exactly one of image2Url or sessionId");
  }
  if (sessionId === undefined) requireUrl(image2Url, "image2Url");

  // Fetch both before any inference, then run the model on one image at a time.
  const [raw1, raw2] = await Promise.all([fetchImage(image1Url, "image1Url"), sessionId === undefined ? fetchImage(image2Url, "image2Url") : null]);
  const a = await singleFace(provider, await normalize(raw1, "image1Url"), "image1Url");
  const b = raw2
    ? await singleFace(provider, await normalize(raw2, "image2Url"), "image2Url")
    : await loadSessionSelfie(scopedDb, sessionId, provider, readEvidence);

  const ctx = context(provider, tenantSettings);
  const similarity = await score(provider, a, b);
  return {
    ...verdict(similarity, [["IMAGE1", a.face], ["IMAGE2", b.face]], ctx.thresholds),
    reference: raw2 ? "url" : "session",
    faces: { image1: a.face, image2: b.face },
    ...ctx
  };
}

/**
 * One probe against up to 10 candidate URLs. A bad candidate fails alone; the batch still returns.
 * @param {object} args {body: {imageUrl, candidateUrls: string[]}, tenantSettings}
 */
async function compareBatch({ body, tenantSettings, provider = defaultProvider(), fetchImage = defaultFetchImage, now = Date.now, deadlineMs = BATCH_DEADLINE_MS }) {
  const { imageUrl, candidateUrls } = body || {};
  rejectBase64(body || {});
  requireUrl(imageUrl, "imageUrl");
  if (!Array.isArray(candidateUrls) || candidateUrls.length < 1 || candidateUrls.length > MAX_CANDIDATES) {
    throw new AppError("VALIDATION_ERROR", `candidateUrls must be an array of 1 to ${MAX_CANDIDATES} image URLs`);
  }
  candidateUrls.forEach((url, i) => requireUrl(url, `candidateUrls[${i}]`));

  const startedAt = now();
  // Downloads run together; inference runs one image at a time to bound memory.
  const [probeRaw, ...fetched] = await Promise.all([
    fetchImage(imageUrl, "imageUrl"),
    ...candidateUrls.map((url, i) => fetchImage(url, `candidateUrls[${i}]`).catch(err => err))
  ]);
  const probe = await singleFace(provider, await normalize(probeRaw, "imageUrl"), "imageUrl");
  const ctx = context(provider, tenantSettings);

  const results = [];
  for (let index = 0; index < fetched.length; index++) {
    try {
      if (fetched[index] instanceof Error) throw fetched[index];
      if (now() - startedAt > deadlineMs) throw new AppError("VALIDATION_ERROR", `candidateUrls[${index}]: not compared, the batch time limit was reached`);
      const field = `candidateUrls[${index}]`;
      const candidate = await singleFace(provider, await normalize(fetched[index], field), field);
      fetched[index] = null; // release the download
      const similarity = await score(provider, probe, candidate);
      results.push({ index, ...verdict(similarity, [["PROBE", probe.face], ["CANDIDATE", candidate.face]], ctx.thresholds), face: candidate.face });
    } catch (err) {
      // A provider outage fails the whole batch; a bad candidate fails alone.
      if (!(err instanceof AppError) || err.code === "PROVIDER_UNAVAILABLE") throw err;
      results.push({ index, status: "error", score: null, error: { code: err.code, message: err.message } });
    }
  }
  const best = results.filter(r => r.score !== null).sort((x, y) => y.score - x.score)[0];
  return {
    // Highest score, reported only when it is an outright match.
    bestMatch: best && best.status === "matched" ? best.index : null,
    probe: probe.face,
    results,
    ...ctx
  };
}

// ---- audit metadata (shared by the API routes and dashboard revalidation) ----

const MAX_URL = 2048;
const str = (v) => (typeof v === "string" && v.length <= MAX_URL ? v : undefined);
const host = (url) => { try { return new URL(url).host.slice(0, 253); } catch (_) { return null; } };
const hosts = (urls) => [...new Set(urls.map(host).filter(Boolean))];
// What the detector saw, plus the URL so a reviewer can look at the image. No pixels are stored.
const image = (label, url, face, extra) => ({ label, host: url ? host(url) : null, url: str(url) ?? null, ...(face || {}), ...extra });

/** The request as it can be replayed. Caller input: only known string fields, length-capped. */
function storedRequest(body, batch) {
  const b = body || {};
  return batch
    ? { imageUrl: str(b.imageUrl), candidateUrls: Array.isArray(b.candidateUrls) ? b.candidateUrls.slice(0, MAX_CANDIDATES).map(u => str(u) ?? null) : undefined }
    : { image1Url: str(b.image1Url), image2Url: str(b.image2Url), sessionId: str(b.sessionId)?.slice(0, 64) };
}

function pairMetadata(body, result) {
  const session = result.reference === "session";
  return {
    mode: session ? "session" : "pair",
    comparisons: result.score === null ? 0 : 1,
    status: result.status, score: result.score, warnings: result.warnings,
    hosts: hosts([body.image1Url, session ? null : body.image2Url]),
    referenceSessionId: session ? body.sessionId : null,
    thresholds: result.thresholds,
    images: [
      image("image1Url", body.image1Url, result.faces.image1),
      image(session ? "session selfie" : "image2Url", session ? null : body.image2Url, result.faces.image2)
    ],
    request: storedRequest(body, false),
    provider: result.provider, modelVersion: result.modelVersion
  };
}

function batchMetadata(body, result) {
  return {
    mode: "batch",
    comparisons: result.results.filter(r => r.score !== null).length,
    candidates: result.results.length,
    statuses: result.results.map(r => r.status),
    bestMatch: result.bestMatch,
    thresholds: result.thresholds,
    images: [
      image("imageUrl (probe)", body.imageUrl, result.probe),
      ...result.results.map(r => image(`candidateUrls[${r.index}]`, body.candidateUrls[r.index], r.face, {
        status: r.status, score: r.score, warnings: r.warnings, error: r.error ? `${r.error.code}: ${r.error.message}` : undefined
      }))
    ],
    hosts: hosts([body.imageUrl, ...body.candidateUrls]),
    request: storedRequest(body, true),
    provider: result.provider, modelVersion: result.modelVersion
  };
}

function failureMetadata(body, err, mode) {
  const known = err instanceof AppError;
  const request = storedRequest(body, mode === "batch");
  return {
    mode, code: known ? err.code : "INTERNAL_ERROR", message: known ? err.message : null,
    field: err.details?.field || null,
    hosts: hosts([request.image1Url, request.image2Url, request.imageUrl, ...(request.candidateUrls || [])]),
    referenceSessionId: request.sessionId || null,
    request
  };
}

module.exports = { pairMetadata, batchMetadata, failureMetadata, compareImages, compareBatch, MAX_CANDIDATES };
