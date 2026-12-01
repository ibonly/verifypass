"use strict";

// Server-side VerifyPass client: calls that need the SECRET key.
// Not required by index.js, so no browser bundle can contain it. Run it on
// your backend only; a secret key in a browser or mobile app is public.

const { VerifyPassApiError } = require("./client");
const { VerifyPassError } = require("./errors");

const MAX_CANDIDATES = 10;

function isUrl(value) {
  return typeof value === "string" && /^https:\/\//i.test(value);
}

/** One image of a request: exactly one of an https URL or base64 bytes. Returns the body field to send. */
function imageSource(fn, urlName, url, base64Name, base64) {
  if ((url === undefined) === (base64 === undefined)) throw new TypeError(`${fn}: send exactly one of ${urlName} or ${base64Name}`);
  if (url !== undefined) {
    if (!isUrl(url)) throw new TypeError(`${fn}: ${urlName} must be an https URL`);
    return { [urlName]: url };
  }
  if (base64 instanceof Uint8Array) base64 = Buffer.from(base64).toString("base64"); // Buffer included
  if (typeof base64 !== "string" || !base64) throw new TypeError(`${fn}: ${base64Name} must be a base64 string, Buffer or Uint8Array`);
  return { [base64Name]: base64 };
}

/**
 * @param {object} opts
 * @param {string} opts.secretKey vp_sec_... (server environment only)
 * @param {string} opts.baseUrl VerifyPass API origin, e.g. https://api.example.com
 * @param {Function} [opts.fetchImpl] defaults to global fetch (Node 18+)
 * @param {number} [opts.timeoutMs] per request; a batch can take 20 s on the server
 */
function createServerClient({ secretKey, baseUrl, fetchImpl, timeoutMs = 45000 } = {}) {
  if (typeof window !== "undefined" && typeof window.document !== "undefined") {
    throw new Error("createServerClient must not run in a browser: it needs your secret key");
  }
  if (typeof secretKey !== "string" || !/^vp_sec_[A-Za-z0-9_]+$/.test(secretKey.trim())) {
    throw new Error("createServerClient requires a secret key (vp_sec_...)");
  }
  let origin;
  try { origin = new URL(baseUrl); } catch (_) { throw new Error("createServerClient requires baseUrl (your VerifyPass API origin)"); }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
  if (origin.protocol !== "https:" && !(origin.protocol === "http:" && local)) {
    throw new Error("createServerClient baseUrl must be https"); // the secret key travels in a header
  }
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== "function") throw new Error("createServerClient needs fetch (Node 18+) or fetchImpl");
  const base = origin.origin + origin.pathname.replace(/\/+$/, "");
  const key = secretKey.trim();

  // No automatic retry: a compare that timed out may already have run and been metered.
  async function post(path, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await doFetch(base + path, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal
      });
    } catch (cause) {
      throw controller.signal.aborted
        ? new VerifyPassError("REQUEST_TIMEOUT", `VerifyPass did not answer within ${timeoutMs} ms`, { cause })
        : new VerifyPassError("NETWORK_ERROR", "Could not reach VerifyPass", { cause });
    } finally {
      clearTimeout(timer);
    }
    const json = await res.json().catch(() => null);
    if (!res.ok || !json || json.error) {
      const e = (json && json.error) || {};
      const err = new VerifyPassApiError(e.code || "INVALID_RESPONSE", e.message || `VerifyPass returned HTTP ${res.status}`, res.status);
      err.details = e.details || null;
      err.field = e.details?.field ?? null;            // which image broke the single-face rule
      err.faceCount = e.details?.faceCount ?? null;
      err.correlationId = e.correlationId ?? res.headers?.get?.("x-correlation-id") ?? null;
      const retryAfter = Number(res.headers?.get?.("retry-after"));
      err.retryAfterSeconds = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null; // set on 429
      throw err;
    }
    return json;
  }

  return {
    /**
     * 1:1 face comparison. Each image is an https URL or base64 (string, Buffer
     * or Uint8Array). The second image can also be sessionId: the stored selfie
     * of an approved session. Each image must hold exactly one face.
     * No liveness check runs: "matched" is a similarity verdict, not a verification.
     */
    compareFaces({ image1Url, image1Base64, image2Url, image2Base64, sessionId } = {}) {
      const one = imageSource("compareFaces", "image1Url", image1Url, "image1Base64", image1Base64);
      if ([image2Url, image2Base64, sessionId].filter(v => v !== undefined).length !== 1) {
        throw new TypeError("compareFaces: send exactly one of image2Url, image2Base64 or sessionId");
      }
      if (sessionId !== undefined && (typeof sessionId !== "string" || !sessionId)) throw new TypeError("compareFaces: sessionId must be a string");
      const two = sessionId === undefined ? imageSource("compareFaces", "image2Url", image2Url, "image2Base64", image2Base64) : { sessionId };
      return post("/v1/face-compare", { ...one, ...two });
    },

    /** One image (URL or base64) against up to 10 candidate URLs. A bad candidate fails alone (status "error"). */
    compareFacesBatch({ imageUrl, imageBase64, candidateUrls } = {}) {
      const probe = imageSource("compareFacesBatch", "imageUrl", imageUrl, "imageBase64", imageBase64);
      if (!Array.isArray(candidateUrls) || candidateUrls.length < 1 || candidateUrls.length > MAX_CANDIDATES || !candidateUrls.every(isUrl)) {
        throw new TypeError(`compareFacesBatch: candidateUrls must be 1 to ${MAX_CANDIDATES} https URLs`);
      }
      return post("/v1/face-compare/batch", { ...probe, candidateUrls });
    }
  };
}

module.exports = { createServerClient, MAX_CANDIDATES };
