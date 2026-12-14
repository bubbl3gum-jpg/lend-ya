import assert from "node:assert/strict";
import test from "node:test";
import { photoOnboardingOrigin, photoRequestAllowed, photoSessionStep, portraitAvailable } from "../lib/identity/portrait-workspace";

const runId = "123456789abcdef012345678";
const name = `hustlen_test_professor_${runId}`;
const role = `professor_app_${runId}`;
const url = `postgres://${role}@127.0.0.1:55433/${name}`;
const actor = { id: 42, role: "USER", accountStatus: "ACTIVE" };
const origin = "http://127.0.0.1:47629";
const env: NodeJS.ProcessEnv = {
  NODE_ENV: "development", PHOTO_ONBOARDING_ORIGIN: origin,
  HUSTLEN_PROFESSOR_ONBOARDING: "once", PROFESSOR_DEMO_ORIGIN: origin,
  MRT_TEST_RUN_ID: runId, DATABASE_URL: url, MRT_TEST_DATABASE_URL: url,
};
const row = { name, role, dbMarker: `hustlen-mrt-test:${runId}`, roleMarker: `manual-professor-${runId}` };
type GateDatabase = Parameters<typeof portraitAvailable>[1];
function query(result: unknown, ordinary = true): GateDatabase {
  return { $queryRaw: async () => result, user: { findFirst: async () => ordinary ? actor : null } } as unknown as GateDatabase;
}

test("professor camera onboarding needs an active ordinary session and an owned professor runtime", async () => {
  assert.equal(await portraitAvailable(actor, query([row]), env), true);
  for (const mismatch of [{ name: "other" }, { role: "postgres" }, { dbMarker: null }, { roleMarker: "" }]) {
    assert.equal(await portraitAvailable(actor, query([{ ...row, ...mismatch }]), env), false);
  }
  assert.equal(await portraitAvailable(actor, query([]), env), false);
  assert.equal(await portraitAvailable(actor, query([row], false), env), false);
});

test("an invalid professor configuration can never silently become an ordinary deployment", async () => {
  let calls = 0;
  const database = { $queryRaw: async () => { calls++; return [row]; } } as unknown as GateDatabase;
  for (const changed of [
    { NODE_ENV: "production" }, { PHOTO_ONBOARDING_ORIGIN: "" }, { MRT_TEST_RUN_ID: "other" },
    { PHOTO_ONBOARDING_ORIGIN: "https://app.example" }, { PROFESSOR_DEMO_ORIGIN: "" },
    { HUSTLEN_PROFESSOR_ONBOARDING: "" }, { DATABASE_URL: url, MRT_TEST_DATABASE_URL: undefined }, { PGHOST: "elsewhere" },
    ...[url.replace("127.0.0.1", "example.test"), url.replace(name, "hustlen_test_panel_1234"), url.replace(role, "postgres")]
      .map(target => ({ DATABASE_URL: target, MRT_TEST_DATABASE_URL: target })),
  ] as Partial<NodeJS.ProcessEnv>[]) {
    assert.equal(await portraitAvailable(actor, database, { ...env, ...changed }), false);
  }
  for (const other of [null, { ...actor, accountStatus: "SUSPENDED" }, { ...actor, role: "ADMIN" }]) {
    assert.equal(await portraitAvailable(other, database, env), false);
  }
  assert.equal(calls, 0);
});

test("regular HTTPS deployments can opt in to onboarding independently of account-page comparison", async () => {
  const ordinary: NodeJS.ProcessEnv = { NODE_ENV: "production" };
  assert.equal(await portraitAvailable(actor, query([]), ordinary), true);
  assert.equal(await portraitAvailable(actor, query([], false), ordinary), false);
  const enabled = (value: string) => photoOnboardingOrigin({ ...ordinary, PHOTO_ONBOARDING_ORIGIN: value });
  assert.equal(enabled("https://app.example"), "https://app.example");
  for (const invalid of ["", "bad-url", "https://app.example/path", "https://x@app.example", "http://app.example", origin])
    assert.equal(enabled(invalid), null);
  assert.equal(photoOnboardingOrigin({ NODE_ENV: "development", PHOTO_ONBOARDING_ORIGIN: origin }), origin);
});

test("photo receipts are same-origin and bound to the current user and session", () => {
  const headers = { Origin: origin, Host: new URL(origin).host, "Content-Type": "application/json" };
  const request = (overrides = {}, query = "") => new Request(origin + "/api/account/photo-onboarding" + query,
    { method: "POST", headers: { ...headers, ...overrides } });
  assert.equal(photoRequestAllowed(request(), origin), true);
  for (const invalid of [{ Origin: "" }, { Origin: "https://other.example" }, { Host: "other.example" },
    { "Content-Type": "text/plain" }, { "Sec-Fetch-Site": "cross-site" }])
    assert.equal(photoRequestAllowed(request(invalid), origin), false);
  assert.equal(photoRequestAllowed(request({}, "?userId=42"), origin), false);
  const step = photoSessionStep(42, "current");
  assert.match(step, /^[a-f0-9]{64}$/);
  assert.notEqual(step, photoSessionStep(42, "other"));
  assert.notEqual(step, photoSessionStep(43, "current"));
});
