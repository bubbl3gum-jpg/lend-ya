import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { attendanceReviewAt, recoveryWindow, GRACE_MINUTES, NO_SHOW_POINTS, REWARD_POINTS, scoreHistory } from "../lib/trust/policy";
import { normalizeRegistrationPhone, registrationPhoneEnabled, signupContact } from "../lib/identity/registration-phone";
import { setupBinding } from "../scripts/staging-database";
import { stagingDatabaseBinding, stagingRole } from "../lib/staging-workspace";

function credential() { return randomBytes(32).toString("hex"); }
function fixture(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "production", LENDYA_STAGING: "1", STAGING_ORIGIN: "https://fixture.up.railway.app",
    RAILWAY_PROJECT_ID: randomUUID(), RAILWAY_ENVIRONMENT_ID: randomUUID(),
    STAGING_OWNER_DATABASE_URL: `postgresql://postgres:${credential()}@db.railway.internal:5432/hustlen_test_railway_staging`,
    DATABASE_URL: `postgresql://${stagingRole}:${credential()}@db.railway.internal:5432/hustlen_test_railway_staging`,
  };
}

test("staging setup validates its private owner, app, project and environment bindings", () => {
  const env = fixture();
  const { marker, app, owner } = setupBinding(env);
  assert.equal(app.host, owner.host);
  assert.notEqual(marker, setupBinding({ ...env, RAILWAY_ENVIRONMENT_ID: randomUUID() }).marker);
  assert.notEqual(marker, setupBinding({ ...env, RAILWAY_PROJECT_ID: randomUUID() }).marker);
  for (const mutation of [
    { NODE_ENV: "development" as const }, { LENDYA_STAGING: "" }, { STAGING_ORIGIN: "https://test.example.org" },
    { RAILWAY_PROJECT_ID: "arbitrary" }, { RAILWAY_ENVIRONMENT_ID: "" }, { MRT_TEST_RUN_ID: "local" },
    { PROFESSOR_DEMO_ORIGIN: "http://localhost" }, { FOUNDER_DECISION_DATABASE_URL: "unrelated" },
    { DATABASE_URL: owner.href }, { DATABASE_URL: app.href.replace("db.railway.internal", "127.0.0.1") },
    { DATABASE_URL: app.href.replace("railway.internal", "railway.internal.other") },
    { DATABASE_URL: app.href + "?host=localhost" }, { DATABASE_URL: app.href.replace("/hustlen_test_railway_staging", "/production") },
    { DATABASE_URL: app.href.replace(app.password, "short") },
  ]) {
    assert.equal(stagingDatabaseBinding({ ...env, ...mutation }), null);
  }
  for (const invalid of ["", app.href, owner.href + "?options=untrusted",
    owner.href.replace(owner.password, app.password), owner.href.replace("db.", "other.")]) {
    assert.throws(() => setupBinding({ ...env, STAGING_OWNER_DATABASE_URL: invalid }));
  }
});

test("return decisions wait a day from the due time and the fee clock starts at confirmation", () => {
  const due = Date.parse("2026-12-14T22:25:00+08:00");
  assert.equal(attendanceReviewAt("PICKUP", due), Date.parse("2026-12-14T22:55:00+08:00"));
  assert.equal(attendanceReviewAt("RETURN", due), Date.parse("2026-12-15T22:25:00+08:00"));
  const confirmation = new Date("2026-12-15T23:00:00+08:00");
  assert.equal(recoveryWindow(confirmation).graceEndsAt, "2026-12-16T15:00:00.000Z");
  assert.deepEqual(recoveryWindow(null), {});
});

test("trust starts at 80, counts only scored events and clips after each change", () => {
  assert.deepEqual([GRACE_MINUTES, REWARD_POINTS, NO_SHOW_POINTS], [30, 2, 10]);
  assert.deepEqual(scoreHistory(null, []), { base: 80, score: 80, rewarded: 0, misses: 0, ownerReturnMisses: 0 });
  assert.deepEqual(scoreHistory(null, [2, -10]), { base: 80, score: 72, rewarded: 1, misses: 1, ownerReturnMisses: 0 });
  assert.deepEqual(scoreHistory(null, [2, -7, -10]), { base: 80, score: 65, rewarded: 1, misses: 2, ownerReturnMisses: 1 });
  assert.equal(scoreHistory(110, []).score, 100);
  assert.equal(scoreHistory(-1, []).score, 0);
  assert.equal(scoreHistory(99, [2, 2, -10]).score, 90);
  assert.equal(scoreHistory(5, [-10, -10, 2]).score, 2);
  assert.equal(scoreHistory(null, Array(22).fill(2)).score, 100);
  assert.equal(scoreHistory(null, Array(10).fill(-10)).score, 0);
});

test("manual deductions do not create false no-shows, including matching point amounts", () => {
  assert.deepEqual(scoreHistory(null, [
    { stage: "DISPUTE", points: -7 }, { stage: "DISPUTE", points: -10 },
    { stage: "COMPLETE", points: 2 }, { stage: "RETURN", points: -7 },
  ]), { base: 80, score: 58, rewarded: 1, misses: 1, ownerReturnMisses: 1, disputePoints: 17 });
  assert.equal(scoreHistory(null, [{ stage: "DISPUTE", points: -100 }, { stage: "COMPLETE", points: 2 }]).score, 2);
});

test("staging signup normalizes test phones and requires the primary service and a valid key", () => {
  assert.equal(normalizeRegistrationPhone("0900-000-000"), "+886900000000");
  assert.equal(normalizeRegistrationPhone("+1 202 555 0142"), "+12025550142");
  for (const value of [null, 9012345678, {}, "", "555", "0900000000x", "1+23456789",
    "+0123456789", "+12025550142\n", "+1234567890123456"]) {
    assert.equal(normalizeRegistrationPhone(value), null);
  }
  const env: NodeJS.ProcessEnv = {
    ...fixture(), STAGING_OWNER_DATABASE_URL: undefined,
    STAGING_ORIGIN: "https://lendya-staging.up.railway.app",
    RAILWAY_PROJECT_ID: "a8c3d67d-3862-4a45-b0b7-19af6c7d498f",
    RAILWAY_ENVIRONMENT_ID: "40222e7d-7bc5-45a7-80f1-4652ded1149b",
    RAILWAY_SERVICE_ID: "3da417ce-89cb-4b21-b004-366c65c5adba",
    RECOVERY_EMAIL_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  };
  assert.equal(registrationPhoneEnabled(env), true);
  const origin = env.STAGING_ORIGIN!;
  const req = new Request(origin + "/api/auth/register", {
    method: "POST", headers: { origin, host: new URL(origin).host },
  });
  const phone = "+1 202 555 0142";
  const approved = { phone, phoneConsent: "private-test-v1" };
  for (const body of [{}, { phone }, { ...approved, phone: "" }, { ...approved, phone: "   " },
    { ...approved, phoneConsent: "unresolved-return-v1" }]) {
    const denied = signupContact(req, body, env);
    assert.ok("error" in denied && denied.status === 400);
  }
  assert.deepEqual(signupContact(req, approved, env), { phone: "+12025550142" });
  const unavailable = signupContact(req, approved, { ...env, RECOVERY_EMAIL_ENCRYPTION_KEY: "" });
  assert.ok("error" in unavailable && unavailable.status === 503);
  req.headers.set("origin", "https://wrong.example.test");
  const rejected = signupContact(req, approved, env);
  assert.ok("error" in rejected && rejected.status === 403);
  assert.deepEqual(signupContact(req, {}, { NODE_ENV: "development" }), {});
  for (const change of [
    { RAILWAY_SERVICE_ID: randomUUID() }, { LENDYA_STAGING: "0" }, { NODE_ENV: "development" },
    { RECOVERY_EMAIL_ENCRYPTION_KEY: "" }, { RECOVERY_EMAIL_ENCRYPTION_KEY: "wrong" },
    { STAGING_OWNER_DATABASE_URL: "present" }, { PROFESSOR_DEMO_ORIGIN: "http://127.0.0.1:3000" },
  ] as Partial<NodeJS.ProcessEnv>[]) {
    assert.equal(registrationPhoneEnabled({ ...env, ...change }), false);
  }
});
