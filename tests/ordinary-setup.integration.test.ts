import "dotenv/config";
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { test } from "node:test";
import { Client } from "pg";
import { testDatabaseUrl } from "./support/test-database";

const run = promisify(execFile);

// Deliberately separate from the automated-test marker system: this test must
// exercise an ordinary, unmarked database. It never adopts a supplied DB name.
test("ordinary unmarked development database supports repeatable db:setup", { timeout: 180000 }, async () => {
  const input = process.env.ORDINARY_SETUP_ADMIN_URL;
  assert.ok(input, "Explicit ORDINARY_SETUP_ADMIN_URL required (local /postgres maintenance database)");
  const adminUrl = new URL(input);
  assert.ok(["postgres:", "postgresql:"].includes(adminUrl.protocol));
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(adminUrl.hostname));
  assert.equal(adminUrl.pathname, "/postgres");
  assert.equal(adminUrl.hash, "");
  for (const [key, value] of adminUrl.searchParams) {
    assert.equal(key, "schema");
    assert.equal(value, "public");
  }
  assert.ok(adminUrl.searchParams.getAll("schema").length <= 1);
  for (const [key, value] of Object.entries(process.env)) {
    if (/^PG/i.test(key) && !["PGUSER", "PGPASSWORD"].includes(key)) assert.ok(!value, "PostgreSQL environment overrides refused");
  }
  assert.ok(!process.env.NODE_PG_FORCE_NATIVE);
  assert.equal(process.env.NODE_ENV === "production", false);
  const npmCli = process.env.npm_execpath;
  assert.ok(npmCli && path.isAbsolute(npmCli), "Run this test through npm run test:ordinary-setup");
  const name = `hustlen_devcheck_${randomBytes(12).toString("hex")}`;
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  // The existing destructive runner must continue to reject this ordinary name.
  assert.throws(() => testDatabaseUrl(url.toString(), process.env.DATABASE_URL));
  const admin = new Client({ connectionString: adminUrl.toString() });
  const db = new Client({ connectionString: url.toString() });
  // Reject driver/environment target overrides before connecting.
  for (const [client, expected] of [[admin, "postgres"], [db, name]] as const) {
    assert.equal(client.host, adminUrl.hostname.replace(/^\[|\]$/g, ""));
    assert.equal(client.port, Number(adminUrl.port || "5432"));
    assert.equal(client.database, expected);
  }
  let ownedOid: number | undefined;
  let connected = false;
  await admin.connect();
  const identity = async () => (await admin.query(
    "SELECT oid, shobj_description(oid,'pg_database') AS marker FROM pg_database WHERE datname=$1", [name],
  )).rows[0];
  const assertOwned = async () => {
    const row = await identity();
    assert.ok(ownedOid !== undefined && row?.oid === ownedOid, "Fresh database identity changed; refuse cleanup/use");
    assert.equal(row.marker, null, "Ordinary DB must never get an automated-test ownership comment");
  };
  try {
    assert.equal(await identity(), undefined);
    // CREATE without IF NOT EXISTS refuses collisions; cleanup authority is not
    // acquired until this exact operation succeeds and its OID is recorded.
    await admin.query(`CREATE DATABASE "${name}"`);
    ownedOid = (await identity()).oid;
    await assertOwned();
    await assert.rejects(admin.query(`CREATE DATABASE "${name}"`), { code: "42P04" });
    await db.connect();
    connected = true;
    assert.equal((await db.query("SELECT current_database() AS name")).rows[0].name, name);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'")).rows[0].n, 0);
    const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: url.toString(), NODE_ENV: "development" };
    // No feature flags, test identity, test location or copied test-runner binding.
    for (const key of Object.keys(env)) {
      if (key.startsWith("HUSTLEN_") || key.startsWith("MRT_TEST_") || key === "TEST_DATABASE_URL") delete env[key];
    }
    const setup = async () => {
      await assertOwned();
      try {
        await run(process.execPath, [npmCli, "run", "db:setup"], { env, timeout: 90000, maxBuffer: 4 * 1024 * 1024 });
      } catch {
        // Never render raw driver URLs, environment values or subprocess errors.
        const rows = (await db.query("SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL ORDER BY started_at")).rows;
        throw new Error(`db:setup failed on the fresh ordinary database; unresolved migrations: ${rows.map(r => r.migration_name).join(", ") || "none"}`);
      }
    };
    await setup();
    const ledger = (await db.query("SELECT migration_name,checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name")).rows;
    const names = (await readdir("prisma/migrations", { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name).sort();
    assert.deepEqual(ledger.map(r => r.migration_name), names);
    for (const row of ledger) assert.equal(row.checksum, createHash("sha256").update(await readFile(path.join("prisma/migrations", row.migration_name, "migration.sql"))).digest("hex"));
    assert.equal((await db.query('SELECT count(*)::int AS n FROM "MrtStation"')).rows[0].n, 120);
    for (const table of ["User", "Booking", "SupportTicket", "SupportParticipantChannel", "SupportMessage"]) {
      assert.equal((await db.query(`SELECT count(*)::int AS n FROM "${table}"`)).rows[0].n, 0);
    }
    // Schema installation must not turn into candidate operation authority.
    await assert.rejects(db.query(`SELECT hustlen_support_candidate.gate('staff')`), /Scoped Support unavailable/);
    await assert.rejects(db.query(`SELECT hustlen_support_candidate.gate('requester')`), /Scoped Support unavailable/);
    await assert.rejects(db.query(`INSERT INTO "SupportParticipantChannel" (id,"ticketId","participantUserId","relationshipSide","policyVersion") VALUES (gen_random_uuid(),gen_random_uuid(),1,'REQUESTER','support-owned-requester-channel-8c-v1')`), /Owned private-channel database required/);
    await assert.rejects(db.query(`INSERT INTO "SupportMessage" (id,"channelId","ticketId","authorUserId","requestKey","requestHash",content,sequence) VALUES (gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,gen_random_uuid(),repeat('a',64),'Synthetic denied attempt',1)`), /Owned private-channel database required/);
    const snapshot = async () => {
      const tables = (await db.query("SELECT schemaname,tablename FROM pg_tables WHERE schemaname='public' OR schemaname='hustlen_support_candidate' ORDER BY 1,2")).rows;
      const result: Record<string, string[]> = {};
      const quote = (s: string) => '"' + s.replaceAll('"', '""') + '"';
      for (const table of tables) result[`${table.schemaname}.${table.tablename}`] = (await db.query(`SELECT to_jsonb(t)::text AS row FROM ${quote(table.schemaname)}.${quote(table.tablename)} t ORDER BY to_jsonb(t)::text`)).rows.map(r => r.row);
      return result;
    };
    const before = await snapshot();
    await setup();
    assert.deepEqual(await snapshot(), before, "Second complete setup must preserve all rows and ledger checksums");
    await assertOwned();
  } finally {
    if (connected) await db.end();
    try {
      if (ownedOid !== undefined) {
        await assertOwned();
        await admin.query(`DROP DATABASE "${name}"`);
        assert.equal(await identity(), undefined);
      }
    } finally {
      await admin.end();
    }
  }
});
