"use strict";

const { getDb } = require("../lib/db");
const telemetry = require("../lib/telemetry");

/**
 * Append an audit event (PRD §9.12). Never throws — audit failure must not
 * break the request, but is logged loudly for ops.
 */
async function audit({ tenantId = null, sessionId = null, actorType, actorId = null, action, req = null, metadata = null, riskEvent = false }) {
  // Business events (registration, login, face compare, key changes) reach New Relic from this one place.
  // metadata is deliberately not forwarded: it can hold image URLs and email addresses.
  telemetry.info(action, { tenantId, sessionId, actorType, actorId, action, riskEvent, correlationId: req?.correlationId });
  try {
    await getDb().auditLog.create({
      data: {
        tenantId,
        sessionId,
        actorType,
        actorId,
        action,
        ipAddress: req ? (req.headers["x-forwarded-for"] || req.socket?.remoteAddress || null) : null,
        userAgent: req ? (req.headers["user-agent"] || null) : null,
        metadata,
        riskEvent
      }
    });
  } catch (err) {
    console.error("AUDIT_WRITE_FAILED", { action, tenantId: String(tenantId), err: err.message });
    telemetry.error("audit.write_failed", err, { action, tenantId });
  }
}

module.exports = { audit };
