import { createServer, request } from "node:http";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { knownStagingService, primaryStagingOrigin } from "../lib/staging-config";
import { stagingIngress } from "../scripts/staging-ingress";
import { configureStagingOnboarding } from "../scripts/staging-verify";
import { cameraAssetsReady, photoOnboardingOrigin } from "../lib/identity/portrait-workspace";

test("camera readiness checks both worker modules, both models and their browser runtime", async t => {
  const fixture = await mkdtemp(join(tmpdir(), "staging-camera-"));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const root = join(fixture, "public/practice-face");
  await mkdir(join(root, "assets"), { recursive: true });
  t.mock.method(process, "cwd", () => fixture);
  const files = ["worker.mjs", "model.mjs", "assets/detector.onnx", "assets/recognizer.onnx",
    "assets/ort.wasm.min.mjs", "assets/ort-wasm-simd-threaded.mjs", "assets/ort-wasm-simd-threaded.wasm"];
  // Digest verification of the actual models is performed by face:prepare.
  for (const file of files) await writeFile(join(root, file), "fixture");
  assert.equal(await cameraAssetsReady(), true);
  for (const file of files) {
    await rm(join(root, file));
    assert.equal(await cameraAssetsReady(), false, file);
    await writeFile(join(root, file), "fixture");
  }
  await writeFile(join(root, "worker.mjs"), "");
  assert.equal(await cameraAssetsReady(), false);
});

test("private Railway web enables first sign-in at its own HTTPS origin without a second setting", () => {
  const origin = "https://fixture.up.railway.app";
  const env: NodeJS.ProcessEnv = { NODE_ENV: "production", STAGING_ORIGIN: origin, LENDYA_STAGING: "1" };
  assert.equal(photoOnboardingOrigin(env), null);
  configureStagingOnboarding(env);
  assert.equal(photoOnboardingOrigin(env), origin);
  configureStagingOnboarding(env);
  for (const change of [
    { PHOTO_ONBOARDING_ORIGIN: "https://elsewhere.up.railway.app" }, { PHOTO_ONBOARDING_ORIGIN: "" },
    { HUSTLEN_PROFESSOR_ONBOARDING: "once" }, { LENDYA_STAGING: "0" },
    { STAGING_ORIGIN: "http://fixture.up.railway.app" }, { STAGING_ORIGIN: "https://other.example" },
  ]) assert.throws(() => configureStagingOnboarding({ ...env, ...change }));
});

test("both reviewed staging services require storage and only preview forwards to primary", () => {
  const primary: NodeJS.ProcessEnv = {
    NODE_ENV: "production", LENDYA_STAGING: "1", RAILWAY_SERVICE_NAME: "lendya",
    STAGING_ORIGIN: "https://lendya-staging.up.railway.app",
    RAILWAY_PROJECT_ID: "a8c3d67d-3862-4a45-b0b7-19af6c7d498f",
    RAILWAY_ENVIRONMENT_ID: "40222e7d-7bc5-45a7-80f1-4652ded1149b",
    RAILWAY_SERVICE_ID: "3da417ce-89cb-4b21-b004-366c65c5adba",
  };
  const preview = { ...primary, RAILWAY_SERVICE_NAME: "lendya-eugene",
    STAGING_ORIGIN: "https://lendya-eugene-staging.up.railway.app",
    RAILWAY_SERVICE_ID: "69ec5f9c-21cd-4ed8-baa2-0a0761fa738d" };
  for (const env of [primary, preview]) {
    assert.equal(knownStagingService(env), true);
    assert.throws(() => configureStagingOnboarding(env), /photo storage unavailable/);
    assert.equal(knownStagingService({ ...env, RAILWAY_PROJECT_ID: "unrelated" }), false);
  }
  assert.equal(primaryStagingOrigin(primary), null);
  assert.equal(primaryStagingOrigin(preview), primary.STAGING_ORIGIN);
  assert.equal(knownStagingService({ ...preview, RAILWAY_SERVICE_ID: primary.RAILWAY_SERVICE_ID }), false);
});

test("the secondary signup service cannot fall back to device-only onboarding if its photo key is missing", () => {
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "production", LENDYA_STAGING: "1", RAILWAY_SERVICE_NAME: "lendya-eugene",
    STAGING_ORIGIN: "https://lendya-eugene-staging.up.railway.app",
  };
  assert.throws(() => configureStagingOnboarding(env), /photo storage unavailable/);
  assert.equal(photoOnboardingOrigin(env), null);
  env.SIGNUP_PHOTO_KEY = randomBytes(32).toString("base64url");
  configureStagingOnboarding(env);
  assert.equal(photoOnboardingOrigin(env), env.STAGING_ORIGIN);
});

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
          assert.equal(response.headers["permissions-policy"], "camera=(self), geolocation=(self), microphone=()");
          if (expected === 401) assert.match(response.headers["www-authenticate"] ?? "", /^Basic /);
          resolve();
        } catch (error) { reject(error); }
      }).on("error", reject).end();
    });
  }
  await check("/_staging/health", 200, { host: "healthcheck.railway.app" });
  await check("/", 403, { host: "healthcheck.railway.app" });
  for (const path of ["/", "/login", "/api/auth/me", "/uploads/listings/example.jpg", "/_next/static/test.js",
    "/manifest.webmanifest", "/icons/hustlen-180.png", "/icons/hustlen-192.png",
    "/icons/hustlen-512.png", "/icons/hustlen-maskable.png", "/practice-face/worker.mjs", "/practice-face/assets/recognizer.onnx"]) {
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
  await check("/api/account/photo-onboarding", 403, { authorization, origin: "https://foreign.test" }, "POST");
  await check("/api/account/photo-onboarding", 204, { authorization, origin }, "POST");
});

test("mobile installation launches the marketplace with local, correctly sized icons", async () => {
  const manifest = JSON.parse(await readFile("public/manifest.webmanifest", "utf8"));
  assert.equal(manifest.name, "Hustlen’");
  assert.equal(manifest.short_name, manifest.name);
  assert.equal(manifest.display, "standalone");
  for (const key of ["id", "scope", "start_url"]) assert.equal(manifest[key], "/");

  const expected = [
    ["/icons/hustlen-192.png", 192, "any"],
    ["/icons/hustlen-512.png", 512, "any"],
    ["/icons/hustlen-maskable.png", 512, "maskable"],
  ] as const;
  assert.deepEqual(manifest.icons, expected.map(([src, size, purpose]) => ({
    src, sizes: size + "x" + size, type: "image/png", purpose,
  })));
  for (const [src, size] of [...expected, ["/icons/hustlen-180.png", 180] as const]) {
    const file = await readFile("public" + src);
    assert.equal(file.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(file.readUInt32BE(16), size);
    assert.equal(file.readUInt32BE(20), size);
  }
});
