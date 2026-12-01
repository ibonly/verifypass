"use strict";

// Ships structured log events to the New Relic Log API (https://docs.newrelic.com/docs/logs/log-api/introduction-log-api/).
// Off unless NEW_RELIC_LICENSE_KEY is set: no buffer, no timer, no network call.
//
// Metrics are queries over these events, not counters kept here. For example:
//   SELECT uniqueCount(actorId) FROM Log WHERE event = 'user.logged_in' FACET dateOf(timestamp)
//
// Privacy: only the attributes listed in FIELDS leave the process. Never add emails, IP addresses,
// request URLs (they carry session ids and tokens), image URLs or free-form audit metadata.

const ENDPOINTS = {
  us: "https://log-api.newrelic.com/log/v1",
  eu: "https://log-api.eu.newrelic.com/log/v1"
};
const MAX_BUFFER = 500;       // oldest entries are dropped past this, so a New Relic outage cannot grow memory
const MAX_VALUE_LENGTH = 1000;
const FLUSH_EVERY_MS = 5000;
const PAUSE_AFTER_FAILURE_MS = 30000; // while New Relic is failing, events are dropped instead of slowing every response

const FIELDS = new Set([
  // request
  "method", "route", "status", "durationMs", "correlationId", "errorCode",
  // who and what
  "tenantId", "sessionId", "actorType", "actorId", "action", "riskEvent", "reason",
  // errors: class name and code location only, never the message (it can quote user data)
  "errorName", "errorFrames",
  // verification
  "decision", "riskLevel", "reasonCodes", "attemptId",
  // jobs
  "jobType", "jobId", "attempts", "exhausted", "processed", "failed", "limiter",
  // webhook deliveries; the receiver's address is a customer hostname and is not sent
  "eventUid", "deliveryId", "webhookEvent", "attempt", "httpStatus", "payloadFields", "bodyBytes", "bodySha256",
  "userSessionIdPresent", "selfieUrlPresent", "nextAttemptAt", "trigger", "stage", "deliveryStatus"
]);

let buffer = [];
let dropped = 0;
let timer = null;
let fetchImpl = null;
let pausedUntil = 0;

function licenseKey() { return process.env.NEW_RELIC_LICENSE_KEY || ""; }
function enabled() { return Boolean(licenseKey()); }

function clean(value) {
  if (Array.isArray(value)) value = value.join(",");
  else if (value && typeof value === "object") value = String(value); // ObjectId, Date
  if (typeof value === "string") return value.slice(0, MAX_VALUE_LENGTH);
  return typeof value === "number" || typeof value === "boolean" ? value : undefined;
}

/** Queue one event. Synchronous and never throws, so it is safe on any request path. */
function log(level, event, attrs = {}) {
  if (!enabled()) return;
  const attributes = {};
  for (const [key, raw] of Object.entries(attrs || {})) {
    if (!FIELDS.has(key)) continue;
    const value = clean(raw);
    if (value !== undefined) attributes[key] = value;
  }
  attributes.level = level;
  attributes.event = event;
  if (buffer.length >= MAX_BUFFER) { buffer.shift(); dropped++; }
  buffer.push({ timestamp: Date.now(), message: event, attributes });
  // Lambda freezes the process after each invocation, so its handlers flush before returning instead.
  if (!timer && !process.env.AWS_LAMBDA_FUNCTION_NAME) {
    timer = setInterval(() => { flush(); }, FLUSH_EVERY_MS);
    timer.unref();
    process.once("beforeExit", () => flush());
  }
}

const info = (event, attrs) => log("info", event, attrs);
const warn = (event, attrs) => log("warn", event, attrs);

function frames(err) {
  return String(err?.stack || "").split("\n").filter(line => /^\s+at /.test(line)).slice(0, 8).map(line => line.trim()).join(" | ");
}

/** Queue an error event: class, code and stack frames. The full message stays in the local log. */
function error(event, err, attrs = {}) {
  log("error", event, {
    ...attrs,
    errorName: err?.name || "Error",
    errorCode: attrs.errorCode || (typeof err?.code === "string" ? err.code : undefined),
    errorFrames: frames(err)
  });
}

/** Send what is queued. Never throws and never waits longer than timeoutMs. */
async function flush({ timeoutMs = 800 } = {}) {
  if (!buffer.length) return;
  const logs = buffer;
  buffer = [];
  if (Date.now() < pausedUntil) { dropped += logs.length; return; }
  const common = {
    attributes: {
      logtype: "verix",
      service: process.env.NEW_RELIC_APP_NAME || "verix-backend",
      env: process.env.NODE_ENV || "development",
      commit: process.env.BUILD_COMMIT || undefined,
      runtime: process.env.AWS_LAMBDA_FUNCTION_NAME || "node",
      ...(dropped ? { droppedEvents: dropped } : {})
    }
  };
  dropped = 0;
  try {
    const res = await (fetchImpl || fetch)(ENDPOINTS[(process.env.NEW_RELIC_REGION || "us").toLowerCase()] || ENDPOINTS.us, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Api-Key": licenseKey() },
      body: JSON.stringify([{ common, logs }]),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (err) {
    // shortcut: a failed batch is dropped, not retried; add a retry queue if gaps in New Relic matter
    pausedUntil = Date.now() + PAUSE_AFTER_FAILURE_MS;
    console.warn("NEW_RELIC_LOG_FAILED", { events: logs.length, err: err.message });
  }
}

// The mount path plus the route pattern, e.g. /v1/verification-sessions/:id/result.
// req.baseUrl is already reset when an error response finishes, so the mount path is recovered by
// replacing as many trailing URL segments as the pattern has.
function routePattern(req) {
  const pattern = req.route?.path;
  if (typeof pattern !== "string") {
    // Rejected before a route matched (auth, rate limit, 404): keep only the resource name, which holds no id.
    const resource = /^\/v1\/[a-z-]+(?=\/|$)/.exec(String(req.originalUrl || "").split("?")[0]);
    return resource ? `${resource[0]}/*` : "unmatched";
  }
  const trimmed = pattern.replace(/\/+$/, "");
  const url = String(req.originalUrl || "").split("?")[0].replace(/\/+$/, "").split("/");
  const segments = trimmed ? trimmed.split("/").length - 1 : 0;
  return url.slice(0, url.length - segments).join("/") + trimmed || "/";
}

/** One event per finished request. Mount before the rate limiter so 429s are counted. */
function requestLog(req, res, next) {
  if (!enabled() || req.path === "/v1/health") return next();
  const started = process.hrtime.bigint();
  res.on("finish", () => {
    const status = res.statusCode;
    log(status >= 500 ? "error" : status >= 400 ? "warn" : "info", "http.request", {
      method: req.method,
      // the route pattern, never the URL: URLs carry session ids and token query strings
      route: routePattern(req),
      status,
      durationMs: Math.round(Number(process.hrtime.bigint() - started) / 1e6),
      correlationId: req.correlationId,
      errorCode: res.locals.errorCode,
      tenantId: req.tenant?.id,
      actorId: req.user ? `user:${req.user.id}` : req.apiKey ? `key:${req.apiKey.prefix}` : undefined
    });
  });
  next();
}

/** Tests only: replace fetch and clear state. */
function _reset(fake = null) {
  buffer = [];
  dropped = 0;
  fetchImpl = fake;
  pausedUntil = 0;
  if (timer) { clearInterval(timer); timer = null; }
}

module.exports = { enabled, log, info, warn, error, flush, requestLog, _reset, MAX_BUFFER };
