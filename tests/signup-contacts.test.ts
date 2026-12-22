import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { advanceSignupContacts, signupContactsRequired, verifiedSignupContacts } from "../lib/identity/signup-contacts";
import { confirmSyntheticSignup } from "./support/signup-contacts";

function fixture() {
  const random = () => randomBytes(16).toString("hex");
  return { key: randomBytes(32), service: "VA" + random(), account: "AC" + random(),
    token: random(), origin: "http://127.0.0.1:4100" };
}

test("signup contacts stay optional without configuration and require both challenges when configured", async t => {
  const config = fixture();
  assert.equal(signupContactsRequired({ NODE_ENV: "development" }), false);
  assert.equal(signupContactsRequired({ NODE_ENV: "development", SIGNUP_CONTACT_MODE: "" }), true);
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { pair, proof } = await confirmSyntheticSignup(config);
  assert.equal(proof.includes(pair.email) || proof.includes(pair.phone), false);
  assert.equal(verifiedSignupContacts({ ...config, key: randomBytes(32) }, pair.email, pair.phone, proof), null);
  t.mock.method(Date, "now", () => now + 20 * 60_000);
  assert.equal(verifiedSignupContacts(config, pair.email, pair.phone, proof), null);
});

test("a provider response for another recipient or unavailable provider cannot advance signup", async () => {
  const config = fixture();
  const pair = { email: "user@example.test", phone: "+12025550148" };
  const start = (fake: typeof fetch) => advanceSignupContacts(config, pair, "start", null, null, fake);
  assert.equal(await start(async () => Response.json({
    account_sid: config.account, service_sid: config.service, sid: "VE" + randomBytes(16).toString("hex"),
    to: "other@example.test", channel: "email", status: "pending",
  })), null);
  await assert.rejects(start(async () => new Response(null, { status: 503 })), /Verification unavailable/);
});

test("registration preserves photo consent and rejects bypasses before a DB or provider call", () => {
  const routeCheck = spawnSync(process.execPath,
    ["--conditions=react-server", "--import", "tsx", "tests/support/signup-contact-routes.ts"], {
      env: {
        NODE_PATH: join(process.cwd(), "node_modules/next/dist/compiled"),
        NODE_ENV: "development", DATABASE_URL: "postgresql://127.0.0.1:1/hustlen_test_unconnected",
        PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, HOME: process.env.HOME,
      },
      encoding: "utf8", timeout: 30_000,
    });
  assert.equal(routeCheck.status, 0, routeCheck.stderr);
});
