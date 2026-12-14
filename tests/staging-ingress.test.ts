import { createServer, request } from "node:http";
import { randomBytes } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { stagingIngress } from "../scripts/staging-ingress";

test("private Railway gate protects every page, media path, static file and mutation", async (t) => {
  const password = randomBytes(32).toString("hex");
  const host = "test.up.railway.app", origin = "https://" + host;
  const env = { NODE_ENV: "production" as const, STAGING_ORIGIN: origin,
    STAGING_ACCESS_PASSWORD: password, LENDYA_STAGING: "1" };
  const handle = stagingIngress(async (req, res) => {
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers.cookie, "ordinary=fixture");
    res.writeHead(204).end();
  }, env);
  for (const mutation of [{ STAGING_ACCESS_PASSWORD: "" }, { STAGING_ORIGIN: "http://" + host },
    { STAGING_ORIGIN: origin + ".example.org" }, { LENDYA_STAGING: "" }, { NODE_ENV: "development" as const }])
    assert.throws(() => stagingIngress(handle, { ...env, ...mutation }));
  const server = createServer(handle);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.close(); });
  const address = server.address();
  assert(address && typeof address === "object");
  const port = address.port;
  const authorization = "Basic " + Buffer.from("tester:" + password).toString("base64");
  function check(path: string, expected: number, extra = {}, method = "GET") {
    return new Promise<void>((resolve, reject) => {
      request({ hostname: "127.0.0.1", port, path, method,
        headers: { host, "x-forwarded-proto": "https", cookie: "ordinary=fixture", ...extra },
      }, (response) => {
        response.resume();
        try {
          assert.equal(response.statusCode, expected, path);
          if (expected === 401) assert.match(response.headers["www-authenticate"] ?? "", /^Basic /);
          resolve();
        } catch (error) { reject(error); }
      }).on("error", reject).end();
    });
  }
  await check("/_staging/health", 200, { host: "healthcheck.railway.app" });
  await check("/", 403, { host: "healthcheck.railway.app" });
  for (const path of ["/", "/login", "/api/auth/me", "/uploads/listings/example.jpg", "/_next/static/test.js"]) {
    await check(path, 401);
    await check(path, 401, { authorization: "Basic invalid" });
    await check(path, 204, { authorization });
  }
  for (const bad of [{ host: "attacker.test" }, { "x-forwarded-host": "foreign.test" },
    { "x-forwarded-proto": "http" }]) await check("/", 403, { authorization, ...bad });
  await check("/api/auth/register", 403, { authorization }, "POST");
  await check("/api/auth/register", 403, { authorization, origin: "https://foreign.test" }, "POST");
  await check("/api/auth/register", 403, { authorization, origin, "sec-fetch-site": "cross-site" }, "POST");
  await check("/api/auth/register", 204, { authorization, origin }, "POST");
});
