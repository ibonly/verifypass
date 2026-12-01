"use strict";

// Standalone face compare (URL inputs): single-face rule, banding, session
// reference, batch, URL fetch guards. Provider and fetcher are injected, so
// no ONNX models and no network are needed.

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const sharp = require("sharp");

const { compareImages, compareBatch } = require("../src/services/faceCompareService");
const { fetchImage, parseImageUrl } = require("../src/lib/fetchImage");
const { setDb } = require("../src/lib/db");
const { createMockDb } = require("./helpers/mockDb");
const { tenantScope } = require("../src/middleware/tenantScope");

let image, B64;
test.before(async () => {
  const raw = Buffer.from(Array.from({ length: 64 * 64 * 3 }, (_, i) => (i * 97) % 256));
  image = await sharp(raw, { raw: { width: 64, height: 64, channels: 3 } }).jpeg({ quality: 100 }).toBuffer();
  B64 = image.toString("base64");
});

const URL1 = "https://img.example/a.jpg", URL2 = "https://img.example/b.jpg";
const one = (widthPx = 200) => ({ faceCount: 1, box: { x1: 0, x2: widthPx } });
/** Provider whose faceLandmarks answers come from `faces` in call order (default: one face each). */
function fakeProvider({ score = 0.9, faces = [], name = "onnx" } = {}) {
  const calls = { landmarks: 0, compare: 0 };
  return {
    name, calls,
    faceLandmarks: async () => { const f = faces[calls.landmarks++]; return f === undefined ? one() : f; },
    compareFaces: async () => { calls.compare++; return { score }; }
  };
}
const fetchOk = async () => image;
const pair = (opts = {}, extra = {}) => compareImages({ body: { image1Url: URL1, image2Url: URL2 }, provider: fakeProvider(opts), fetchImage: fetchOk, ...extra });

test("bands follow the provider's threshold profile (onnx: reject 0.28, pass 0.42)", async () => {
  assert.equal((await pair({ score: 0.1 })).status, "not_matched");
  assert.equal((await pair({ score: -0.2 })).status, "not_matched");
  assert.equal((await pair({ score: 0.35 })).status, "review");
  const matched = await pair({ score: 0.9 });
  assert.equal(matched.status, "matched");
  assert.equal(matched.reference, "url");
  assert.deepEqual(matched.thresholds, { reject: 0.28, pass: 0.42 });
  assert.deepEqual(matched.faces.image1, { count: 1, widthPx: 200, rotated: 0 });
  assert.equal((await pair({ score: 0.7, name: "faceplugin" })).status, "review");
});

test("tenant threshold overrides apply", async () => {
  const result = await pair({ score: 0.5 }, { tenantSettings: { thresholds: { faceMatch: { reject: 0.55, pass: 0.7 } } } });
  assert.equal(result.status, "not_matched");
});

test("more than one face is a 422 naming the image, and nothing is compared", async () => {
  const provider = fakeProvider({ faces: [one(), { faceCount: 3, box: { x1: 0, x2: 100 } }] });
  await assert.rejects(
    () => compareImages({ body: { image1Url: URL1, image2Url: URL2 }, provider, fetchImage: fetchOk }),
    (e) => e.code === "MULTIPLE_FACES_DETECTED" && e.http === 422 && e.details.field === "image2Url" && e.details.faceCount === 3
  );
  assert.equal(provider.calls.compare, 0);
});

test("single-face rule fails closed when the provider cannot count faces", async () => {
  const blind = { name: "faceplugin", compareFaces: async () => ({ score: 0.9 }) };
  await assert.rejects(() => compareImages({ body: { image1Url: URL1, image2Url: URL2 }, provider: blind, fetchImage: fetchOk }), (e) => e.code === "PROVIDER_UNAVAILABLE");
  const viaLiveness = { name: "faceplugin", checkLiveness: async () => ({ faceCount: 2 }), compareFaces: async () => ({ score: 0.9 }) };
  await assert.rejects(() => compareImages({ body: { image1Url: URL1, image2Url: URL2 }, provider: viaLiveness, fetchImage: fetchOk }), (e) => e.code === "MULTIPLE_FACES_DETECTED");
  const single = { name: "faceplugin", checkLiveness: async () => ({ faceCount: 1 }), compareFaces: async () => ({ score: 0.9 }) };
  assert.equal((await compareImages({ body: { image1Url: URL1, image2Url: URL2 }, provider: single, fetchImage: fetchOk })).status, "matched");
});

test("no face after every rotation is no_face, never not_matched, and skips the compare", async () => {
  const provider = fakeProvider({ faces: [one(), null, null, null, null] });
  const result = await compareImages({ body: { image1Url: URL1, image2Url: URL2 }, provider, fetchImage: fetchOk });
  assert.equal(result.status, "no_face");
  assert.equal(result.score, null);
  assert.deepEqual(result.warnings, ["NO_FACE_IMAGE2"]);
  assert.equal(provider.calls.landmarks, 5, "upright + 3 rotations for image2");
  assert.equal(provider.calls.compare, 0);
});

test("a sideways image is rotated until a face is found, and still must hold one face", async () => {
  const result = await pair({ faces: [null, one()] });
  assert.equal(result.status, "matched");
  assert.equal(result.faces.image1.rotated, 90);
  assert.deepEqual(result.warnings, ["ROTATED_IMAGE1"]);
  await assert.rejects(() => pair({ faces: [null, { faceCount: 2, box: { x1: 0, x2: 90 } }] }), (e) => e.code === "MULTIPLE_FACES_DETECTED");
});

test("a face the detector is unsure of is turned upright by detector confidence, never by match score", async () => {
  const seen = (score, faceCount = 1) => ({ faceCount, box: { x1: 0, x2: 200, score } });
  // image 1 sideways: 0.95 as sent, then 90° 0.97, 270° 0.9999, 180° 0.93; image 2 upright
  const turned = await pair({ faces: [seen(0.95), seen(0.97), seen(0.9999), seen(0.93), seen(1)] });
  assert.deepEqual(turned.faces, { image1: { count: 1, widthPx: 200, rotated: 270 }, image2: { count: 1, widthPx: 200, rotated: 0 } });
  assert.deepEqual(turned.warnings, ["ROTATED_IMAGE1"]);
  // a poor but upright photo: no turn is clearly upright, so it is left alone
  const poor = await pair({ faces: [seen(0.95), seen(0.97), seen(0.6), null, seen(1)] });
  assert.deepEqual([poor.faces.image1.rotated, poor.warnings], [0, []]);
  // a sure face costs one detection per image
  const provider = fakeProvider({ faces: [seen(0.9999), seen(1)] });
  await compareImages({ body: { image1Url: URL1, image2Url: URL2 }, provider, fetchImage: fetchOk });
  assert.equal(provider.calls.landmarks, 2);
  // a turn that shows two faces is still refused
  await assert.rejects(() => pair({ faces: [seen(0.9), seen(0.9999, 2), null, null] }), (e) => e.code === "MULTIPLE_FACES_DETECTED");
});

test("a non-match is final: images are never turned to look for a match", async () => {
  let compares = 0;
  // every later compare would "match": turned faces give meaningless embeddings that can score high
  const provider = { name: "onnx", faceLandmarks: async () => one(), compareFaces: async () => ({ score: compares++ === 0 ? 0.05 : 0.9 }) };
  const result = await compareImages({ body: { image1Url: URL1, image2Url: URL2 }, provider, fetchImage: fetchOk });
  assert.deepEqual([result.status, result.score, result.warnings, compares], ["not_matched", 0.05, [], 1]);
});

test("a mismatch on a small face is review, not not_matched; a match stays a match", async () => {
  const low = await pair({ score: 0.01, faces: [one(30), one()] });
  assert.equal(low.status, "review");
  assert.deepEqual(low.warnings, ["SMALL_FACE_IMAGE1"]);
  assert.equal((await pair({ score: 0.9, faces: [one(30), one()] })).status, "matched");
});

test("a provider failure is 503 PROVIDER_UNAVAILABLE", async () => {
  const provider = { name: "onnx", faceLandmarks: async () => one(), compareFaces: async () => { throw new Error("ONNX model missing"); } };
  const quiet = test.mock.method(console, "error", () => {});
  await assert.rejects(
    () => compareImages({ body: { image1Url: URL1, image2Url: URL2 }, provider, fetchImage: fetchOk }),
    (e) => e.code === "PROVIDER_UNAVAILABLE" && e.http === 503
  );
  assert.equal(quiet.mock.callCount(), 1, "the cause is logged");
  quiet.mock.restore();
});

test("request validation: one source per image, exactly one reference, nothing fetched on bad input", async () => {
  const never = async () => { throw new Error("must not fetch"); };
  const bad = (body, pattern) => assert.rejects(
    () => compareImages({ body, provider: fakeProvider(), fetchImage: never }),
    (e) => e.code === "VALIDATION_ERROR" && e.http === 400 && pattern.test(e.message)
  );
  await bad(undefined, /^image1Url is required/);
  await bad({ image1: "aGVsbG8=", image2: "aGVsbG8=" }, /^image1Url is required .*or send image1Base64/);
  await bad({ image1Url: URL1 }, /exactly one of image2Url, image2Base64 or sessionId/);
  await bad({ image1Url: URL1, image2Url: URL2, sessionId: "vps_x" }, /exactly one of image2Url, image2Base64 or sessionId/);
  await bad({ image1Url: URL1, image2Url: URL2, image2Base64: B64 }, /exactly one of image2Url, image2Base64 or sessionId/);
  await bad({ image1Url: URL1, image1Base64: B64, image2Url: URL2 }, /exactly one of image1Url or image1Base64/);
  await bad({ image1Url: `data:image/jpeg;base64,${B64}`, image2Url: URL2 }, /^image1Url: a data URI is not a URL; send it as image1Base64/);
  await bad({ image1Base64: 7, image2Url: URL2 }, /^image1Base64: is required/);
  await bad({ image1Base64: B64, image2Base64: "!!!!" }, /^image2Base64: /);
  await bad({ image1Base64: Buffer.alloc(4096, 7).toString("base64"), image2Url: URL2 }, /^image1Base64: unsupported image format/);
  await bad({ image1Url: URL1, image2Url: 7 }, /^image2Url is required/);
  await bad({ image1Url: [URL1], image2Url: URL2 }, /^image1Url is required/);
});

test("base64 images: against base64, a URL or a data URI; a base64 image is never fetched", async () => {
  let fetched = 0;
  const run = (body) => compareImages({ body, provider: fakeProvider(), fetchImage: async () => { fetched++; return image; } });
  const both = await run({ image1Base64: B64, image2Base64: `data:image/jpeg;base64,${B64}` });
  assert.deepEqual([both.status, both.reference, fetched], ["matched", "base64", 0]);
  const mixed = await run({ image1Base64: B64, image2Url: URL2 });
  assert.deepEqual([mixed.status, mixed.reference, fetched], ["matched", "url", 1]);
  assert.equal((await run({ image1Url: URL1, image2Base64: B64 })).reference, "base64");
  // the single-face error names the base64 field
  await assert.rejects(
    () => compareImages({ body: { image1Url: URL1, image2Base64: B64 }, provider: fakeProvider({ faces: [one(), { faceCount: 2, box: { x1: 0, x2: 9 } }] }), fetchImage: fetchOk }),
    (e) => e.code === "MULTIPLE_FACES_DETECTED" && e.details.field === "image2Base64"
  );
  // batch: the probe may be base64, candidates stay URLs
  const batch = await compareBatch({ body: { imageBase64: B64, candidateUrls: [URL2] }, provider: fakeProvider(), fetchImage: fetchOk });
  assert.equal(batch.bestMatch, 0);
  await assert.rejects(() => compareBatch({ body: { imageUrl: URL1, imageBase64: B64, candidateUrls: [URL2] }, provider: fakeProvider(), fetchImage: fetchOk }), /exactly one of imageUrl or imageBase64/);

  // audit metadata keeps size and hash, never the bytes
  const { pairMetadata, failureMetadata, replayable } = require("../src/services/faceCompareService");
  const meta = pairMetadata({ image1Base64: B64, image2Url: URL2 }, mixed);
  assert.deepEqual(meta.request.image1Base64, { source: "base64", bytes: image.length, sha256: require("crypto").createHash("sha256").update(image).digest("hex") });
  assert.deepEqual([meta.images[0].label, meta.images[0].url, meta.images[0].source, meta.images[1].label], ["image1Base64", null, "base64", "image2Url"]);
  assert.ok(!JSON.stringify([meta, failureMetadata({ image1Base64: B64, image2Base64: B64 }, new Error("x"), "pair")]).includes(B64.slice(0, 64)));
  assert.deepEqual([replayable(meta.request), replayable({ image1Url: URL1, image2Url: URL2 }), replayable(undefined)], [false, true, false]);
});

test("a URL that does not return an image is a 400 naming the field", async () => {
  const fetchText = async (url) => url === URL2 ? Buffer.from("<html>not an image</html>".repeat(100)) : image;
  await assert.rejects(
    () => compareImages({ body: { image1Url: URL1, image2Url: URL2 }, provider: fakeProvider(), fetchImage: fetchText }),
    (e) => e.code === "VALIDATION_ERROR" && /^image2Url: unsupported image format/.test(e.message)
  );
});

test("images above the provider's 16MP limit are shrunk, not failed", async () => {
  const huge = await sharp({ create: { width: 5200, height: 3900, channels: 3, background: "#777" } }).jpeg().toBuffer();
  let pixels = null;
  const provider = { name: "onnx", faceLandmarks: async (buf) => { const m = await sharp(buf).metadata(); pixels = Math.max(pixels, m.width * m.height); return one(); }, compareFaces: async () => ({ score: 0.9 }) };
  await compareImages({ body: { image1Url: URL1, image2Url: URL2 }, provider, fetchImage: async (url) => url === URL1 ? huge : image });
  assert.ok(pixels <= 16_000_000 && pixels > 15_000_000, `got ${pixels}`);
});

// ---- session reference ----

async function sessionFixture(t, { status = "approved" } = {}) {
  const db = createMockDb();
  setDb(db);
  t.after(() => setDb(null));
  const scope = async (uid) => {
    const tenant = await db.tenant.create({ data: { tenantUid: uid, companyName: uid, status: "active" } });
    const req = { tenant };
    tenantScope(req, {}, () => {});
    return req.scopedDb;
  };
  const mine = await scope("tnt_ref_a"), other = await scope("tnt_ref_b");
  const session = await mine.sessions.create({ sessionUid: "vps_ref", status, attemptId: "att_2" });
  return { db, mine, other, session };
}
const bySession = (scopedDb, readEvidence, opts) => compareImages({
  body: { image1Url: URL1, sessionId: "vps_ref" }, scopedDb, provider: fakeProvider(opts), fetchImage: fetchOk, readEvidence
});

test("session reference: compares against the current attempt's stored selfie", async (t) => {
  const { db, mine, session } = await sessionFixture(t);
  await db.evidenceFile.create({ data: { sessionId: session.id, fileType: "selfie", attemptId: "att_1", storagePath: "old", createdAt: new Date(1) } });
  await db.evidenceFile.create({ data: { sessionId: session.id, fileType: "selfie", attemptId: "att_2", storagePath: "current", createdAt: new Date(2) } });
  await db.evidenceFile.create({ data: { sessionId: session.id, fileType: "id_front", attemptId: "att_2", storagePath: "doc", createdAt: new Date(3) } });
  const read = [];
  const result = await bySession(mine, async (p) => { read.push(p); return image; });
  assert.equal(result.status, "matched");
  assert.equal(result.reference, "session");
  assert.deepEqual(read, ["current"]);
});

test("session reference: other tenants, unapproved sessions and missing selfies are refused", async (t) => {
  const { db, mine, other, session } = await sessionFixture(t, { status: "rejected" });
  const never = async () => { throw new Error("must not read evidence"); };
  await assert.rejects(() => bySession(other, never), (e) => e.code === "SESSION_NOT_FOUND" && e.http === 404);
  await assert.rejects(() => bySession(mine, never), (e) => e.code === "VALIDATION_ERROR" && /only an approved session/.test(e.message));
  await db.verificationSession.updateMany({ where: { id: session.id }, data: { status: "approved" } });
  await assert.rejects(() => bySession(mine, never), (e) => e.code === "NOT_FOUND" && /no stored selfie/.test(e.message));
  await db.evidenceFile.create({ data: { sessionId: session.id, fileType: "selfie", attemptId: "att_2", storagePath: "gone", createdAt: new Date() } });
  const quiet = t.mock.method(console, "error", () => {});
  await assert.rejects(() => bySession(mine, async () => { throw new Error("ENOENT"); }), (e) => e.code === "NOT_FOUND" && /no longer available/.test(e.message));
  assert.equal(quiet.mock.callCount(), 1, "the read failure is logged");
});

// ---- batch ----

test("batch: per-candidate results, a bad candidate fails alone, bestMatch is the top outright match", async () => {
  const scores = [0.5, 0.95, 0.1];
  let i = 0;
  const provider = { name: "onnx", faceLandmarks: async () => one(), compareFaces: async () => ({ score: scores[i++] }) };
  const fetch = async (url, field) => {
    if (url.endsWith("/broken")) { const { AppError } = require("@verifypass/shared"); throw new AppError("VALIDATION_ERROR", `${field}: image host returned HTTP 404`); }
    return image;
  };
  const result = await compareBatch({
    body: { imageUrl: URL1, candidateUrls: ["https://c.example/0", "https://c.example/broken", "https://c.example/2", "https://c.example/3"] },
    provider, fetchImage: fetch
  });
  assert.deepEqual(result.results.map(r => r.status), ["matched", "error", "matched", "not_matched"]);
  assert.equal(result.results[1].error.message, "candidateUrls[1]: image host returned HTTP 404");
  assert.equal(result.bestMatch, 2);
  assert.deepEqual(result.results.map(r => r.index), [0, 1, 2, 3]);
});

test("batch: a multi-face candidate is a per-item error; a multi-face probe fails the request", async () => {
  const two = { faceCount: 2, box: { x1: 0, x2: 90 } };
  const result = await compareBatch({ body: { imageUrl: URL1, candidateUrls: [URL2, URL2] }, provider: fakeProvider({ faces: [one(), two, one()] }), fetchImage: fetchOk });
  assert.equal(result.results[0].error.code, "MULTIPLE_FACES_DETECTED");
  assert.equal(result.results[1].status, "matched");
  await assert.rejects(
    () => compareBatch({ body: { imageUrl: URL1, candidateUrls: [URL2] }, provider: fakeProvider({ faces: [two] }), fetchImage: fetchOk }),
    (e) => e.code === "MULTIPLE_FACES_DETECTED" && e.details.field === "imageUrl"
  );
});

test("batch: no match gives bestMatch null; candidates past the deadline are not compared", async () => {
  const none = await compareBatch({ body: { imageUrl: URL1, candidateUrls: [URL2] }, provider: fakeProvider({ score: 0.3 }), fetchImage: fetchOk });
  assert.equal(none.bestMatch, null);
  let clock = 0;
  const provider = fakeProvider();
  const late = await compareBatch({ body: { imageUrl: URL1, candidateUrls: [URL2, URL2] }, provider, fetchImage: fetchOk, now: () => (clock += 600), deadlineMs: 1000 });
  assert.deepEqual(late.results.map(r => r.status), ["matched", "error"]);
  assert.match(late.results[1].error.message, /batch time limit/);
  assert.equal(provider.calls.compare, 1);
});

test("batch: validation and provider outage", async () => {
  const run = (body, provider = fakeProvider()) => compareBatch({ body, provider, fetchImage: fetchOk });
  await assert.rejects(() => run({ imageUrl: URL1 }), (e) => /candidateUrls must be an array of 1 to 10/.test(e.message));
  await assert.rejects(() => run({ imageUrl: URL1, candidateUrls: [] }), (e) => e.code === "VALIDATION_ERROR");
  await assert.rejects(() => run({ imageUrl: URL1, candidateUrls: Array(11).fill(URL2) }), (e) => e.code === "VALIDATION_ERROR");
  await assert.rejects(() => run({ imageUrl: URL1, candidateUrls: [URL2, 5] }), (e) => /^candidateUrls\[1\] is required/.test(e.message));
  const down = { name: "onnx", faceLandmarks: async () => one(), compareFaces: async () => { throw new Error("down"); } };
  const quiet = test.mock.method(console, "error", () => {});
  await assert.rejects(() => run({ imageUrl: URL1, candidateUrls: [URL2] }, down), (e) => e.code === "PROVIDER_UNAVAILABLE");
  quiet.mock.restore();
});

// ---- URL fetch guards ----

test("fetchImage: only public https URLs on port 443 are accepted", () => {
  for (const url of [
    "http://img.example/a.jpg", "ftp://img.example/a.jpg", "file:///etc/passwd", "not a url", "",
    "https://user:pw@img.example/a.jpg", "https://img.example:8443/a.jpg",
    "https://localhost/a.jpg", "https://127.0.0.1/a.jpg", "https://2130706433/a.jpg", "https://0x7f.1/a.jpg",
    "https://10.0.0.5/a.jpg", "https://192.168.1.1/a.jpg", "https://169.254.169.254/latest/meta-data/",
    "https://[::1]/a.jpg", "https://[::ffff:127.0.0.1]/a.jpg"
  ]) {
    assert.throws(() => parseImageUrl(url, "image1Url"), (e) => e.code === "VALIDATION_ERROR" && /^image1Url: /.test(e.message), url);
  }
  assert.equal(parseImageUrl("https://img.example/a.jpg?sig=abc", "image1Url").hostname, "img.example");
  assert.equal(parseImageUrl("https://8.8.8.8:443/a.jpg", "image1Url").hostname, "8.8.8.8");
});

test("fetchImage rejects instead of throwing, so one bad URL cannot orphan a fetch already in flight", async () => {
  const p = fetchImage("http://img.example/a.jpg", "image2Url");
  assert.ok(p instanceof Promise);
  await assert.rejects(p, (e) => e.code === "VALIDATION_ERROR");
  // batch: a bad-scheme candidate is a per-item error, not a failed request
  const fetch = async (url, field) => url.startsWith("http://") ? fetchImage(url, field) : image;
  const result = await compareBatch({ body: { imageUrl: URL1, candidateUrls: ["http://img.example/c.jpg", URL2] }, provider: fakeProvider(), fetchImage: fetch });
  assert.deepEqual(result.results.map(r => r.status), ["error", "matched"]);
  assert.equal(result.results[0].error.message, "candidateUrls[0]: must be an https URL");
});

test("fetchImage: a hostname that resolves to a private address is blocked at connect time", async () => {
  // Real https.request with an injected resolver: the request dies in the lookup hook, before any connection.
  for (const answer of [
    (cb) => cb(null, "10.1.2.3", 4),
    (cb) => cb(null, [{ address: "93.184.216.34", family: 4 }, { address: "169.254.169.254", family: 4 }]),
    (cb) => cb(null, [])
  ]) {
    await assert.rejects(
      () => fetchImage("https://rebind.example/a.jpg", "image1Url", { lookup: (host, opts, cb) => answer(cb) }),
      (e) => e.code === "VALIDATION_ERROR" && e.message === "image1Url: must be a public host"
    );
  }
});

/** Fake https.request that answers with one response. */
function fakeRequest({ status = 200, headers = {}, chunks = [], hang = false }) {
  return (url, options, onResponse) => {
    const req = new EventEmitter();
    req.destroyed = false;
    req.destroy = () => { req.destroyed = true; };
    req.end = () => {
      if (hang) return;
      setImmediate(() => {
        const res = new EventEmitter();
        res.statusCode = status;
        res.headers = headers;
        onResponse(res);
        for (const c of chunks) { if (!req.destroyed) res.emit("data", c); }
        if (!req.destroyed) res.emit("end");
      });
    };
    fakeRequest.last = { url, options, req };
    return req;
  };
}
const viaFake = (response, extra = {}) => fetchImage("https://img.example/a.jpg", "image1Url", { request: fakeRequest(response), ...extra });
const failsWith = (pattern) => (e) => e.code === "VALIDATION_ERROR" && pattern.test(e.message);

test("fetchImage: returns the body, sends no compressed-encoding request, and never follows redirects", async () => {
  const body = await viaFake({ chunks: [Buffer.from("ab"), Buffer.from("cd")] });
  assert.equal(body.toString(), "abcd");
  assert.equal(fakeRequest.last.options.headers["accept-encoding"], "identity");
  assert.equal(typeof fakeRequest.last.options.lookup, "function");
  await assert.rejects(() => viaFake({ status: 302, headers: { location: "https://169.254.169.254/" } }), failsWith(/redirects are not followed/));
  await assert.rejects(() => viaFake({ status: 404 }), failsWith(/image host returned HTTP 404/));
});

test("fetchImage: size cap holds with and without content-length, and a stalled host times out", async () => {
  await assert.rejects(() => viaFake({ headers: { "content-length": "999" } }, { maxBytes: 100 }), failsWith(/exceeds/));
  await assert.rejects(() => viaFake({ chunks: [Buffer.alloc(60), Buffer.alloc(60)] }, { maxBytes: 100 }), failsWith(/exceeds/));
  assert.equal(fakeRequest.last.req.destroyed, true, "the download is aborted");
  await assert.rejects(() => viaFake({ hang: true }, { timeoutMs: 20 }), failsWith(/timed out/));
});

// ---- HTTP wiring (every case fails before a fetch or inference) ----

const request = require("supertest");
const { issueKey } = require("../src/services/apiKeyService");

test("routes: secret key only, big base64 bodies accepted, URL guards reached", async (t) => {
  const db = createMockDb();
  setDb(db);
  t.after(() => setDb(null));
  const tenant = await db.tenant.create({ data: { tenantUid: "tnt_fc", companyName: "FC", status: "active" } });
  const secret = await issueKey(tenant.id, "secret", false);
  const pub = await issueKey(tenant.id, "public", false);
  const app = require("../src/app");
  const post = (path, key) => {
    const r = request(app).post(path);
    return key ? r.set("Authorization", `Bearer ${key}`) : r;
  };
  const body = { image1Url: URL1, image2Url: URL2 };

  for (const path of ["/v1/face-compare", "/v1/face-compare/batch"]) {
    for (const res of [await post(path).send(body), await post(path, pub.key).send(body)]) {
      assert.equal(res.status, 401, path);
      assert.equal(res.body.error.code, "INVALID_API_KEY", path);
    }
  }
  const b64 = await post("/v1/face-compare", secret.key).send({ image1: "aGVsbG8=", image2: "aGVsbG8=" });
  assert.equal(b64.status, 400);
  assert.match(b64.body.error.message, /^image1Url is required/);
  const ssrf = await post("/v1/face-compare", secret.key).send({ image1Url: "https://169.254.169.254/latest/meta-data/", image2Url: URL2 });
  assert.equal(ssrf.status, 400);
  assert.equal(ssrf.body.error.message, "image1Url: must be a public host");
  const batch = await post("/v1/face-compare/batch", secret.key).send({ imageUrl: URL1, candidateUrls: [] });
  assert.equal(batch.status, 400);
  assert.equal((await post("/v1/face-compare", secret.key).send({ image1Url: `https://${"a".repeat(600)}.example/x.jpg`, sessionId: "vps_missing" })).status, 400);
  const logs = await db.auditLog.findMany({});
  assert.equal(logs.filter(a => a.action === "face_compare.performed").length, 0, "failed requests are not metered");
  const failed = logs.filter(a => a.action === "face_compare.failed").map(a => a.metadata);
  assert.deepEqual(failed.map(m => [m.mode, m.code]), [["pair", "VALIDATION_ERROR"], ["pair", "VALIDATION_ERROR"], ["batch", "VALIDATION_ERROR"], ["session", "VALIDATION_ERROR"]]);
  assert.equal(failed[3].referenceSessionId, "vps_missing");
  assert.equal(failed[3].hosts[0].length, 253, "caller-supplied host is capped");
  assert.deepEqual(failed[1].hosts, ["169.254.169.254", new URL(URL2).host], "hosts listed");
  assert.equal(failed[1].request.image1Url, "https://169.254.169.254/latest/meta-data/", "the URL is kept for dashboard review");

  // Dashboard log: failures listed, scoped to the tenant, role-gated.
  const { signToken } = require("../src/services/authTokens");
  const other = await db.tenant.create({ data: { tenantUid: "tnt_fc2", companyName: "FC2", status: "active" } });
  await db.auditLog.create({ data: { tenantId: other.id, actorType: "api", action: "face_compare.performed", metadata: { mode: "pair", comparisons: 1, status: "matched", score: 0.9 } } });
  await db.auditLog.create({ data: { tenantId: tenant.id, actorType: "api", actorId: "key:k", action: "face_compare.performed", metadata: { mode: "batch", comparisons: 2, candidates: 3, bestMatch: 0, hosts: ["a.example"] }, createdAt: new Date(Date.now() + 1000) } });
  const as = async (role) => {
    const user = await db.user.create({ data: { tenantId: tenant.id, email: `${role}@fc.test`, role, status: "active" } });
    return request(app).get("/v1/reports/face-compares").set("Authorization", `Bearer ${signToken({ userId: user.id, role })}`);
  };
  assert.equal((await as("developer")).status, 403);
  const log = await as("tenant_admin");
  assert.equal(log.status, 200);
  assert.equal(log.body.calls.length, 5, "other tenant's row is excluded");
  assert.deepEqual([log.body.calls[0].outcome, log.body.calls[0].comparisons], ["matched", 2], "newest first");
  assert.equal(log.body.calls[4].images, null, "rows without per-image details still list");
  assert.deepEqual(log.body.byOutcome, { matched: 1, error: 4 });
  assert.equal(log.body.comparisons, 2);

  // Review: decisions and revalidations are new audit rows; reviewers only, own tenant only.
  const admin = await db.user.create({ data: { tenantId: tenant.id, email: "rev@fc.test", role: "tenant_admin", status: "active" } });
  const outsider = await db.user.create({ data: { tenantId: other.id, email: "out@fc.test", role: "tenant_admin", status: "active" } });
  const act = (user, id, verb, payload) => request(app).post(`/v1/manual-review/face-compares/${id}/${verb}`)
    .set("Authorization", `Bearer ${signToken({ userId: user.id, role: user.role })}`).send(payload);
  const ssrfCall = log.body.calls.find(c => c.request?.image1Url?.includes("169.254"));
  const ok = { decision: "rejected", note: "not the same person" };
  assert.equal((await act(outsider, ssrfCall.id, "decision", ok)).status, 404, "another tenant cannot review");
  assert.equal((await act(outsider, ssrfCall.id, "revalidate")).status, 404);
  const auditor = await db.user.create({ data: { tenantId: tenant.id, email: "aud@fc.test", role: "auditor", status: "active" } });
  assert.equal((await act(auditor, ssrfCall.id, "decision", ok)).status, 403, "auditor is read-only");
  assert.equal((await act(admin, ssrfCall.id, "decision", { decision: "maybe", note: "x" })).status, 400);
  assert.equal((await act(admin, ssrfCall.id, "decision", { decision: "approved" })).status, 400, "note required");
  assert.equal((await act(admin, ssrfCall.id, "decision", { decision: "approved", note: "first look" })).status, 200);
  assert.equal((await act(admin, ssrfCall.id, "decision", ok)).status, 200);
  // re-running a stored request goes through the same URL guards, and is logged but not metered
  assert.equal((await act(admin, ssrfCall.id, "revalidate")).status, 400);
  assert.equal((await act(admin, log.body.calls[0].id, "revalidate")).status, 400, "a call with no stored URLs cannot be re-run");
  const after = (await as("compliance_reviewer")).body;
  const reviewed = after.calls.find(c => c.id === ssrfCall.id);
  assert.equal(reviewed.reviewDecision, "rejected", "latest decision wins");
  assert.deepEqual(reviewed.reviews.map(r => [r.decision, r.reviewer]), [["rejected", "rev@fc.test"], ["approved", "rev@fc.test"]]);
  const rerun = after.calls.find(c => c.revalidationOf === ssrfCall.id);
  assert.deepEqual([rerun.outcome, rerun.errorCode, rerun.comparisons], ["error", "VALIDATION_ERROR", 0]);
  assert.equal(after.comparisons, 2, "revalidations are not metered");
  assert.deepEqual(log.body.config.thresholds, { reject: 0.28, pass: 0.42 });
  assert.equal(log.body.config.maxCandidates, 10);

  // base64 over HTTP: a 3MB body passes the parser (the global one stops at 1MB) and reaches image validation
  const junk = Buffer.alloc(3 * 1024 * 1024, 7).toString("base64");
  const big = await post("/v1/face-compare", secret.key).send({ image1Base64: junk, image2Url: URL2 });
  assert.deepEqual([big.status, big.body.error.message], [400, "image1Base64: unsupported image format (jpeg/png/webp only)"]);
  const huge = await post("/v1/face-compare", secret.key).send({ image1Base64: "A".repeat(13 * 1024 * 1024), image2Url: URL2 });
  assert.deepEqual([huge.status, huge.body.error.message], [400, "Request payload too large"]);
  const rows = await db.auditLog.findMany({});
  const sentB64 = rows.filter(a => a.metadata?.request?.image1Base64);
  assert.equal(sentB64.length, 1);
  assert.deepEqual([sentB64[0].metadata.request.image1Base64.bytes, sentB64[0].metadata.field], [3 * 1024 * 1024, null]);
  assert.ok(!JSON.stringify(rows).includes(junk.slice(0, 64)), "no image data in the audit log");
  // nothing was kept, so there is nothing to run again; refused before a rerun row is written
  const again = await act(admin, String(sentB64[0].id), "revalidate");
  assert.deepEqual([again.status, /sent an image as base64/.test(again.body.error.message)], [400, true]);
  assert.equal((await db.auditLog.findMany({})).filter(a => a.action === "face_compare.revalidated").length, rows.filter(a => a.action === "face_compare.revalidated").length);
});

test("usageSummary counts face compares, including months with no sessions", async (t) => {
  const db = createMockDb();
  setDb(db);
  t.after(() => setDb(null));
  const tenant = await db.tenant.create({ data: { tenantUid: "tnt_use", companyName: "U", status: "active" } });
  const elsewhere = await db.tenant.create({ data: { tenantUid: "tnt_use2", companyName: "U2", status: "active" } });
  const req = { tenant };
  tenantScope(req, {}, () => {});
  const row = (tenantId, comparisons) => db.auditLog.create({ data: { tenantId, actorType: "api", action: "face_compare.performed", metadata: { comparisons }, createdAt: new Date() } });
  await row(tenant.id, 1);
  await row(tenant.id, 4);  // one batch call
  await row(tenant.id, 0);  // no_face: nothing was compared
  await row(elsewhere.id, 9);
  const rows = await require("../src/services/reportService").usageSummary(req.scopedDb, { months: 1 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].faceCompares, 5);
  assert.equal(rows[0].total, 0);
});

// ---- SDK contract: the published server client against the real app ----

test("SDK server client speaks the API's real contract (auth, errors, limits)", async (t) => {
  const { createServerClient } = require("../../frontend/sdk/core/server");
  const db = createMockDb();
  setDb(db);
  const tenant = await db.tenant.create({ data: { tenantUid: "tnt_sdk", companyName: "SDK", status: "active" } });
  const secret = await issueKey(tenant.id, "secret", false);
  const server = require("../src/app").listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  t.after(() => { server.close(); setDb(null); });
  const baseUrl = `http://localhost:${server.address().port}`;
  const sdk = createServerClient({ secretKey: secret.key, baseUrl });

  // a key the API does not know: the SDK accepts its shape, the API refuses it
  const stranger = createServerClient({ secretKey: "vp_sec_test_00000000000000000000000000000000", baseUrl });
  await assert.rejects(stranger.compareFaces({ image1Url: URL1, image2Url: URL2 }), (e) => e.http === 401 && e.code === "INVALID_API_KEY");

  // server-side URL guard reached through the SDK, with the API's own message
  await assert.rejects(sdk.compareFaces({ image1Url: "https://169.254.169.254/latest/meta-data/", image2Url: URL2 }),
    (e) => e.code === "VALIDATION_ERROR" && e.http === 400 && e.message === "image1Url: must be a public host" && typeof e.correlationId === "string");
  await assert.rejects(sdk.compareFacesBatch({ imageUrl: "https://localhost/a.jpg", candidateUrls: [URL2] }),
    (e) => e.code === "VALIDATION_ERROR" && e.message === "imageUrl: must be a public host");
  // session reference: an unknown session is the API's 404
  await assert.rejects(sdk.compareFaces({ image1Url: "https://127.0.0.1/a.jpg", sessionId: "vps_unknown" }), (e) => e.http === 400 || e.http === 404);

  // the SDK's candidate limit matches the server's
  assert.equal(require("../../frontend/sdk/core/server").MAX_CANDIDATES, require("../src/services/faceCompareService").MAX_CANDIDATES);

  // rate limit: the 6th batch call in a minute is RATE_LIMITED with Retry-After surfaced
  let limited = null;
  for (let i = 0; i < 6 && !limited; i++) {
    await sdk.compareFacesBatch({ imageUrl: "https://localhost/a.jpg", candidateUrls: [URL2] }).catch((e) => { if (e.code === "RATE_LIMITED") limited = e; });
  }
  assert.ok(limited, "rate limited");
  assert.deepEqual([limited.http, limited.retryAfterSeconds], [429, 60]);
});
