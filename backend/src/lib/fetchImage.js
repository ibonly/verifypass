"use strict";

// Fetch a caller-supplied image URL without becoming an SSRF proxy.
// The address is checked at CONNECT time (lookup hook), so a hostname cannot
// pass validation and then re-resolve to an internal address.

const dns = require("dns");
const https = require("https");
const net = require("net");
const { AppError } = require("@verifypass/shared");
const { isPrivateIp } = require("./webhookTarget");

const MAX_BYTES = 8 * 1024 * 1024; // same cap as session uploads
const TIMEOUT_MS = 8000;

const bad = (field, why) => new AppError("VALIDATION_ERROR", `${field}: ${why}`);

function parseImageUrl(urlStr, field) {
  let u;
  try { u = new URL(urlStr); } catch (_) { throw bad(field, "not a valid URL"); }
  if (u.protocol !== "https:") throw bad(field, "must be an https URL");
  if (u.username || u.password) throw bad(field, "must not contain credentials");
  if (u.port && u.port !== "443") throw bad(field, "must use port 443");
  // Literal hosts never reach the lookup hook, so they are checked here. IPv6 literals are refused outright.
  if (u.hostname === "localhost" || u.hostname.startsWith("[") || (net.isIP(u.hostname) && isPrivateIp(u.hostname))) {
    throw bad(field, "must be a public host");
  }
  return u;
}

function guardedLookup(lookup) {
  return (hostname, options, cb) => {
    if (typeof options === "function") { cb = options; options = {}; }
    lookup(hostname, { ...options, family: 4 }, (err, address, family) => {
      if (err) return cb(err);
      const all = Array.isArray(address) ? address.map(a => a.address) : [address];
      if (!all.length || all.some(isPrivateIp)) return cb(Object.assign(new Error("address not allowed"), { code: "IMAGE_URL_BLOCKED" }));
      cb(null, address, family);
    });
  };
}

/**
 * @param {string} urlStr https image URL
 * @param {string} field request field name, used in error messages
 * @param {object} [deps] {lookup, request} injectable for tests
 * @returns {Promise<Buffer>} raw response bytes (unvalidated: the caller sniffs and sanitizes)
 */
// async: a rejected URL must surface as a rejection, never a synchronous throw, so callers can start several fetches safely
async function fetchImage(urlStr, field, { lookup = dns.lookup, request = https.request, timeoutMs = TIMEOUT_MS, maxBytes = MAX_BYTES } = {}) {
  const u = parseImageUrl(urlStr, field);
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      req.destroy();
      err ? reject(err) : resolve(value);
    };
    const req = request(u, {
      method: "GET",
      agent: false,
      lookup: guardedLookup(lookup),
      // identity: the byte cap must apply to what is actually stored, not to a compressed stream
      headers: { accept: "image/jpeg,image/png,image/webp", "accept-encoding": "identity", "user-agent": "image-fetch/1.0" }
    }, (res) => {
      // Redirects are not followed: each hop would need the same checks.
      if (res.statusCode >= 300 && res.statusCode < 400) return finish(bad(field, "redirects are not followed; send the final URL"));
      if (res.statusCode !== 200) return finish(bad(field, `image host returned HTTP ${res.statusCode}`));
      if (Number(res.headers["content-length"]) > maxBytes) return finish(bad(field, `image exceeds ${maxBytes / 1024 / 1024}MB limit`));
      const chunks = [];
      let size = 0;
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > maxBytes) return finish(bad(field, `image exceeds ${maxBytes / 1024 / 1024}MB limit`));
        chunks.push(chunk);
      });
      res.on("end", () => finish(null, Buffer.concat(chunks)));
      res.on("error", () => finish(bad(field, "image could not be fetched")));
    });
    // One deadline for the whole fetch: DNS, connect, TLS and a slow-dripped body.
    const timer = setTimeout(() => finish(bad(field, "image fetch timed out")), timeoutMs);
    req.on("error", (err) => finish(bad(field, err.code === "IMAGE_URL_BLOCKED" ? "must be a public host" : "image could not be fetched")));
    req.end();
  });
}

module.exports = { fetchImage, parseImageUrl, guardedLookup, MAX_BYTES };
