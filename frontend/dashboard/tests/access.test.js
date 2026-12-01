import test from "node:test";
import assert from "node:assert/strict";
import { pagesFor, isAdminRole, canReviewRole, NAV_LABELS } from "../src/access.js";

test("pagesFor: each role sees its pages, in menu order", () => {
  assert.deepEqual(pagesFor("developer"), ["overview", "sessions", "webhooks"]);
  assert.deepEqual(pagesFor("auditor"), ["overview", "sessions", "reports", "faceCompare", "webhooks"]);
  assert.deepEqual(pagesFor("compliance_reviewer"), ["overview", "sessions", "review", "reports", "faceCompare", "webhooks"]);
  const all = ["overview", "sessions", "review", "reports", "faceCompare", "onboarding", "settings", "webhooks"];
  assert.deepEqual(pagesFor("tenant_admin"), all);
  assert.deepEqual(pagesFor("super_admin"), all);
  assert.deepEqual(pagesFor(undefined), ["overview", "sessions", "reports", "faceCompare", "webhooks"]);
});

test("every page has a menu label; role flags", () => {
  for (const id of pagesFor("super_admin")) assert.equal(typeof NAV_LABELS[id], "string", id);
  assert.deepEqual([isAdminRole("tenant_admin"), isAdminRole("compliance_reviewer"), canReviewRole("compliance_reviewer"), canReviewRole("developer")], [true, false, true, false]);
});
