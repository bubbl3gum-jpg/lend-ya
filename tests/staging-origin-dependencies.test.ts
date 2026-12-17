import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { IncomingMessage, ServerResponse } from "node:http";
import https from "node:https";
import { createRequire } from "node:module";
import { Socket } from "node:net";
import path from "node:path";
import test from "node:test";
import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { renderToStaticMarkup } from "react-dom/server";
import { recoveryAccountEligible } from "../lib/password-account";
import { primaryStagingOrigin, stagingOrigin } from "../lib/staging-config";
import { stagingIngress } from "../scripts/staging-ingress";

const preview = "https://lendya-eugene-staging.up.railway.app";
const primary = "https://lendya-staging.up.railway.app";
const eugene: NodeJS.ProcessEnv = {
  NODE_ENV: "production", LENDYA_STAGING: "1", RAILWAY_SERVICE_NAME: "lendya-eugene", STAGING_ORIGIN: preview,
};
const original: NodeJS.ProcessEnv = { ...eugene, RAILWAY_SERVICE_NAME: "lendya", STAGING_ORIGIN: primary };

test("only the designated preview sends forgot-password to the primary form, exactly once", async t => {
  // Run the actual page and Next redirect. Supply only the request boundary and
  // skip the shell's stylesheet, which normally loads through the Next bundler.
  const load = createRequire(path.join(process.cwd(), "package.json"));
  const server = load("next/server") as typeof import("next/server");
  t.mock.method(server, "connection", async () => {});
  const css = load.extensions[".css"];
  load.extensions[".css"] = () => {};
  const previous = process.env;
  t.after(() => {
    process.env = previous;
    if (css) load.extensions[".css"] = css;
    else delete load.extensions[".css"];
  });
  const { default: page } = load("./app/forgot-password/page.tsx") as typeof import("../app/forgot-password/page");
  const outbound = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected fetch"));
  process.env = { ...eugene, RECOVERY_EMAIL_MODE: "disabled" };
  assert.equal(stagingOrigin(), preview);
  assert.equal(primaryStagingOrigin(), primary);
  await assert.rejects(page(), (error: unknown) =>
    isRedirectError(error) && getURLFromRedirectError(error) === primary + "/forgot-password");

  // The web process renders the primary form without worker credentials.
  process.env = {
    ...original, RECOVERY_EMAIL_MODE: "gmail-api", RECOVERY_EMAIL_FROM: "synthetic.fixture@gmail.com",
    RECOVERY_APP_ORIGIN: primary, RECOVERY_TRUSTED_IP_HEADER: "x-real-ip",
    RECOVERY_EMAIL_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  };
  assert.equal(primaryStagingOrigin(), null);
  assert.match(renderToStaticMarkup(await page()), /id="recovery-email"/);

  for (const env of [
    { ...original, RAILWAY_SERVICE_NAME: "lendya-eugene" },
    { ...eugene, RAILWAY_SERVICE_NAME: "lendya" },
    { ...eugene, STAGING_ORIGIN: "https://other-staging.up.railway.app" },
    { ...eugene, STAGING_ORIGIN: preview + ".example.test" },
    { ...eugene, NODE_ENV: "development" as const },
    { ...eugene, LENDYA_STAGING: "0" },
    { NODE_ENV: "development" as const, STAGING_ORIGIN: "http://127.0.0.1:3000" },
  ]) {
    process.env = { ...env, RECOVERY_EMAIL_MODE: "disabled" };
    assert.equal(primaryStagingOrigin(), null);
    assert.match(renderToStaticMarkup(await page()), /Password reset email is unavailable/);
  }
  assert.equal(outbound.mock.callCount(), 0);
});

test("recovery never grants access to an administrator, staff member or reviewer", async () => {
  const member = { role: "USER", staffAssociation: null, chatReviewer: null };
  for (const user of [member, { ...member, role: "ADMIN" }, { ...member, staffAssociation: { id: 1 } },
    { ...member, chatReviewer: { userId: 1 } }, null]) {
    const db = { user: { findUnique: async () => user } } as unknown as Parameters<typeof recoveryAccountEligible>[0];
    assert.equal(await recoveryAccountEligible(db, 1), user === member);
  }
});

test("session and role-sensitive requests never cross staging origins", async t => {
  const password = randomBytes(32).toString("base64url");
  const authorization = "Basic " + Buffer.from("tester:" + password).toString("base64");
  const outbound = t.mock.method(https, "request", () => assert.fail("Unexpected forwarding"));
  for (const site of [eugene, original]) {
    const origin = stagingOrigin(site)!;
    const host = new URL(origin).host;
    const paths = ["/login", "/dashboard", "/admin", "/admin/wallet", "/reset-password",
      "/api/auth/forgot-password", "/api/auth/reset-password", "/api/account/photo-onboarding"];
    const local: string[] = [];
    const gate = stagingIngress(async req => {
      assert.equal(req.headers.host, host);
      assert.equal(req.headers.cookie, "p2p_session=synthetic");
      assert.equal(req.headers.authorization, undefined);
      local.push(req.url!);
    }, { ...site, STAGING_ACCESS_PASSWORD: password });
    for (const url of paths) {
      const req = new IncomingMessage(new Socket());
      req.method = url.startsWith("/api/") ? "POST" : "GET";
      req.url = url;
      req.headers = { host, authorization, origin, "x-forwarded-proto": "https", cookie: "p2p_session=synthetic" };
      await gate(req, new ServerResponse(req));
      req.destroy();
    }
    assert.deepEqual(local, paths);
  }
  assert.equal(outbound.mock.callCount(), 0);
});
