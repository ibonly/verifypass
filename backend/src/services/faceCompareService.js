"use strict";

// Standalone face comparison: images come as https URLs or as base64 in the
// request body, similarity out. No liveness check runs and no image is stored.

const { AppError, resolveThresholds } = require("@verifypass/shared");
const crypto = require("crypto");
const { sanitizeImage, sniffImageType, decodeImage } = require("./uploadService");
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
    require("../lib/telemetry").error("face_compare.provider_error", err);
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

function requireUrl(value, field, base64Field) {
  if (typeof value !== "string" || !value) {
    throw new AppError("VALIDATION_ERROR", `${field} is required (https URL of a JPEG, PNG or WebP image)${base64Field ? `, or send ${base64Field}` : ""}`);
  }
  if (base64Field && /^data:/i.test(value)) throw new AppError("VALIDATION_ERROR", `${field}: a data URI is not a URL; send it as ${base64Field}`);
}

/**
 * One image of the request: a URL to fetch, or base64 bytes from the body. Exactly one of the two.
 * Base64 is decoded here, so bad input fails before anything is fetched.
 * @returns {{field: string, url?: string, raw?: Buffer}}
 */
function imageInput(body, urlField, base64Field) {
  const url = body[urlField], base64 = body[base64Field];
  if (url !== undefined && base64 !== undefined) throw new AppError("VALIDATION_ERROR", `send exactly one of ${urlField} or ${base64Field}`);
  if (base64 === undefined) {
    requireUrl(url, urlField, base64Field);
    return { field: urlField, url };
  }
  try {
    return { field: base64Field, raw: decodeImage(base64).buffer };
  } catch (err) {
    if (err instanceof AppError) throw new AppError(err.code, `${base64Field}: ${err.message.replace(/^imageBase64 /, "")}`);
    throw err;
  }
}

const loadInput = (input, fetchImage) => (input.raw ? input.raw : fetchImage(input.url, input.field));

/** Face count and best-face width. Throws when the provider cannot count faces: the single-face rule fails closed. */
async function inspect(provider, buffer) {
  return viaProvider(async () => {
    if (typeof provider.faceLandmarks === "function") {
      const lm = await provider.faceLandmarks(buffer);
      return lm ? { count: lm.faceCount, widthPx: lm.box ? Math.round(lm.box.x2 - lm.box.x1) : null, score: lm.box?.score ?? null } : { count: 0, widthPx: null };
    }
    const lv = typeof provider.checkLiveness === "function" ? await provider.checkLiveness(buffer) : null;
    if (!Number.isInteger(lv?.faceCount)) throw new Error("provider cannot count faces");
    return { count: lv.faceCount, widthPx: null };
  });
}

// The detector also fires on a sideways or upside-down face, only less surely.
// Measured 2026-11-30 on 3 photos x 3 turns: upright >= 0.9999, turned <= 0.993.
const UPRIGHT_SCORE = 0.999;

/**
 * Enforce exactly one face, upright. A photo with no face, or with a face the
 * detector is unsure of, is tried at 90/270/180° (sideways upload without an
 * EXIF tag). The turn is chosen from detector confidence alone, never from the
 * match score: turning toward a match made different people match.
 * @returns {{buffer: Buffer, face: {count, widthPx, rotated}}}
 */
async function singleFace(provider, buffer, field) {
  let face = await inspect(provider, buffer);
  let rotated = 0;
  const unsure = face.count === 0 || (face.score != null && face.score < UPRIGHT_SCORE);
  const sharp = unsure ? optionalSharp() : null;
  if (sharp) {
    const original = buffer, first = face;
    for (const angle of [90, 270, 180]) {
      const turned = await sharp(original).rotate(angle).jpeg({ quality: 92 }).toBuffer();
      const found = await inspect(provider, turned);
      if (found.count === 0) continue;
      // no score to rank by (other providers): the first turn that shows a face, and only for a faceless photo
      if (found.score == null) { if (first.count === 0) { buffer = turned; face = found; rotated = angle; } break; }
      const better = found.score > (rotated ? face.score : -1);
      if (better && (first.count === 0 || found.score >= UPRIGHT_SCORE)) { buffer = turned; face = found; rotated = angle; }
    }
  }
  if (face.count > 1) {
    throw new AppError("MULTIPLE_FACES_DETECTED", `${field}: ${face.count} faces detected; the image must contain exactly one face`, { field, faceCount: face.count });
  }
  const { score: _score, ...seen } = face; // detector confidence stays internal
  return { buffer, face: { ...seen, rotated } };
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

/**
 * 1:1 compare. Each image is a URL or base64; the reference can also be the stored selfie of an approved session.
 * @param {object} args {body: {image1Url | image1Base64, image2Url | image2Base64 | sessionId}, tenantSettings, scopedDb}
 */
async function compareImages({ body, tenantSettings, scopedDb, provider = defaultProvider(), fetchImage = defaultFetchImage, readEvidence = require("./evidenceStore").readEvidence }) {
  body = body || {};
  const { sessionId } = body;
  const one = imageInput(body, "image1Url", "image1Base64");
  if (["image2Url", "image2Base64", "sessionId"].filter(k => body[k] !== undefined).length !== 1) {
    throw new AppError("VALIDATION_ERROR", "send exactly one of image2Url, image2Base64 or sessionId");
  }
  const two = sessionId === undefined ? imageInput(body, "image2Url", "image2Base64") : null;

  // Fetch both before any inference, then run the model on one image at a time.
  const [raw1, raw2] = await Promise.all([loadInput(one, fetchImage), two ? loadInput(two, fetchImage) : null]);
  const a = await singleFace(provider, await normalize(raw1, one.field), one.field);
  const b = raw2
    ? await singleFace(provider, await normalize(raw2, two.field), two.field)
    : await loadSessionSelfie(scopedDb, sessionId, provider, readEvidence);

  const ctx = context(provider, tenantSettings);
  const similarity = await score(provider, a, b);
  return {
    ...verdict(similarity, [["IMAGE1", a.face], ["IMAGE2", b.face]], ctx.thresholds),
    reference: !two ? "session" : two.raw ? "base64" : "url",
    faces: { image1: a.face, image2: b.face },
    ...ctx
  };
}

/**
 * One probe (URL or base64) against up to 10 candidate URLs. A bad candidate fails alone; the batch still returns.
 * @param {object} args {body: {imageUrl | imageBase64, candidateUrls: string[]}, tenantSettings}
 */
async function compareBatch({ body, tenantSettings, provider = defaultProvider(), fetchImage = defaultFetchImage, now = Date.now, deadlineMs = BATCH_DEADLINE_MS }) {
  body = body || {};
  const { candidateUrls } = body;
  const probeInput = imageInput(body, "imageUrl", "imageBase64");
  if (!Array.isArray(candidateUrls) || candidateUrls.length < 1 || candidateUrls.length > MAX_CANDIDATES) {
    throw new AppError("VALIDATION_ERROR", `candidateUrls must be an array of 1 to ${MAX_CANDIDATES} image URLs`);
  }
  candidateUrls.forEach((url, i) => requireUrl(url, `candidateUrls[${i}]`));

  const startedAt = now();
  // Downloads run together; inference runs one image at a time to bound memory.
  const [probeRaw, ...fetched] = await Promise.all([
    loadInput(probeInput, fetchImage),
    ...candidateUrls.map((url, i) => fetchImage(url, `candidateUrls[${i}]`).catch(err => err))
  ]);
  const probe = await singleFace(provider, await normalize(probeRaw, probeInput.field), probeInput.field);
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

/** A base64 image is never stored: the audit row keeps its size and hash only. */
function fingerprint(value) {
  if (typeof value !== "string") return undefined;
  const raw = Buffer.from(value.replace(/^data:image\/[a-z+]+;base64,/, ""), "base64");
  return { source: "base64", bytes: raw.length, sha256: crypto.createHash("sha256").update(raw).digest("hex") };
}

/** Audit entry for one request image, whichever way it was sent. */
function sent(body, urlField, base64Field, face, suffix = "") {
  const print = fingerprint(body[base64Field]);
  return print ? image(base64Field + suffix, null, face, print) : image(urlField + suffix, body[urlField], face);
}

/** The request as sent. Caller input: only known string fields, length-capped; base64 becomes a fingerprint. */
function storedRequest(body, batch) {
  const b = body || {};
  return batch
    ? { imageUrl: str(b.imageUrl), imageBase64: fingerprint(b.imageBase64), candidateUrls: Array.isArray(b.candidateUrls) ? b.candidateUrls.slice(0, MAX_CANDIDATES).map(u => str(u) ?? null) : undefined }
    : { image1Url: str(b.image1Url), image1Base64: fingerprint(b.image1Base64), image2Url: str(b.image2Url), image2Base64: fingerprint(b.image2Base64), sessionId: str(b.sessionId)?.slice(0, 64) };
}

/** False when the call sent base64: those bytes were not kept, so it cannot be run again. */
const replayable = (request) => !!request && !Object.values(request).some(v => v && v.source === "base64");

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
      sent(body, "image1Url", "image1Base64", result.faces.image1),
      session ? image("session selfie", null, result.faces.image2) : sent(body, "image2Url", "image2Base64", result.faces.image2)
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
      sent(body, "imageUrl", "imageBase64", result.probe, " (probe)"),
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

module.exports = { pairMetadata, batchMetadata, failureMetadata, replayable, compareImages, compareBatch, MAX_CANDIDATES };
