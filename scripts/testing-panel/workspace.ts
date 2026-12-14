import { installSimulatedWallet } from "../staging-wallet";
import { randomBytes } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Client } from "pg";
import {
  testRunId,
  testDatabaseUrl,
  connectTestDatabaseTarget,
  assertOwnedDatabase,
} from "../../tests/support/test-database";

export const roles = ["OWNER", "RENTER", "ADMIN"] as const;
export type Role = (typeof roles)[number];
export class DemoError extends Error {}
export type Keys = {
  runtime: string;
  qr: string;
  passwords: Record<Role, string>;
};
const secret = () => randomBytes(32).toString("hex");
type WorkspaceKind = "panel" | "professor";

export function workspaceUrl(id: string, kind: WorkspaceKind = "panel") {
  if (process.env.NODE_ENV === "production" || !/^[a-f0-9]{24}$/.test(id))
    throw new DemoError("Invalid development workspace.");
  const url = testDatabaseUrl(
    process.env.MRT_TEST_DATABASE_URL ||
      "postgres://p2p_user:p2p_password@127.0.0.1:55433/hustlen_test_template",
    process.env.DATABASE_URL,
  );
  url.pathname = "/hustlen_test_" + kind + "_" + id;
  return testDatabaseUrl(url.toString(), process.env.DATABASE_URL);
}

export async function openWorkspace(requested?: string, kind: WorkspaceKind = "panel") {
  const id = requested ?? testRunId();
  const url = workspaceUrl(id, kind);
  const dir = path.resolve(".test-artifacts", id);
  const database = url.pathname.slice(1);
  const runtime = kind + "_app_" + id;
  const marker = "manual-" + kind + "-" + id;
  const admin = await connectTestDatabaseTarget(url, true);
  let db: Client | undefined;
  try {
    const lock = await admin.query(
      "SELECT pg_try_advisory_lock(hashtext($1),73491) AS acquired",
      [database],
    );
    if (!lock.rows[0].acquired)
      throw new DemoError("This workspace already has a running controller.");
    let keys: Keys;
    if (requested)
      keys = JSON.parse(await readFile(path.join(dir, "private.json"), "utf8"));
    else {
      await mkdir(path.dirname(dir), { recursive: true });
      await mkdir(dir, { mode: 0o700 });
      keys = {
        runtime: secret(),
        qr: secret(),
        passwords: { OWNER: secret(), RENTER: secret(), ADMIN: secret() },
      };
      await writeFile(path.join(dir, "private.json"), JSON.stringify(keys), {
        flag: "wx",
        mode: 0o600,
      });
      await admin.query('CREATE DATABASE "' + database + '"');
      await admin.query(
        'COMMENT ON DATABASE "' +
          database +
          "\" IS 'hustlen-mrt-test:" +
          id +
          "'",
      );
    }
    db = await connectTestDatabaseTarget(url);
    const client = db;
    const verify = () => assertOwnedDatabase(client, url, id);
    await verify();
    if (
      ![keys.runtime, keys.qr, ...roles.map((r) => keys.passwords[r])].every(
        (s) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s),
      )
    )
      throw new DemoError("Private workspace settings are invalid.");
    const appUrl = new URL(url);
    appUrl.username = runtime;
    appUrl.password = keys.runtime;
    const email = (role: Role) => kind === "professor"
      ? { OWNER: "alice@example.test", RENTER: "bob@example.test", ADMIN: "admin@example.test" }[role]
      : role.toLowerCase() + "-" + id + "@fixture.test";
    async function cleanup() {
      await verify();
      const existing = await admin.query(
        "SELECT shobj_description(oid,'pg_authid') AS marker FROM pg_roles WHERE rolname=$1",
        [runtime],
      );
      if (existing.rowCount && existing.rows[0].marker !== marker)
        throw new DemoError("Runtime principal ownership mismatch.");
      await client.end();
      await admin.query('DROP DATABASE "' + database + '" WITH (FORCE)');
      if (existing.rowCount) await admin.query('DROP ROLE "' + runtime + '"');
    }
    return {
      id,
      kind,
      dir,
      db: client,
      admin,
      url,
      appUrl,
      runtime,
      marker,
      keys,
      email,
      verify,
      cleanup,
    };
  } catch (error) {
    await db?.end();
    await admin.end();
    if (error instanceof DemoError) throw error;
    throw new DemoError(
      "Could not open an owned disposable database. Check local PostgreSQL and the workspace ID.",
    );
  }
}
export type Workspace = Awaited<ReturnType<typeof openWorkspace>>;

export function migrationFailure(output: string) {
  const name =
    output.match(/The `([0-9]{14}_[a-z0-9_]+)` migration started/)?.[1] ??
    output.match(/Migration name:\s*([0-9]{14}_[a-z0-9_]+)/)?.[1] ??
    [...output.matchAll(/Applying migration `([0-9]{14}_[a-z0-9_]+)`/g)].at(
      -1,
    )?.[1] ??
    "unavailable";
  const code = output.match(/\b(P[0-9]{4})\b/)?.[1] ?? "unavailable";
  const dbCode =
    output.match(/Database error code:\s*([0-9A-Z]{5})\b/)?.[1] ??
    "unavailable";
  const reason = /current transaction is aborted/i.test(output)
    ? " PostgreSQL reported an aborted transaction."
    : /permission denied/i.test(output)
      ? " PostgreSQL denied permission."
      : "";
  return new DemoError(
    "Schema setup failed. Migration " +
      name +
      ", Prisma " +
      code +
      ", PostgreSQL " +
      dbCode +
      "." +
      reason +
      " The workspace is preserved. Review the migration before resuming.",
  );
}
export async function deploy(w: Workspace) {
  await w.verify();
  for (const operation of ["deploy", "status"]) {
    try {
      await promisify(execFile)(
        process.execPath,
        [
          "node_modules/prisma/build/index.js",
          "migrate",
          operation,
          "--config",
          "prisma7.config.ts",
        ],
        {
          env: { ...process.env, DATABASE_URL: w.url.toString() },
          maxBuffer: 2_000_000,
        },
      );
    } catch (error) {
      const result = error as { stdout?: string; stderr?: string };
      throw migrationFailure(
        String(result.stdout ?? "") + "\n" + String(result.stderr ?? ""),
      );
    }
  }
}

export async function newListing(w: Workspace, owner: number) {
  await w.verify();
  await w.db.query("BEGIN");
  try {
    const tent = w.kind === "professor";
    const result = await w.db.query(
      `INSERT INTO "Listing"("ownerId",title,description,category,price,deposit,condition,"updatedAt")
       VALUES($1,$2,$3,$4,$5,$6,'Good',now()) RETURNING id`,
      tent ? [owner, "Three-Person Camping Tent", "Synthetic demonstration tent with poles, stakes and carry bag.", "Camping & Outdoors", 300, 500]
           : [owner, "Synthetic cordless drill", "Manual testing fixture with a charged battery and carrying case.", "Tools", 120, null],
    );
    const id: number = result.rows[0].id;
    const station = await w.db.query(
      `INSERT INTO "ListingStation"("listingId","stationId")
      SELECT $1,id FROM "MrtStation" WHERE code='TPE' AND operational AND "canonicalId" IS NOT NULL`,
      [id],
    );
    if (station.rowCount !== 1)
      throw new DemoError(
        "The migrated station catalogue lacks Taipei Main Station.",
      );
    await w.db.query(
      `INSERT INTO "ListingMedia"("listingId",url,"mimeType",kind)
      VALUES($1,$2,'image/webp','PHOTO')`,
      [id, tent ? '/heritage/plate-tent.webp' : '/heritage/plate-tool.webp'],
    );
    await w.db.query("INSERT INTO manual_panel.listing(id) VALUES($1)", [id]);
    await w.db.query("COMMIT");
    return id;
  } catch (error) {
    await w.db.query("ROLLBACK");
    throw error;
  }
}

async function professorPermissions(w: Workspace) {
  // Reconcile on resume as well as creation. Only the setup connection can change roles.
  const runtime = '"' + w.runtime + '"';
  const ordinary = `role = 'USER'
    AND NOT EXISTS (SELECT 1 FROM "StaffAccountAssociation" s WHERE s."userId" = "User".id)
    AND NOT EXISTS (SELECT 1 FROM "ChatReviewer" r WHERE r."userId" = "User".id)`;
  await w.verify();
  await w.db.query("BEGIN");
  try {
    // The location switch remains exclusively in the owned launcher schema.
    await w.db.query(`CREATE TABLE IF NOT EXISTS manual_panel.location_event (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      revision text UNIQUE NOT NULL DEFAULT replace(gen_random_uuid()::text, '-', ''),
      enabled boolean NOT NULL, actor_id int REFERENCES public."User",
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(), CHECK (actor_id IS NOT NULL OR NOT enabled)
    )`);
    await w.db.query('INSERT INTO manual_panel.location_event(enabled) VALUES(false)');
    // Carry forward only unfinished first sign-ins. The old walkthrough
    // never supplied an identity result and its historical rows stay intact.
    if ((await w.db.query("SELECT to_regclass('manual_panel.onboarding') AS legacy")).rows[0].legacy) {
      await w.db.query(`INSERT INTO "PhotoOnboarding" ("userId")
        SELECT user_id FROM manual_panel.onboarding WHERE completed_at IS NULL
        ON CONFLICT ("userId") DO NOTHING`);
      await w.db.query('REVOKE SELECT, INSERT(user_id), UPDATE(completed_at) ON manual_panel.onboarding FROM ' + runtime);
    }
    await w.db.query('GRANT USAGE ON SCHEMA manual_panel TO ' + runtime);
    await installSimulatedWallet(w.db, w.runtime);
    await w.db.query('GRANT SELECT, INSERT(enabled,actor_id) ON manual_panel.location_event TO ' + runtime);
    await w.db.query('GRANT SELECT, INSERT("userId"), UPDATE("completedAt") ON "PhotoOnboarding" TO ' + runtime);
    await w.db.query('ALTER TABLE "User" ENABLE ROW LEVEL SECURITY');
    for (const policy of ["demo_read_accounts", "demo_update_credentials", "demo_register_ordinary"])
      await w.db.query('DROP POLICY IF EXISTS ' + policy + ' ON "User"');
    await w.db.query(`CREATE POLICY demo_read_accounts ON "User" FOR SELECT TO ${runtime} USING (true)`);
    await w.db.query(`CREATE POLICY demo_update_credentials ON "User" FOR UPDATE TO ${runtime} USING (${ordinary}) WITH CHECK (${ordinary})`);
    await w.db.query(`CREATE POLICY demo_register_ordinary ON "User" FOR INSERT TO ${runtime}
      WITH CHECK (role = 'USER' AND "verificationStatus" = 'UNVERIFIED' AND "accountStatus" = 'ACTIVE'
                  AND NOT "identityVerified" AND "trustScore" IS NULL AND "confidenceIndicator" IS NULL)`);
    await w.db.query(`REVOKE INSERT, UPDATE(id) ON "User" FROM ${runtime}`);
    await w.db.query(`GRANT INSERT(name,email,"passwordHash",role,"accountStatus","verificationStatus","createdAt","updatedAt","identityVerified"),
      UPDATE("passwordHash","updatedAt") ON "User" TO ${runtime}`);
    // Prisma sends adminRestricted=false on INSERT. Enforce this initial value
    // and grant UPDATE only on the ordinary editor fields.
    await w.db.query('ALTER TABLE "Listing" ENABLE ROW LEVEL SECURITY');
    for (const policy of ["demo_read_listings", "demo_create_listing", "demo_edit_listing"])
      await w.db.query('DROP POLICY IF EXISTS ' + policy + ' ON "Listing"');
    await w.db.query(`CREATE POLICY demo_read_listings ON "Listing" FOR SELECT TO ${runtime} USING (true)`);
    await w.db.query(`CREATE POLICY demo_create_listing ON "Listing" FOR INSERT TO ${runtime} WITH CHECK (NOT "adminRestricted")`);
    await w.db.query(`CREATE POLICY demo_edit_listing ON "Listing" FOR UPDATE TO ${runtime} USING (true) WITH CHECK (NOT "adminRestricted")`);
    await w.db.query(`REVOKE UPDATE(id) ON "Listing" FROM ${runtime}`);
    await w.db.query(`GRANT INSERT("ownerId",title,description,category,"categoryDetails",price,deposit,condition,status,"adminRestricted","createdAt","updatedAt"),
      UPDATE(title,description,category,"categoryDetails",price,deposit,condition,status,"updatedAt") ON "Listing" TO ${runtime}`);
    await w.db.query(`GRANT INSERT("listingId","stationId"), DELETE ON "ListingStation" TO ${runtime}`);
    await w.db.query(`GRANT INSERT("listingId",url,"mimeType",kind,"createdAt"), DELETE ON "ListingMedia" TO ${runtime}`);
    await w.db.query('GRANT SELECT, INSERT, UPDATE, DELETE ON "PasswordRecovery" TO ' + runtime);
    await w.db.query('GRANT SELECT, INSERT, DELETE ON "PasswordRecoveryRequest" TO ' + runtime);
    await w.db.query('GRANT SELECT, INSERT, UPDATE ON "EmailOutbox", "EmailDeliveryHealth" TO ' + runtime);
    await w.db.query("COMMIT");
  } catch (error) {
    await w.db.query("ROLLBACK");
    throw error;
  }
}

export async function fixtures(w: Workspace) {
  await w.verify();
  if (
    !(
      await w.db.query("SELECT to_regclass('manual_panel.listing') AS existing")
    ).rows[0].existing
  ) {
    const { hashPassword } = await import("../../lib/password");
    await w.db.query("BEGIN");
    try {
      await w.db.query(
        'CREATE ROLE "' +
          w.runtime +
          "\" LOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB PASSWORD '" +
          w.keys.runtime +
          "'",
      );
      await w.db.query(
        'COMMENT ON ROLE "' + w.runtime + "\" IS '" + w.marker + "'",
      );
      await w.db.query(
        'CREATE SCHEMA manual_panel; CREATE TABLE manual_panel.listing(id int PRIMARY KEY REFERENCES public."Listing")',
      );
      // The synthetic app login has no founder schema, staff provisioning, DDL or setup credentials.
      const r = '"' + w.runtime + '"';
      await w.db.query("GRANT USAGE ON SCHEMA public TO " + r);
      await w.db.query(
        'GRANT SELECT ON "User","Listing","ListingMedia","ListingStation","MrtStation","ListingReport","RentalCustody","ChatReviewer","DevDocSelection","DevDocReviewContext","DevItemVersion","DevDisplaySetting","Announcement","AdminAuditLog","StaffAccountAssociation" TO ' +
          r,
      );
      await w.db.query(
        'GRANT UPDATE(id) ON "User","Listing","MrtStation" TO ' + r,
      );
      await w.db.query(
        'GRANT SELECT,INSERT,UPDATE,DELETE ON "AuthSession","AuthRateLimit","Booking","Handoff","Return","Dispute","BookingEvidencePhoto","MeetupSession","MeetupCheckIn","MeetupFallback","MeetupChallenge","MeetupEvent","MeetupRate","VerifiedReview" TO ' +
          r,
      );
      await w.db.query("GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO " + r);
      for (const role of roles)
        await w.db.query(
          `INSERT INTO "User"(name,email,"passwordHash",role,"updatedAt") VALUES($1,$2,$3,$4,now())`,
          [
            w.kind === "professor" ? { OWNER: "Alice", RENTER: "Bob", ADMIN: "Demo Admin" }[role] : "Test " + role,
            w.email(role),
            await hashPassword(w.keys.passwords[role]),
            role === "ADMIN" ? "ADMIN" : "USER",
          ],
        );
      await w.db.query("COMMIT");
    } catch (error) {
      await w.db.query("ROLLBACK");
      throw error;
    }
  }
  if (w.kind === "professor") await professorPermissions(w);
  const ids = {} as Record<Role, number>;
  for (const role of roles) {
    const user = (
      await w.db.query('SELECT id,role FROM "User" WHERE email=$1', [
        w.email(role),
      ])
    ).rows[0];
    if (!user || user.role !== (role === "ADMIN" ? "ADMIN" : "USER"))
      throw new DemoError("Synthetic identity or role mismatch.");
    ids[role] = user.id;
  }
  const last = (
    await w.db.query("SELECT max(id) AS id FROM manual_panel.listing")
  ).rows[0].id;
  return { ids, listing: Number(last || (await newListing(w, ids.OWNER))) };
}
export function source() {
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8" }).trim();
  return {
    branch: git("branch", "--show-current") || "detached",
    sha: git("rev-parse", "HEAD"),
    dirty: Boolean(git("status", "--porcelain")),
  };
}
