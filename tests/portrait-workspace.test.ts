import assert from "node:assert/strict";
import test from "node:test";
import { portraitPracticeAvailable } from "../lib/identity/portrait-workspace";

const runId = "123456789abcdef012345678";
const name = `hustlen_test_professor_${runId}`;
const role = `professor_app_${runId}`;
const url = `postgres://${role}@127.0.0.1:55433/${name}`;
const actor = { role: "USER", accountStatus: "ACTIVE" };
const env: NodeJS.ProcessEnv = {
  NODE_ENV: "development", HUSTLEN_PORTRAIT_PRACTICE: "owned-sample-card",
  MRT_TEST_RUN_ID: runId, DATABASE_URL: url, MRT_TEST_DATABASE_URL: url,
};
const row = { name, role, dbMarker: `hustlen-mrt-test:${runId}`, roleMarker: `manual-professor-${runId}` };
type GateDatabase = Parameters<typeof portraitPracticeAvailable>[1];
function query(result: unknown): GateDatabase {
  return { $queryRaw: async () => result } as unknown as GateDatabase;
}

test("the portrait exercise requires the active ordinary session and the matching owned professor runtime", async () => {
  assert.equal(await portraitPracticeAvailable(actor, query([row]), env), true);
  for (const mismatch of [{ name: "other" }, { role: "postgres" }, { dbMarker: null }, { roleMarker: "" }]) {
    assert.equal(await portraitPracticeAvailable(actor, query([{ ...row, ...mismatch }]), env), false);
  }
  assert.equal(await portraitPracticeAvailable(actor, query([]), env), false);
});

test("unowned targets, other roles and production never reach the database check", async () => {
  let calls = 0;
  const database = { $queryRaw: async () => { calls++; return [row]; } } as unknown as GateDatabase;
  for (const changed of [
    { NODE_ENV: "production" }, { HUSTLEN_PORTRAIT_PRACTICE: "" }, { MRT_TEST_RUN_ID: "other" },
    { DATABASE_URL: url, MRT_TEST_DATABASE_URL: undefined }, { PGHOST: "elsewhere" },
    ...[url.replace("127.0.0.1", "example.test"), url.replace(name, "hustlen_test_panel_1234"), url.replace(role, "postgres")]
      .map(target => ({ DATABASE_URL: target, MRT_TEST_DATABASE_URL: target })),
  ] as Partial<NodeJS.ProcessEnv>[]) {
    assert.equal(await portraitPracticeAvailable(actor, database, { ...env, ...changed }), false);
  }
  for (const other of [{ ...actor, accountStatus: "SUSPENDED" }, { ...actor, role: "ADMIN" }]) {
    assert.equal(await portraitPracticeAvailable(other, database, env), false);
  }
  assert.equal(calls, 0);
});
