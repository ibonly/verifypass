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
     * 1:1 face comparison. Send image2Url, or sessionId to compare against the
     * stored selfie of an approved session. Each image must hold exactly one face.
     * No liveness check runs: "matched" is a similarity verdict, not a verification.
     */
    compareFaces({ image1Url, image2Url, sessionId } = {}) {
      if (!isUrl(image1Url)) throw new TypeError("compareFaces: image1Url must be an https URL");
      if ((image2Url === undefined) === (sessionId === undefined)) throw new TypeError("compareFaces: send exactly one of image2Url or sessionId");
      if (sessionId === undefined && !isUrl(image2Url)) throw new TypeError("compareFaces: image2Url must be an https URL");
      if (sessionId !== undefined && (typeof sessionId !== "string" || !sessionId)) throw new TypeError("compareFaces: sessionId must be a string");
      return post("/v1/face-compare", sessionId === undefined ? { image1Url, image2Url } : { image1Url, sessionId });
    },

    /** One image against up to 10 candidates. A bad candidate fails alone (status "error"). */
    compareFacesBatch({ imageUrl, candidateUrls } = {}) {
      if (!isUrl(imageUrl)) throw new TypeError("compareFacesBatch: imageUrl must be an https URL");
      if (!Array.isArray(candidateUrls) || candidateUrls.length < 1 || candidateUrls.length > MAX_CANDIDATES || !candidateUrls.every(isUrl)) {
        throw new TypeError(`compareFacesBatch: candidateUrls must be 1 to ${MAX_CANDIDATES} https URLs`);
      }
      return post("/v1/face-compare/batch", { imageUrl, candidateUrls });
    }
  };
}

module.exports = { createServerClient, MAX_CANDIDATES };
