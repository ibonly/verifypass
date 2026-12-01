"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");

const telemetry = require("../src/lib/telemetry");
const { setDb } = require("../src/lib/db");
const { createMockDb } = require("./helpers/mockDb");
const { createUser } = require("../src/services/userService");

function capture(response = { ok: true, status: 202 }) {
  const calls = [];
  const fake = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    if (response instanceof Error) throw response;
    return response;
  };
  return { calls, fake };
}

function withKey(t, fake) {
  process.env.NEW_RELIC_LICENSE_KEY = "k".repeat(40);
  telemetry._reset(fake);
  t.after(() => { delete process.env.NEW_RELIC_LICENSE_KEY; delete process.env.NEW_RELIC_REGION; telemetry._reset(); });
}

const events = (calls) => calls.flatMap(c => c.body[0].logs);

test("without a license key nothing is queued or sent", async () => {
  delete process.env.NEW_RELIC_LICENSE_KEY;
  const { calls, fake } = capture();
  telemetry._reset(fake);
  telemetry.info("user.logged_in", { actorId: "user:1" });
  telemetry.error("job.failed", new Error("x"));
  await telemetry.flush();
  assert.equal(telemetry.enabled(), false);
  assert.equal(calls.length, 0);
  telemetry._reset();
});

test("flush posts the detailed Log API format with the key header, and only allow-listed attributes", async (t) => {
  const { calls, fake } = capture();
  withKey(t, fake);
  process.env.NEW_RELIC_REGION = "eu";
  telemetry.info("user.logged_in", {
    actorId: "user:1", tenantId: { toString: () => "t1" }, reasonCodes: ["A", "B"],
    email: "person@example.com", ip: "10.0.0.1", metadata: { image1Url: "https://x/y.jpg" }, url: "/v1/x?token=secret"
  });
  await telemetry.flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://log-api.eu.newrelic.com/log/v1");
  assert.equal(calls[0].headers["Api-Key"], "k".repeat(40));
  const [{ common, logs }] = calls[0].body;
  assert.equal(common.attributes.logtype, "verix");
  assert.equal(logs[0].message, "user.logged_in");
  assert.equal(typeof logs[0].timestamp, "number");
  assert.deepEqual(logs[0].attributes, { level: "info", event: "user.logged_in", actorId: "user:1", tenantId: "t1", reasonCodes: "A,B" });
  await telemetry.flush();
  assert.equal(calls.length, 1, "an empty buffer sends nothing");
});

test("error events carry the class and stack frames, never the message", async (t) => {
  const { calls, fake } = capture();
  withKey(t, fake);
  telemetry.error("job.failed", new TypeError("row for person@example.com is broken"), { jobType: "run_verification" });
  await telemetry.flush();
  const [entry] = events(calls);
  assert.equal(entry.attributes.errorName, "TypeError");
  assert.match(entry.attributes.errorFrames, /^at /);
  assert.doesNotMatch(JSON.stringify(calls[0].body), /person@example\.com/);
});

test("a failed or rejected post is swallowed, and the buffer is bounded", async (t) => {
  t.mock.method(console, "warn", () => {});
  for (const response of [new Error("network down"), { ok: false, status: 403 }]) {
    const { calls, fake } = capture(response);
    withKey(t, fake);
    telemetry.info("user.logged_in");
    await telemetry.flush();
    assert.equal(calls.length, 1);
    telemetry.info("user.logged_in");
    await telemetry.flush();
    assert.equal(calls.length, 1, "after a failure, sending pauses instead of waiting on New Relic again");
  }
  const { calls, fake } = capture();
  withKey(t, fake);
  for (let i = 0; i < telemetry.MAX_BUFFER + 25; i++) telemetry.info("http.request", { status: i });
  await telemetry.flush();
  assert.equal(events(calls).length, telemetry.MAX_BUFFER);
  assert.equal(events(calls)[0].attributes.status, 25, "the oldest events are the ones dropped");
  assert.equal(calls[0].body[0].common.attributes.droppedEvents, 25);
});

test("requests, registration, login and failed login reach New Relic without personal data", async (t) => {
  t.mock.method(console, "error", () => {});
  const { calls, fake } = capture();
  withKey(t, fake);
  const db = createMockDb();
  setDb(db);
  t.after(() => setDb(null));
  const tenant = await db.tenant.create({ data: { tenantUid: "tnt_t", companyName: "Acme", status: "sandbox", settings: {}, allowedDomains: [] } });
  await createUser({ tenantId: tenant.id, email: "known@acme.ng", password: "a-long-password-123", role: "tenant_admin" });
  // the mock database has no nested create, so registration is answered the way Prisma would
  db.tenant.create = async (args) => ({ id: "000000000000000000000001", companyName: args.data.companyName, users: [{ id: "000000000000000000000002", email: args.data.users.create.email, role: "tenant_admin" }] });
  const app = require("../src/app");

  const registered = await request(app).post("/v1/auth/register").send({ companyName: "New Co", email: "owner@newco.ng", password: "a-long-password-123" });
  assert.equal(registered.status, 201);
  await request(app).post("/v1/auth/register").send({ companyName: "x", email: "bad", password: "short" }).expect(400);
  const login = await request(app).post("/v1/auth/login").send({ email: "known@acme.ng", password: "a-long-password-123" }).expect(200);
  const wrong = await request(app).post("/v1/auth/login").send({ email: "known@acme.ng", password: "wrong-password-12345" });
  const unknown = await request(app).post("/v1/auth/login").send({ email: "nobody@acme.ng", password: "wrong-password-12345" });
  assert.deepEqual(wrong.body.error, unknown.body.error, "the response still does not say which part was wrong");
  await request(app).get("/v1/verification-sessions/vps_secret_id/result?token=abc");
  await request(app).get("/v1/dashboard/sessions/vps_secret_id/evidence.pdf");
  await request(app).get("/wp-admin/vps_secret_id");
  await request(app).get("/v1/dashboard/sessions/vps_secret_id").set("Authorization", `Bearer ${login.body.token}`);
  await request(app).get("/v1/health");

  await telemetry.flush();
  const sent = events(calls).map(e => e.attributes);
  const named = (event) => sent.filter(a => a.event === event);

  assert.equal(named("tenant.registered").length, 1);
  assert.equal(named("tenant.register_failed")[0].reason, "invalid_input");
  assert.equal(named("user.logged_in").length, 1);
  assert.match(named("user.logged_in")[0].actorId, /^user:/);
  assert.deepEqual(named("user.login_failed").map(a => a.reason), ["wrong_password", "unknown_account"]);
  assert.match(named("user.login_failed")[0].actorId, /^user:/);
  assert.equal(named("user.login_failed")[1].actorId, undefined);

  const requests = named("http.request");
  assert.equal(requests.length, 9, "health checks are not logged");
  assert.deepEqual(requests.map(r => r.route), [
    "/v1/auth/register", "/v1/auth/register", "/v1/auth/login", "/v1/auth/login", "/v1/auth/login",
    "/v1/verification-sessions/*", "/v1/dashboard/*", "unmatched", "/v1/dashboard/sessions/:sessionId"
  ], "a matched route logs its pattern; a request rejected before matching logs only the resource");
  assert.deepEqual(requests.find(r => r.status === 201), { ...requests.find(r => r.status === 201), level: "info", method: "POST", route: "/v1/auth/register" });
  const failedLogin = requests.find(r => r.route === "/v1/auth/login" && r.status === 403);
  assert.equal(failedLogin.errorCode, "FORBIDDEN");
  assert.equal(failedLogin.level, "warn");
  assert.ok(failedLogin.correlationId);

  const wire = JSON.stringify(calls.map(c => c.body));
  for (const secret of ["acme.ng", "newco.ng", "a-long-password-123", "vps_secret_id", "token=abc", "127.0.0.1"]) {
    assert.ok(!wire.includes(secret), `${secret} must not be sent`);
  }
});

test("the API Lambda handler flushes before it returns", async (t) => {
  const { calls, fake } = capture();
  withKey(t, fake);
  setDb(createMockDb());
  t.after(() => setDb(null));
  const { handler } = require("../api.lambda");
  const res = await handler({
    version: "2.0", rawPath: "/v1/nope", rawQueryString: "", headers: { host: "x" }, isBase64Encoded: false,
    requestContext: { http: { method: "GET", path: "/v1/nope", sourceIp: "127.0.0.1" } }
  }, {});
  assert.equal(res.statusCode, 404);
  assert.equal(events(calls).filter(e => e.message === "http.request").length, 1);
  assert.equal(events(calls)[0].attributes.route, "/v1/nope/*");
});

test("webhook logs keep their stage as the event name and do not send the receiver address", async (t) => {
  const { calls, fake } = capture();
  withKey(t, fake);
  require("../src/services/webhookLog").logWebhook("delivered", {
    event: "verification.approved", status: "delivered", httpStatus: 200, attempt: 1, receiverOrigin: "https://hooks.customer.example"
  }, () => {});
  telemetry.info("user.logged_in", { event: "spoofed", level: "spoofed" });
  await telemetry.flush();
  const [webhook, login] = events(calls).map(e => e.attributes);
  assert.equal(webhook.event, "webhook.delivered");
  assert.equal(webhook.webhookEvent, "verification.approved");
  assert.equal(webhook.deliveryStatus, "delivered");
  assert.equal(webhook.status, undefined);
  assert.equal(webhook.receiverOrigin, undefined);
  assert.deepEqual([login.event, login.level], ["user.logged_in", "info"]);
});
