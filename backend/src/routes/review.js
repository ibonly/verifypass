"use strict";

// Manual review queue (PRD §9.10, §12.7). Dashboard-user auth (not API keys).

const { Router } = require("express");
const { AppError } = require("@verifypass/shared");
const { requireUser } = require("../middleware/userAuth");
const { tenantScope, requireTenant } = require("../middleware/tenantScope");
const { getDb } = require("../lib/db");
const { audit } = require("../services/auditLogger");
const { enqueue } = require("../services/jobService");
const { hasLivenessStatus } = require("../services/webhookEligibility");
const { SESSION_STATUSES } = require("../services/sessionExpiry");
const email = require("../services/emailService");

const router = Router();
const reviewers = requireUser("super_admin", "tenant_admin", "compliance_reviewer");

// C2: notify OTHER reviewers that a dual-approval proposal needs confirmation.
function notifySecondConfirmation(tenant, proposer, proposedDecision, caseAge) {
  if (!email.enabled()) return;
  (async () => {
    const others = await getDb().user.findMany({ where: { tenantId: String(tenant.id), role: { in: ["tenant_admin", "compliance_reviewer"] }, status: "active" } });
    for (const user of others) {
      if (String(user.id) === String(proposer.id)) continue; // not the proposer
      await email.sendReviewSecondConfirmation(user, { proposer: proposer.email, proposedDecision, caseAge });
    }
  })().catch(err => console.error("second-confirmation email failed:", err.message));
}

// GET /v1/manual-review?status=manual_review&limit=50
router.get("/", reviewers, requireTenant, tenantScope, async (req, res, next) => {
  try {
    const rawStatus = req.query.status;
    const status = rawStatus === undefined || rawStatus === "" ? "manual_review" : rawStatus;
    if (typeof status !== "string" || !SESSION_STATUSES.has(status)) {
      throw new AppError("VALIDATION_ERROR", "Invalid review status filter");
    }
    const limit = Math.max(1, Math.min(Number(req.query.limit) || 50, 200));
    const sessions = await req.scopedDb.sessions.list({ status }, { orderBy: { createdAt: "desc" }, take: limit });

    const cases = await Promise.all(sessions.map(async (s) => {
      const r = await req.scopedDb.results.latestForSession(s.id);
      return {
        sessionId: s.sessionUid,
        customerReference: s.customerReference,
        status: s.status,
        riskLevel: s.riskLevel,
        reasonCodes: s.decisionReason?.reasonCodes || [],
        waivedReasonCodes: s.decisionReason?.waivedReasonCodes || [],
        verificationType: s.verificationType || "ID_AND_FACE",
        attemptNumber: s.attemptNumber || 1,
        submittedAt: s.submittedAt ? new Date(s.submittedAt).toISOString() : null,
        scores: r ? {
          liveness: r.livenessScore != null ? Number(r.livenessScore) : null,
          faceMatch: r.faceMatchScore != null ? Number(r.faceMatchScore) : null,
          ocrConfidence: r.ocrConfidence != null ? Number(r.ocrConfidence) : null
        } : null,
        extractedData: r?.extractedData || null,
        createdAt: s.createdAt ? new Date(s.createdAt).toISOString() : null
      };
    }));

    await audit({
      tenantId: req.tenant.id, actorType: "tenant_user", actorId: `user:${req.user.id}`,
      action: "review.queue_viewed", req, metadata: { status, count: cases.length }
    });
    res.json({ success: true, cases });
  } catch (err) {
    next(err);
  }
});

// POST /v1/manual-review/:sessionId/decision {decision: approved|rejected|recapture, note}
router.post("/:sessionId/decision", reviewers, requireTenant, tenantScope, async (req, res, next) => {
  try {
    const { decision, note } = req.body || {};
    if (!["approved", "rejected", "recapture"].includes(decision)) {
      throw new AppError("VALIDATION_ERROR", "decision must be approved, rejected, or recapture");
    }
    const session = await req.scopedDb.sessions.findByUid(req.params.sessionId);
    if (!session) throw new AppError("SESSION_NOT_FOUND");
    if (session.status !== "manual_review") {
      throw new AppError("VALIDATION_ERROR", `session is '${session.status}', not manual_review`);
    }

    const db = getDb();

    // Maker-checker (four-eyes, tenant opt-in): terminal decisions need a
    // SECOND, DIFFERENT reviewer. The first reviewer's decision is recorded
    // as a proposal; the session stays in manual_review until confirmed.
    // Recapture is non-terminal and applies immediately.
    const { dualApprovalFor } = require("../services/settingsService");
    if (dualApprovalFor(req.tenant) && decision !== "recapture") {
      const notes = await db.manualReviewNote.findMany({ where: { sessionId: session.id } });
      const proposal = [...notes]
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .find((n) => typeof n.decision === "string" && n.decision.startsWith("proposed:"));
      const proposedDecision = proposal ? proposal.decision.slice("proposed:".length) : null;

      if (!proposal || proposedDecision !== decision) {
        // First reviewer, or a different decision → (re)propose, don't apply.
        await db.manualReviewNote.create({
          data: { sessionId: session.id, userId: req.user.id, decision: `proposed:${decision}`, note: note || null }
        });
        await audit({
          tenantId: req.tenant.id, sessionId: session.id, actorType: "tenant_user",
          actorId: `user:${req.user.id}`, action: "review.proposed", req,
          metadata: { decision, note: note || null, superseded: proposedDecision || null }
        });
        const caseAge = session.createdAt ? `${Math.round((Date.now() - new Date(session.createdAt)) / 60000)} min` : "unknown";
        notifySecondConfirmation(req.tenant, req.user, decision === "approved" ? "approval" : "rejection", caseAge);
        return res.json({
          success: true, sessionId: session.sessionUid,
          status: "pending_second_approval", proposedDecision: decision
        });
      }
      if (String(proposal.userId) === String(req.user.id)) {
        throw new AppError("FORBIDDEN", "maker-checker: a different reviewer must confirm this decision");
      }
      // Second, distinct reviewer confirming the same decision → mark the
      // proposal consumed (a later re-review must not inherit it), then apply.
      const updateProposal = await db.manualReviewNote.updateMany({
        where: { id: proposal.id, decision: `proposed:${decision}` },
        data: { decision: `applied:${decision}` }
      });
      if (updateProposal.count === 0) {
        throw new AppError("CONFLICT", "Proposal was already confirmed or updated by another reviewer");
      }
    }

    if (decision === "recapture") {
      // Re-open for new captures; extend expiry window
      const upd = await db.verificationSession.updateMany({
        where: { sessionUid: session.sessionUid, tenantId: req.tenant.id, status: "manual_review" },
        data: {
          status: "started",
          expiresAt: new Date(Date.now() + 30 * 60 * 1000)
        }
      });
      if (upd.count === 0) {
        throw new AppError("CONFLICT", "Session is no longer in manual review");
      }
      await db.manualReviewNote.create({
        data: { sessionId: session.id, userId: req.user.id, decision, note: note || null }
      });
    } else {
      const upd = await db.verificationSession.updateMany({
        where: { sessionUid: session.sessionUid, tenantId: req.tenant.id, status: "manual_review" },
        data: {
          status: decision,
          completedAt: new Date()
        }
      });
      if (upd.count === 0) {
        throw new AppError("CONFLICT", "Session is no longer in manual review");
      }
      await db.manualReviewNote.create({
        data: { sessionId: session.id, userId: req.user.id, decision, note: note || null }
      });
      let selfieIds = [];
      let selfieId = null;
      if (decision === "approved") {
        const evidence = await req.scopedDb.evidence.listForSession(session.id);
        const allSelfies = evidence.filter((e) => (!session.attemptId || e.attemptId === session.attemptId) && (e.fileType === "selfie" || e.fileType === "liveness_frame"));
        selfieIds = allSelfies.map((e) => String(e.id));
        const selfie = allSelfies.filter((e) => e.fileType === "selfie").sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0];
        selfieId = selfie ? String(selfie.id) : (selfieIds[0] || null);
      }
      // Only approvals backed by a passed liveness result notify the receiver.
      // Keep the decision snapshot bound to this review attempt.
      if (decision === "approved" && await hasLivenessStatus(db, session.id, session.attemptId, "passed")) {
        const eventUid = `evt_${require("crypto").randomBytes(12).toString("hex")}`;
        await enqueue("send_webhook", {
          tenantId: String(req.tenant.id),
          sessionUid: session.sessionUid,
          attemptId: session.attemptId || null,
          event: `verification.${decision}`,
          eventUid,
          snapshot: {
            status: decision,
            riskLevel: session.riskLevel || null,
            decisionSource: "manual_review",
            reasonCodes: session.decisionReason?.reasonCodes || [],
            attempt: session.attemptNumber || 1,
            attemptId: session.attemptId || null,
            completedAt: new Date().toISOString(),
            serviceId: session.sessionUid,
            selfieId,
            selfieIds
          }
        });
        require("../services/webhookLog").logWebhook("event_queued", {
          eventUid, tenantId: String(req.tenant.id), sessionId: session.sessionUid,
          event: "verification.approved", trigger: "manual_review"
        });
      }
    }

    await audit({
      tenantId: req.tenant.id, sessionId: session.id, actorType: "tenant_user",
      actorId: `user:${req.user.id}`, action: `review.${decision}`, req,
      metadata: { note: note || null }, riskEvent: decision === "rejected"
    });
    res.json({ success: true, sessionId: session.sessionUid, status: decision === "recapture" ? "started" : decision });
  } catch (err) {
    next(err);
  }
});

// ---- Standalone face compare review ----
// Audit rows are immutable: a decision or a revalidation is a new row pointing at the call.

async function faceCompareCall(req) {
  const { FACE_COMPARE_CALLS } = require("../services/reportService");
  if (!/^[a-f0-9]{24}$/i.test(req.params.id)) throw new AppError("VALIDATION_ERROR", "Invalid call ID");
  const [call] = await req.scopedDb.auditLogs.list({ id: req.params.id, action: { in: FACE_COMPARE_CALLS } }, { take: 1 });
  if (!call) throw new AppError("NOT_FOUND", "Face compare call not found");
  return call;
}

// POST /v1/manual-review/face-compares/:id/decision {decision: approved|rejected, note}
router.post("/face-compares/:id/decision", reviewers, requireTenant, tenantScope, async (req, res, next) => {
  try {
    const call = await faceCompareCall(req);
    const { decision, note } = req.body || {};
    if (!["approved", "rejected"].includes(decision)) throw new AppError("VALIDATION_ERROR", "decision must be approved or rejected");
    if (typeof note !== "string" || !note.trim() || note.length > 1000) throw new AppError("VALIDATION_ERROR", "note is required (max 1000 characters)");
    await audit({
      tenantId: req.tenant.id, actorType: "tenant_user", actorId: `user:${req.user.id}`,
      action: "face_compare.reviewed", req,
      metadata: { callId: String(call.id), decision, note: note.trim(), reviewer: req.user.email, engineOutcome: call.metadata?.status || call.metadata?.code || null }
    });
    res.json({ success: true, callId: String(call.id), decision });
  } catch (err) { next(err); }
});

// POST /v1/manual-review/face-compares/:id/revalidate — re-run the stored request.
// Not metered. Runs inference in the API process, so it shares the API rate limits (single or batch).
router.post("/face-compares/:id/revalidate", reviewers, requireTenant, tenantScope,
  async (req, res, next) => {
    // look the call up first: a batch re-run must spend the tighter batch limit
    try { req.faceCompareCall = await faceCompareCall(req); } catch (err) { return next(err); }
    const request = req.faceCompareCall.metadata?.request;
    if (request && !require("../services/faceCompareService").replayable(request)) {
      return next(new AppError("VALIDATION_ERROR", "This call sent an image as base64, which is not stored, so it cannot be run again"));
    }
    const { faceCompare, faceCompareBatch } = req.app.locals.limiters;
    (req.faceCompareCall.metadata?.mode === "batch" ? faceCompareBatch : faceCompare)(req, res, next);
  },
  async (req, res, next) => {
    const fc = require("../services/faceCompareService");
    const call = req.faceCompareCall;
    const body = call.metadata?.request;
    const batch = call.metadata?.mode === "batch";
    const record = (metadata) => audit({
      tenantId: req.tenant.id, actorType: "tenant_user", actorId: `user:${req.user.id}`,
      action: "face_compare.revalidated", req,
      metadata: { ...metadata, revalidationOf: String(call.id), reviewer: req.user.email }
    });
    try {
      if (!body) throw new AppError("VALIDATION_ERROR", "This call has no stored image URLs to re-run");
      const result = batch
        ? await fc.compareBatch({ body, tenantSettings: req.tenant.settings })
        : await fc.compareImages({ body, tenantSettings: req.tenant.settings, scopedDb: req.scopedDb });
      await record(batch ? fc.batchMetadata(body, result) : fc.pairMetadata(body, result));
      res.json({ success: true, result });
    } catch (err) {
      // a revalidation that fails (expired link, host down) is still a result worth keeping
      if (body) await record({ ...fc.failureMetadata(body, err, call.metadata.mode), status: "error" });
      next(err);
    }
  });

module.exports = router;
