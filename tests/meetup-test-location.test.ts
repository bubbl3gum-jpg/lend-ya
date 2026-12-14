import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createTestCentre,
  currentTestCentre,
  revokeTestCentre,
  retireTestCentre,
  TEST_LOCATION_TTL,
  testLocationEnvironment,
  testLocationParticipant,
  testChecksMatch,
} from "../lib/meetup/test-location";
import { evaluateLocation, stationCoordinates } from "../lib/meetup/location";
import { stagingLocationOrigin, stagingLocationRequest, verifiedLocationWorkspace } from "../lib/meetup/managed-location";
import { ownsProfessorWorkspace } from "../lib/professor-workspace";
import { createRequire } from "node:module";
import path from "node:path";

test("committed cleanup retires only the generation used by the receipt", () => {
  const first = createTestCentre(917, 1, 22, 121);
  const next = createTestCentre(917, 1, 22, 121);
  try {
    retireTestCentre(917, first.generation);
    assert.equal(currentTestCentre(917), next);
    retireTestCentre(917, next.generation);
    assert.equal(currentTestCentre(917), undefined);
  } finally {
    revokeTestCentre(917);
  }
});

test("separate route-module copies share a centre only within the same process and test binding", () => {
  const load = createRequire(path.join(process.cwd(), "package.json"));
  const filename = load.resolve("./lib/meetup/test-location.ts");
  const original = load.cache[filename];
  const oldRun = process.env.MRT_TEST_RUN_ID;
  const centre = createTestCentre(982, 1, 22.1, 121.1);
  try {
    delete load.cache[filename];
    const separate = load(filename) as typeof import("../lib/meetup/test-location");
    assert.equal(separate.currentTestCentre(982)?.generation, centre.generation);
    separate.revokeTestCentre(982);
    assert.equal(currentTestCentre(982), undefined);
    createTestCentre(982, 1, 22.1, 121.1);
    process.env.MRT_TEST_RUN_ID = oldRun === "f".repeat(24) ? "e".repeat(24) : "f".repeat(24);
    assert.equal(separate.currentTestCentre(982), undefined);
    if (oldRun === undefined) delete process.env.MRT_TEST_RUN_ID;
    else process.env.MRT_TEST_RUN_ID = oldRun;
    assert.equal(currentTestCentre(982), undefined, "Changing back must not resurrect an old scope");
  } finally {
    if (oldRun === undefined) delete process.env.MRT_TEST_RUN_ID;
    else process.env.MRT_TEST_RUN_ID = oldRun;
    revokeTestCentre(982);
    if (original) load.cache[filename] = original;
    else delete load.cache[filename];
  }
});

test("temporary mode fails closed outside an explicitly designated local disposable dev database", () => {
  const url = "postgresql://demo:demo@localhost:55433/hustlen_test_local";
  const env = {
    NODE_ENV: "development",
    MEETUP_TEST_LOCATION_ENABLED: "true",
    DATABASE_URL: url,
    MRT_TEST_DATABASE_URL: url,
    MRT_TEST_RUN_ID: "a".repeat(24),
  };
  assert.equal(testLocationEnvironment(env), true);
  for (const query of ["host=remote.invalid", "database=production", "options=-c%20search_path%3Dprivate", "schema=private"]) {
    assert.equal(testLocationEnvironment({ ...env, DATABASE_URL: url + "?" + query, MRT_TEST_DATABASE_URL: url + "?" + query }), false);
  }
  assert.equal(testLocationEnvironment({ ...env, PGHOST: "remote.invalid" }), false);
  for (const patch of [
    { NODE_ENV: "production" },
    { NODE_ENV: "test" },
    { MEETUP_TEST_LOCATION_ENABLED: undefined },
    { MRT_TEST_RUN_ID: "wrong" },
    { MRT_TEST_DATABASE_URL: undefined },
    {
      DATABASE_URL: url.replace("hustlen_test_local", "production"),
      MRT_TEST_DATABASE_URL: url.replace("hustlen_test_local", "production"),
    },
    {
      DATABASE_URL: url.replace("localhost", "db.example.com"),
      MRT_TEST_DATABASE_URL: url.replace("localhost", "db.example.com"),
    },
  ])
    assert.equal(testLocationEnvironment({ ...env, ...patch }), false);
});
test("one-booking centre requires separate acknowledgements, expires after exactly one hour and is revocable", () => {
  const c = createTestCentre(913, 1, 22.1, 121.1);
  try {
    assert.equal(c.generation.length, 32);
    assert.deepEqual([...c.acknowledgements], [1]);
    assert.equal(currentTestCentre(914), undefined);
    assert.equal(currentTestCentre(913, c.expiresAt - 1), c);
    assert.equal(currentTestCentre(913, c.expiresAt), undefined);
    assert.equal(TEST_LOCATION_TTL, 3600000);
    const next = createTestCentre(913, 2, 23.1, 122.1);
    assert.notEqual(next.generation, c.generation);
    assert.deepEqual([...next.acknowledgements], [2]);
    revokeTestCentre(913);
    assert.equal(currentTestCentre(913), undefined);
  } finally {
    revokeTestCentre(913);
  }
});
test("temporary centre uses existing distance, accuracy and freshness policy without mutating official coordinates", () => {
  const before = JSON.stringify(stationCoordinates);
  const centre = { latitude: 22.1, longitude: 121.1 };
  const sample = { ...centre, accuracy: 10, timestamp: Date.now() };
  assert.equal(
    evaluateLocation("taipei-main", sample, sample.timestamp, centre).outcome,
    "VERIFIED",
  );
  assert.equal(
    evaluateLocation(
      "taipei-main",
      { ...sample, accuracy: 1000 },
      sample.timestamp,
      centre,
    ).outcome,
    "INACCURATE",
  );
  assert.equal(
    evaluateLocation(
      "taipei-main",
      { ...sample, latitude: 24 },
      sample.timestamp,
      centre,
    ).outcome,
    "OUTSIDE",
  );
  assert.throws(() =>
    evaluateLocation(
      "taipei-main",
      { ...sample, timestamp: sample.timestamp - 120001 },
      sample.timestamp,
      centre,
    ),
  );
  assert.equal(JSON.stringify(stationCoordinates), before);
});
test("demo allowlist is explicit and does not accept empty or malformed IDs", () => {
  const old = process.env.MEETUP_TEST_LOCATION_USER_IDS;
  try {
    process.env.MEETUP_TEST_LOCATION_USER_IDS = "1, 2, 0, 3x";
    assert.equal(testLocationParticipant(1), true);
    assert.equal(testLocationParticipant(2), true);
    assert.equal(testLocationParticipant(0), false);
    assert.equal(testLocationParticipant(3), false);
  } finally {
    if (old === undefined) delete process.env.MEETUP_TEST_LOCATION_USER_IDS;
    else process.env.MEETUP_TEST_LOCATION_USER_IDS = old;
  }
});

test("QR test checks cannot authorize issuance or redemption after expiry, revocation or replacement", () => {
  const c = createTestCentre(981, 1, 0, 0);
  const check = {
    outcome: "UNAVAILABLE",
    reason: "TEST_LOCATION",
    policyVersion: c.generation,
  };
  try {
    assert.equal(testChecksMatch(c, [check, check], c.expiresAt - 1), true);
    assert.equal(testChecksMatch(c, [check, check], c.expiresAt), false);
    assert.equal(testChecksMatch(c, [check]), false);
    assert.equal(
      testChecksMatch(c, [check, { ...check, policyVersion: "different" }]),
      false,
    );
    assert.equal(
      testChecksMatch(c, [check, { ...check, outcome: "VERIFIED" }]),
      false,
    );
    revokeTestCentre(981);
    assert.equal(
      testChecksMatch(currentTestCentre(981), [check, check]),
      false,
    );
  } finally {
    revokeTestCentre(981);
  }
});

const staging = {
  NODE_ENV: "production",
  LENDYA_STAGING: "1",
  STAGING_DEVELOPER_MODE: "1",
  STAGING_ORIGIN: "https://private-test.up.railway.app",
} as const;

test("hosted Developer Mode requires the private HTTPS staging origin and its own opt-in", () => {
  assert.equal(stagingLocationOrigin(staging), staging.STAGING_ORIGIN);
  assert.equal(testLocationEnvironment(staging), false, "the disposable development path remains closed");
  for (const patch of [
    { NODE_ENV: "development" as const }, { LENDYA_STAGING: "" }, { STAGING_DEVELOPER_MODE: "" },
    { STAGING_ORIGIN: "https://ordinary.example" }, { STAGING_ORIGIN: "https://private-test.up.railway.app.evil.example" },
    { STAGING_ORIGIN: "http://private-test.up.railway.app" }, { STAGING_ORIGIN: staging.STAGING_ORIGIN + "/path" },
    { PROFESSOR_DEMO_ORIGIN: "http://127.0.0.1:4000" }, { MEETUP_TEST_LOCATION_ENABLED: "true" },
    { MRT_TEST_RUN_ID: "a".repeat(24) }, { MRT_TEST_DATABASE_URL: "local" },
  ]) assert.equal(stagingLocationOrigin({ ...staging, ...patch }), null);

  const origin = staging.STAGING_ORIGIN;
  const host = new URL(origin).host;
  const allowed = (headers: Record<string, string>, method = "POST") =>
    stagingLocationRequest(new Request("http://localhost/admin", { method, headers }), origin);
  assert.equal(allowed({ host }, "GET"), true);
  assert.equal(allowed({ host, origin, "sec-fetch-site": "same-origin" }), true);
  assert.equal(allowed({ host }), false);
  assert.equal(allowed({ host, origin: "https://other.up.railway.app" }), false);
  assert.equal(allowed({ host: "other.up.railway.app", "x-forwarded-host": host, origin }), false);
  assert.equal(allowed({ host, origin, "sec-fetch-site": "cross-site" }), false);
  assert.equal(allowed({ host, origin: "https://other.up.railway.app" }, "GET"), false);
});

test("staging mode consults the current restricted DB session every time and never grants professor ownership", async () => {
  const env = {
    ...staging,
    RAILWAY_PROJECT_ID: "00000000-0000-0000-0000-000000000001",
    RAILWAY_ENVIRONMENT_ID: "00000000-0000-0000-0000-000000000002",
    DATABASE_URL: "postgresql://lendya_staging_app:" + "a".repeat(32) + "@postgres.railway.internal:5432/hustlen_test_railway_staging",
    STAGING_OWNER_DATABASE_URL: "", TEST_DATABASE_URL: "", MRT_TEST_RUN_ID: "", MRT_TEST_DATABASE_URL: "",
    PROFESSOR_DEMO_ORIGIN: "", FOUNDER_DECISION_DATABASE_URL: "", MEETUP_TEST_LOCATION_ENABLED: "",
  };
  const saved = Object.keys(env).map(key => [key, process.env[key]] as const);
  let result: boolean | null = false;
  let accesses = 0;
  const db = { $queryRaw: async () => {
    accesses++;
    if (result === null) throw Error("verification unavailable");
    return [{ allowed: result }];
  } } as unknown as Parameters<typeof verifiedLocationWorkspace>[0];
  try {
    Object.assign(process.env, env);
    assert.equal(await verifiedLocationWorkspace(db), false);
    result = true;
    assert.equal(await verifiedLocationWorkspace(db), true);
    assert.equal(await ownsProfessorWorkspace(db), false);
    result = null;
    assert.equal(await verifiedLocationWorkspace(db), false);
    assert.equal(accesses, 3);
    process.env.STAGING_DEVELOPER_MODE = "0";
    assert.equal(await verifiedLocationWorkspace(db), false);
    assert.equal(accesses, 3);
  } finally {
    for (const [key, old] of saved) {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    }
  }
});
