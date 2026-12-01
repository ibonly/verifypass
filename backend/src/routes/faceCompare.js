"use strict";

// Standalone face comparison from image URLs (secret key).
//   POST /v1/face-compare        { image1Url, image2Url }  or  { image1Url, sessionId }
//   POST /v1/face-compare/batch  { imageUrl, candidateUrls: [...] }
// Every image must contain exactly one face. No liveness check runs and no
// image is stored (the audit row keeps the image URLs for dashboard review): a "matched" result is a similarity verdict, not a verification.

const express = require("express");
const { requireApiKey } = require("../middleware/auth");
const { tenantScope } = require("../middleware/tenantScope");
const { standardLimiters } = require("../middleware/rateLimit");
const { compareImages, compareBatch, pairMetadata, batchMetadata, failureMetadata } = require("../services/faceCompareService");
const { audit } = require("../services/auditLogger");

const router = express.Router();
const limiters = standardLimiters();
router.use(requireApiKey("secret"), tenantScope);

function record(req, metadata, action = "face_compare.performed") {
  return audit({
    tenantId: req.tenant.id,
    actorType: "api",
    actorId: `key:${req.apiKey.prefix}`,
    action,
    req,
    metadata
  });
}

// Failed calls get their own action so the dashboard log shows them and usage metering (".performed") does not count them.
async function fail(req, next, err, mode) {
  await record(req, failureMetadata(req.body, err, mode), "face_compare.failed");
  next(err);
}

router.post("/", limiters.faceCompare, async (req, res, next) => {
  try {
    const result = await compareImages({ body: req.body, tenantSettings: req.tenant.settings, scopedDb: req.scopedDb });
    await record(req, pairMetadata(req.body, result));
    res.json(result);
  } catch (err) {
    await fail(req, next, err, req.body?.sessionId === undefined ? "pair" : "session");
  }
});

router.post("/batch", limiters.faceCompareBatch, async (req, res, next) => {
  try {
    const result = await compareBatch({ body: req.body, tenantSettings: req.tenant.settings });
    await record(req, batchMetadata(req.body, result));
    res.json(result);
  } catch (err) {
    await fail(req, next, err, "batch");
  }
});

module.exports = router;
