"use strict";
// Server-side client (secret key): request shapes, error mapping, and the
// guarantee that it never reaches a browser bundle.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { createServerClient, MAX_CANDIDATES } = require("../server");
const { VerifyPassApiError } = require("../src/index.js");

const KEY = "vp_sec_test_abc123";
const A = "https://img.example/a.jpg";
const B = "https://img.example/b.jpg";

function fake(status, body, headers = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return { ok: status >= 200 && status < 300, status, headers: new Headers(headers), json: async () => { if (body === undefined) throw new SyntaxError("not json"); return body; } };
  };
  return { calls, client: createServerClient({ secretKey: KEY, baseUrl: "https://api.example/", fetchImpl }) };
}

test("compareFaces: two URLs go to POST /v1/face-compare with the secret key", async () => {
  const result = { status: "matched", score: 0.69, warnings: [], reference: "url" };
  const { calls, client } = fake(200, result);
  assert.deepEqual(await client.compareFaces({ image1Url: A, image2Url: B }), result);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.example/v1/face-compare");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  assert.deepEqual(calls[0].body, { image1Url: A, image2Url: B });
});

test("compareFaces: session reference sends sessionId and no image2Url", async () => {
  const { calls, client } = fake(200, { status: "review", reference: "session" });
  assert.equal((await client.compareFaces({ image1Url: A, sessionId: "vps_1" })).reference, "session");
  assert.deepEqual(calls[0].body, { image1Url: A, sessionId: "vps_1" });
});

test("compareFacesBatch: probe and candidates go to /v1/face-compare/batch", async () => {
  const result = { bestMatch: 1, results: [{ index: 0, status: "not_matched" }, { index: 1, status: "matched" }] };
  const { calls, client } = fake(200, result);
  assert.deepEqual(await client.compareFacesBatch({ imageUrl: A, candidateUrls: [B, A] }), result);
  assert.equal(calls[0].url, "https://api.example/v1/face-compare/batch");
  assert.deepEqual(calls[0].body, { imageUrl: A, candidateUrls: [B, A] });
});

test("base64 images: sent in the Base64 fields; bytes are encoded for the caller", async () => {
  const { calls, client } = fake(200, { status: "matched" });
  await client.compareFaces({ image1Base64: "AAAA", image2Base64: Buffer.from("hello") });
  assert.deepEqual(calls[0].body, { image1Base64: "AAAA", image2Base64: "aGVsbG8=" });
  await client.compareFaces({ image1Url: A, image2Base64: new Uint8Array([104, 105]) });
  assert.deepEqual(calls[1].body, { image1Url: A, image2Base64: "aGk=" });
  await client.compareFaces({ image1Base64: "AAAA", sessionId: "vps_1" });
  assert.deepEqual(calls[2].body, { image1Base64: "AAAA", sessionId: "vps_1" });
  await client.compareFacesBatch({ imageBase64: "AAAA", candidateUrls: [B] });
  assert.deepEqual(calls[3].body, { imageBase64: "AAAA", candidateUrls: [B] });
});

test("bad input fails before any request is sent", () => {
  const { calls, client } = fake(200, {});
  const bad = [
    () => client.compareFaces(),
    () => client.compareFaces({ image1Url: "http://img.example/a.jpg", image2Url: B }),
    () => client.compareFaces({ image1Url: "data:image/jpeg;base64,AAAA", image2Url: B }),
    () => client.compareFaces({ image1Url: A }),
    () => client.compareFaces({ image1Url: A, image2Url: B, sessionId: "vps_1" }),
    () => client.compareFaces({ image1Url: A, image2Url: 5 }),
    () => client.compareFaces({ image1Url: A, sessionId: "" }),
    () => client.compareFaces({ image1Url: A, image1Base64: "AAAA", image2Url: B }),
    () => client.compareFaces({ image1Base64: "AAAA", image2Url: B, image2Base64: "AAAA" }),
    () => client.compareFaces({ image1Base64: "", image2Url: B }),
    () => client.compareFaces({ image1Base64: 5, image2Url: B }),
    () => client.compareFacesBatch({ imageUrl: A, imageBase64: "AAAA", candidateUrls: [B] }),
    () => client.compareFacesBatch({ candidateUrls: [B] }),
    () => client.compareFacesBatch({ imageUrl: A }),
    () => client.compareFacesBatch({ imageUrl: A, candidateUrls: [] }),
    () => client.compareFacesBatch({ imageUrl: A, candidateUrls: Array(MAX_CANDIDATES + 1).fill(B) }),
    () => client.compareFacesBatch({ imageUrl: A, candidateUrls: [B, "nope"] })
  ];
  for (const call of bad) assert.throws(call, TypeError);
  assert.equal(calls.length, 0);
});

test("API errors keep the server code, HTTP status and details", async () => {
  const multi = fake(422, { success: false, error: { code: "MULTIPLE_FACES_DETECTED", message: "image2Url: 2 faces detected", details: { field: "image2Url", faceCount: 2 }, correlationId: "c-1" } });
  await assert.rejects(multi.client.compareFaces({ image1Url: A, image2Url: B }), (e) => {
    assert.ok(e instanceof VerifyPassApiError);
    assert.deepEqual([e.code, e.http, e.field, e.faceCount, e.correlationId, e.retryAfterSeconds], ["MULTIPLE_FACES_DETECTED", 422, "image2Url", 2, "c-1", null]);
    assert.equal(e.message, "image2Url: 2 faces detected");
    return true;
  });
  const limited = fake(429, { error: { code: "RATE_LIMITED", message: "Too many requests (face_compare)" } }, { "retry-after": "60", "x-correlation-id": "c-2" });
  await assert.rejects(limited.client.compareFaces({ image1Url: A, image2Url: B }), (e) => e.code === "RATE_LIMITED" && e.retryAfterSeconds === 60 && e.correlationId === "c-2" && e.field === null);
  for (const [status, code] of [[400, "VALIDATION_ERROR"], [401, "INVALID_API_KEY"], [404, "SESSION_NOT_FOUND"], [503, "PROVIDER_UNAVAILABLE"]]) {
    await assert.rejects(fake(status, { error: { code, message: "m" } }).client.compareFaces({ image1Url: A, image2Url: B }), (e) => e.code === code && e.http === status);
  }
});

test("a non-JSON answer (gateway error page) is INVALID_RESPONSE, also on HTTP 200", async () => {
  for (const status of [502, 200]) {
    await assert.rejects(fake(status, undefined).client.compareFaces({ image1Url: A, image2Url: B }), (e) => e.code === "INVALID_RESPONSE" && e.http === status);
  }
});

test("timeouts and network failures are not retried", async () => {
  let calls = 0;
  const hang = (url, init) => new Promise((resolve, reject) => { calls++; init.signal.addEventListener("abort", () => reject(new Error("aborted"))); });
  const slow = createServerClient({ secretKey: KEY, baseUrl: "https://api.example", fetchImpl: hang, timeoutMs: 20 });
  await assert.rejects(slow.compareFaces({ image1Url: A, image2Url: B }), (e) => e.code === "REQUEST_TIMEOUT");
  const down = createServerClient({ secretKey: KEY, baseUrl: "https://api.example", fetchImpl: async () => { calls++; throw new TypeError("fetch failed"); } });
  await assert.rejects(down.compareFacesBatch({ imageUrl: A, candidateUrls: [B] }), (e) => e.code === "NETWORK_ERROR" && e.cause instanceof TypeError);
  assert.equal(calls, 2, "a compare that timed out may already be metered");
});

test("construction: secret key and an https API origin are required", () => {
  const ok = { secretKey: KEY, baseUrl: "https://api.example", fetchImpl: async () => ({}) };
  assert.throws(() => createServerClient(), /secret key/);
  assert.throws(() => createServerClient({ ...ok, secretKey: "vp_pub_test_abc" }), /secret key/);
  assert.throws(() => createServerClient({ ...ok, baseUrl: undefined }), /baseUrl/);
  assert.throws(() => createServerClient({ ...ok, baseUrl: "http://api.example" }), /https/);
  assert.doesNotThrow(() => createServerClient({ ...ok, baseUrl: "http://localhost:3000" }));
  assert.doesNotThrow(() => createServerClient({ ...ok, secretKey: ` ${KEY}\n` }));
});

test("refuses to run in a browser", () => {
  globalThis.window = { document: {} };
  try {
    assert.throws(() => createServerClient({ secretKey: KEY, baseUrl: "https://api.example" }), /must not run in a browser/);
  } finally { delete globalThis.window; }
});

test("the secret-key client is not part of any browser entry or bundle", () => {
  assert.equal(require("../src/index.js").createServerClient, undefined);
  const dist = path.join(__dirname, "../../js/dist");
  const reactDist = path.join(__dirname, "../../react/dist");
  const bundles = [...["verifypass.js", "verifypass-liveness.js", "index.mjs", "element.mjs"].map((f) => path.join(dist, f)),
    ...(fs.existsSync(reactDist) ? fs.readdirSync(reactDist).map((f) => path.join(reactDist, f)) : [])].filter((f) => fs.existsSync(f) && fs.statSync(f).isFile());
  assert.ok(bundles.length >= 4, "browser bundles found");
  for (const file of bundles) assert.equal(fs.readFileSync(file, "utf8").includes("face-compare"), false, path.basename(file));
  assert.ok(fs.readFileSync(path.join(dist, "server.cjs"), "utf8").includes("face-compare"), "the Node bundle has it");
  assert.equal(typeof require(path.join(dist, "server.cjs")).createServerClient, "function");
});
