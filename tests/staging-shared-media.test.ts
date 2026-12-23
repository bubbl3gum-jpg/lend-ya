import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import http, { type IncomingMessage, type RequestListener, type RequestOptions } from "node:http";
import https from "node:https";
import { buffer } from "node:stream/consumers";
import test, { type TestContext } from "node:test";
import { stagingIngress } from "../scripts/staging-ingress";

const preview = "https://lendya-eugene-staging.up.railway.app";
const primary = "https://lendya-staging.up.railway.app";
const password = randomBytes(32).toString("base64url");
const authorization = "Basic " + Buffer.from("tester:" + password).toString("base64");
const session = "p2p_session=" + randomBytes(32).toString("base64url");
const photo = `/api/listing-media/${randomUUID()}.jpg`;
const video = `/uploads/listings/${randomUUID()}.mp4`;
const multipart = { "content-type": "multipart/form-data; boundary=boundary" };
const upload = Buffer.concat([
  Buffer.from('--boundary\r\nContent-Disposition: form-data; name="photos"; filename="a.jpg"\r\nContent-Type: image/jpeg\r\n\r\n'),
  Buffer.from([255, 216, 0, 255, 217]), Buffer.from("\r\n--boundary--\r\n"),
]);

async function listen(t: TestContext, handler: RequestListener) {
  const server = http.createServer(handler);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.close(); });
  const addr = server.address();
  assert(addr && typeof addr === "object");
  return addr.port;
}

async function fixture(t: TestContext, reply: RequestListener, origin = preview) {
  const remote: { method?: string; path?: string; headers: http.IncomingHttpHeaders; body: Buffer }[] = [];
  const local: IncomingMessage[] = [];
  const upstreamPort = await listen(t, async (req, res) => {
    remote.push({ method: req.method, path: req.url, headers: req.headers, body: await buffer(req) });
    reply(req, res);
  });
  // Keep real streams on both sides of the ingress, replacing only the TLS transport.
  t.mock.method(https, "request", (url: URL, opts: RequestOptions, callback: (res: IncomingMessage) => void) => {
    assert.equal(url.origin, primary);
    return http.request({ hostname: "127.0.0.1", port: upstreamPort, path: url.pathname + url.search,
      headers: opts.headers, method: opts.method }, callback);
  });
  const port = await listen(t, stagingIngress(async (req, res) => {
    local.push(req);
    req.resume();
    res.writeHead(200).end("local");
  }, {
    STAGING_ORIGIN: origin, STAGING_ACCESS_PASSWORD: password, LENDYA_STAGING: "1",
    NODE_ENV: "production", RAILWAY_SERVICE_NAME: origin === preview ? "lendya-eugene" : "lendya",
  }));
  async function send(path: string, method = "GET", extra = {}, body?: Buffer) {
    const headers = { host: new URL(origin).host, "x-forwarded-proto": "https", authorization, origin,
      cookie: "theme=dark; " + session + "; unrelated=fixture", "x-custom": "private",
      "x-forwarded-for": "192.0.2.1", ...extra };
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = http.request({ hostname: "127.0.0.1", port, path, method, headers,
        signal: AbortSignal.timeout(5000) }, resolve).on("error", reject);
      req.end(body);
    });
    return { status: res.statusCode, headers: res.headers, body: (await buffer(res)).toString() };
  }
  return { send, local, remote };
}

test("the invitation, host and origin gates run before sharing any media", async t => {
  const { send, local, remote } = await fixture(t, (_, res) => res.end());
  assert.equal((await send(photo, "GET", { authorization: "Basic invalid" })).status, 401);
  assert.equal((await send(photo, "GET", { host: "elsewhere.test" })).status, 403);
  for (const bad of [{ origin: primary }, { "sec-fetch-site": "cross-site" }]) {
    assert.equal((await send("/api/listings", "POST", { ...multipart, ...bad }, upload)).status, 403);
  }
  assert.equal(remote.length + local.length, 0);
});

test("photo reads and legacy video ranges preserve status and media headers", async t => {
  const { send, local, remote } = await fixture(t, (req, res) => {
    if (req.headers.range === "bytes=3-") {
      res.writeHead(416, { "content-range": "bytes */3" }).end();
    } else if (req.headers.range) {
      res.writeHead(206, { "content-type": "video/mp4", "accept-ranges": "bytes",
        "content-range": "bytes 1-2/3", "content-length": "2" }).end("bc");
    } else res.writeHead(200, { "content-type": "image/jpeg", "content-length": "3" }).end("abc");
  });
  assert.equal((await send(photo)).body, "abc");
  const head = await send(photo, "HEAD");
  assert.equal(head.body, "");
  assert.equal(head.headers["content-length"], "3");
  const range = await send(video, "GET", { range: "bytes=1-2", "if-range": '"fixture"' });
  assert.equal(range.status, 206);
  assert.equal(range.body, "bc");
  assert.equal(range.headers["content-range"], "bytes 1-2/3");
  assert.equal(range.headers["accept-ranges"], "bytes");
  assert.equal(range.headers["content-type"], "video/mp4");
  assert.equal(range.headers["cache-control"], "private, no-store");
  assert.deepEqual(remote.map(r => r.method), ["GET", "HEAD", "GET"]);
  assert.equal(remote[0].path, photo);
  assert.equal(remote[0].headers.cookie, session);
  assert.equal(remote[0].headers.authorization, authorization);
  assert.equal(remote[2].path, video.replace("/uploads/listings/", "/api/listing-media/"));
  assert.equal(remote[2].headers.range, "bytes=1-2");
  assert.equal(remote[2].headers["if-range"], '"fixture"');
  const invalidRange = await send(video, "GET", { range: "bytes=3-" });
  assert.equal(invalidRange.status, 416);
  assert.equal(invalidRange.headers["content-range"], "bytes */3");
  assert.equal(local.length, 0);
});

test("a missing shared photo falls back to the normal local permission checks", async t => {
  const { send, local, remote } = await fixture(t, (_, res) => res.writeHead(404).end());
  assert.equal((await send(photo)).body, "local");
  assert.equal(remote.length, 1);
  assert.equal(local[0].url, photo);
  assert.ok(local[0].headers.cookie?.includes(session));
  assert.equal(local[0].headers.authorization, undefined);
});

test("multipart create and edit transmit only the session and required headers with unchanged bytes", async t => {
  const { send, local, remote } = await fixture(t, (_, res) => res.writeHead(201, { "content-type": "application/json" }).end("{}"));
  for (const [method, path] of [["POST", "/api/listings"], ["PATCH", "/api/listings/7"]]) {
    const result = await send(path, method, multipart, upload);
    assert.equal(result.status, 201);
    assert.equal(result.body, "{}");
    const received = remote.at(-1)!;
    assert.equal(received.path, path);
    assert.equal(received.method, method);
    assert.deepEqual(received.body, upload);
    assert.equal(received.headers.authorization, authorization);
    assert.equal(received.headers.cookie, session);
    assert.equal(received.headers.origin, primary);
    assert.equal(received.headers["content-type"], multipart["content-type"]);
    assert.equal(received.headers["x-custom"], undefined);
    assert.equal(received.headers["x-forwarded-for"], undefined);
  }
  assert.equal(remote.length, 2);
  assert.equal(local.length, 0);
});

test("upload redirects and dropped connections cannot replay a write or save it locally", async t => {
  let mode = "redirect";
  const { send, local, remote } = await fixture(t, (_, res) => {
    if (mode === "disconnect") res.destroy();
    else if (mode === "challenge") res.writeHead(401, { "www-authenticate": "Basic" }).end();
    else if (mode === "missing") res.writeHead(404).end();
    else res.writeHead(307, { location: primary + "/api/listings" }).end();
  });
  const save = () => send("/api/listings/7", "PATCH", multipart, upload);
  const redirect = await save();
  assert.equal(redirect.status, 502);
  assert.equal(redirect.headers.location, undefined);
  mode = "disconnect";
  assert.equal((await save()).status, 502);
  mode = "challenge";
  const challenge = await save();
  assert.equal(challenge.status, 502);
  assert.equal(challenge.headers["www-authenticate"], undefined);
  mode = "missing";
  assert.equal((await save()).status, 404);
  assert.equal(remote.length, 4);
  assert.equal(local.length, 0);
});

test("JSON listing edits, authentication and private booking evidence stay on the preview", async t => {
  const { send, remote } = await fixture(t, (_, res) => res.end());
  assert.equal((await send("/api/listings/7", "PATCH", { "content-type": "application/json" }, Buffer.from("{}"))).body, "local");
  assert.equal((await send("/api/auth/login", "POST")).body, "local");
  assert.equal((await send("/api/bookings/7/evidence/" + randomUUID())).body, "local");
  assert.equal(remote.length, 0);
});

test("the primary service still handles its own reads and uploads", async t => {
  const { send, remote } = await fixture(t, (_, res) => res.end(), primary);
  assert.equal((await send(photo)).body, "local");
  assert.equal((await send("/api/listings", "POST", multipart, upload)).body, "local");
  assert.equal(remote.length, 0);
});

test("private media stays restricted and response cookies are never copied", async t => {
  const { send, remote } = await fixture(t, (req, res) => {
    res.setHeader("set-cookie", "unrelated=upstream");
    if (req.headers.cookie !== session) res.writeHead(403).end();
    else res.writeHead(200, { "content-type": "image/jpeg" }).end("allowed");
  });
  const denied = await send(photo, "GET", { cookie: "theme=dark" });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers["set-cookie"], undefined);
  assert.equal(remote[0].headers.cookie, undefined);
  const allowed = await send(photo + "?size=large");
  assert.equal(allowed.body, "allowed");
  assert.equal(allowed.headers["set-cookie"], undefined);
  assert.equal(remote[1].path, photo);
});

test("only canonical listing paths go to shared storage", async t => {
  const { send, remote } = await fixture(t, (_, res) => res.end());
  for (const url of [photo + "/other", "/api/listing-media/../login", photo + "%2fmore"]) {
    assert.equal((await send(url)).body, "local");
  }
  assert.equal((await send("/api/listings/7/report", "POST", multipart, upload)).body, "local");
  assert.equal(remote.length, 0);
});
