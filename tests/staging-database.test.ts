import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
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
