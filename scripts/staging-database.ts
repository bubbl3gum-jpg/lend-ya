import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { primaryStagingService, primaryStagingOrigin } from "../lib/staging-config";
import { stagingLocationOrigin } from "../lib/meetup/managed-location";
import { stagingDatabase, stagingDatabaseBinding, stagingRole } from "../lib/staging-workspace";
import { grantExistingStagingReviewer, reviewerReleaseTarget, verifyStagingReviewer } from "./staging-chat-reviewer";
import { provisionStagingAdmin } from "./staging-admin";
import { installRegistrationPhone } from "./staging-registration-phone";
import { installLocationEvents } from "./staging-location-schema";
import { installDamage } from "./staging-damage";
import { installIncidents } from "./staging-incidents";
import { installReporting } from "./staging-reporting";
import { installVideos } from "./staging-videos";
import { installMeetupActivity } from "./staging-meetup-activity";
import { installStagingDisputes } from "./staging-dispute";
import { installHandoffRequests } from "./staging-handoff";
import { installPickupPolicy, installStagingTrust } from "./staging-trust";
import { installSimulatedWallet } from "./staging-wallet";
import { installRentalBilling } from "./staging-rental-billing";
import { installMemberPublishing } from "./staging-announcements";

export function setupBinding(env: NodeJS.ProcessEnv = process.env) {
  const binding = stagingDatabaseBinding(env);
  if (!binding) throw new Error("Invalid staging configuration.");
  const owner = new URL(env.STAGING_OWNER_DATABASE_URL ?? "");
  if (!["postgres:", "postgresql:"].includes(owner.protocol) ||
      owner.host !== binding.app.host || owner.pathname !== binding.app.pathname ||
      owner.username !== "postgres" || !owner.password || owner.password === binding.app.password ||
      owner.hash || owner.search) throw new Error("Invalid staging owner configuration.");
  return { ...binding, owner };
}

// PostgreSQL role DDL cannot bind parameters. Supply only the SCRAM verifier,
// never a plaintext password, even when PostgreSQL logs DDL statements.
function verifier(password: string) {
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(password, salt, 4096, 32, "sha256");
  const key = (label: string) => createHmac("sha256", salted).update(label).digest();
  const client = createHash("sha256").update(key("Client Key")).digest("base64");
  return `SCRAM-SHA-256$4096:${salt.toString("base64")}$${client}:${key("Server Key").toString("base64")}`;
}

async function atomic(client: Client, work: () => Promise<void>) {
  await client.query("BEGIN");
  try {
    await work();
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

// Lock the entire predeploy, including Prisma and the MRT import. A partially
// migrated first deployment may resume only under the same two ownership marks.
const claimed = new WeakMap<Client, { marker: string; databaseMarker: string }>();
export async function claimStagingDatabase(client: Client, env: NodeJS.ProcessEnv = process.env, existingOnly = false) {
  claimed.delete(client);
  const { app, marker, databaseMarker } = setupBinding(env);
  const { rows: [db] } = await client.query(`
    SELECT shobj_description(d.oid, 'pg_database') AS marker,
      EXISTS (SELECT FROM pg_roles WHERE rolname=$1) AS present,
      EXISTS (SELECT FROM pg_roles r WHERE r.rolname=$1 AND shobj_description(r.oid, 'pg_authid')=$2
        AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit
          OR r.rolreplication OR r.rolbypassrls)
        AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
        AND NOT has_database_privilege(r.oid,d.oid,'CREATE')
        AND NOT has_schema_privilege(r.oid,'public','CREATE')) AS owned
    FROM pg_database d WHERE d.datname=current_database() AND d.datname='${stagingDatabase}'
      AND d.datdba = 'postgres'::regrole AND session_user='postgres' AND current_user=session_user
      AND pg_try_advisory_lock(82399, 1)
  `, [stagingRole, marker]);
  if (!db) throw new Error("A separate, unlocked staging database is required.");
  if (db.marker === databaseMarker && db.owned) {
    claimed.set(client, { marker, databaseMarker });
    return;
  }
  if (existingOnly || db.marker !== null || db.present) throw new Error("Refusing an unrelated staging database or role.");
  await atomic(client, async () => {
    const { rows: [check] } = await client.query(`
      SELECT NOT EXISTS (SELECT FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname NOT IN ('public','information_schema'))
        AND NOT EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace)
        AND NOT EXISTS (SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace)
        AND NOT EXISTS (SELECT FROM pg_type WHERE typnamespace='public'::regnamespace)
        AND NOT EXISTS (SELECT FROM pg_extension WHERE extname <> 'plpgsql')
        AND NOT EXISTS (SELECT FROM pg_largeobject_metadata)
        AND NOT EXISTS (SELECT FROM pg_database WHERE datname NOT IN ('postgres','${stagingDatabase}','template0','template1'))
        AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname !~ '^pg_' AND rolname <> 'postgres')
        AS empty`);
    if (!check.empty) throw new Error("Refusing a nonempty, unmarked staging target.");
    // The marker consists only of a fixed prefix and two validated UUIDs.
    await client.query(`
      CREATE ROLE ${stagingRole} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT
        NOREPLICATION NOBYPASSRLS PASSWORD '${verifier(app.password)}';
      REVOKE ALL ON DATABASE ${stagingDatabase} FROM PUBLIC;
      GRANT CONNECT ON DATABASE ${stagingDatabase} TO ${stagingRole};
      REVOKE CREATE ON SCHEMA public FROM PUBLIC;
      COMMENT ON DATABASE ${stagingDatabase} IS '${databaseMarker}';
      COMMENT ON ROLE ${stagingRole} IS '${marker}';
    `);
  });
  claimed.set(client, { marker, databaseMarker });
}

// Explicit grants only. No writes to staff or founder authority, previously
// submitted photos, decision outcomes, location history or audit records.
export async function installStagingAccess(client: Client) {
  const marker = claimed.get(client);
  if (!marker) throw new Error("Missing staging ownership.");
  const { rows: [lock] } = await client.query(`
    SELECT EXISTS(SELECT FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory'
      AND classid=82399 AND objid=1 AND objsubid=2 AND granted) AS held
      FROM pg_database d, pg_roles r WHERE d.datname=current_database() AND r.rolname=$1
        AND shobj_description(d.oid, 'pg_database')=$2 AND shobj_description(r.oid, 'pg_authid')=$3`, [stagingRole, marker.databaseMarker, marker.marker]);
  if (!lock?.held) throw new Error("Missing staging provisioning lock.");
  let reviewerId: number | undefined;
  await atomic(client, async () => {
    await client.query(`
      CREATE SCHEMA IF NOT EXISTS manual_panel;
      REVOKE ALL ON SCHEMA manual_panel FROM PUBLIC;
      REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
      REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
      REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
      GRANT USAGE ON SCHEMA public TO ${stagingRole};
      GRANT SELECT ON "MrtStation","RentalCustody","ChatReviewer","StaffAccountAssociation",
        "DevDocSelection","DevDocReviewContext","DevItemVersion","DevDisplaySetting",
        "Announcement","AnnouncementEvent","ChatAnalysisJob" TO ${stagingRole};
      -- Only the guarded publishing function can create a member publication.
      -- The runtime can write drafts and withdraw immutable notices.
      GRANT INSERT(title,body,"creatorId"),UPDATE(title,body,version,state)
        ON "Announcement" TO ${stagingRole};
      GRANT INSERT("announcementId","actorId",action,"previousVersion","resultingVersion","requestId","requestHash")
        ON "AnnouncementEvent" TO ${stagingRole};
      ALTER TABLE "Announcement" ENABLE ROW LEVEL SECURITY;
      ALTER TABLE "AnnouncementEvent" ENABLE ROW LEVEL SECURITY;
      DROP POLICY IF EXISTS staging_read ON "Announcement";
      DROP POLICY IF EXISTS staging_create ON "Announcement";
      DROP POLICY IF EXISTS staging_edit ON "Announcement";
      DROP POLICY IF EXISTS staging_read ON "AnnouncementEvent";
      DROP POLICY IF EXISTS staging_event ON "AnnouncementEvent";
      CREATE POLICY staging_read ON "Announcement" FOR SELECT TO ${stagingRole} USING (true);
      CREATE POLICY staging_create ON "Announcement" FOR INSERT TO ${stagingRole}
        WITH CHECK (state='DRAFT' AND EXISTS (SELECT FROM "User" WHERE id="creatorId"
          AND role='ADMIN' AND "accountStatus"='ACTIVE'));
      CREATE POLICY staging_edit ON "Announcement" FOR UPDATE TO ${stagingRole}
        USING (state IN ('DRAFT','PUBLISHED')) WITH CHECK (state IN ('DRAFT','ARCHIVED'));
      CREATE POLICY staging_read ON "AnnouncementEvent" FOR SELECT TO ${stagingRole} USING (true);
      CREATE POLICY staging_event ON "AnnouncementEvent" FOR INSERT TO ${stagingRole}
        WITH CHECK (action IN ('CREATE','EDIT','ARCHIVE','WITHDRAW') AND EXISTS (SELECT FROM "User"
          WHERE id="actorId" AND role='ADMIN' AND "accountStatus"='ACTIVE'));
      GRANT SELECT,INSERT ON "SignupPhotoPair","AdminAuditLog","BookingEvidencePhoto","MeetupCheckIn","MeetupEvent",
        "Dispute","VerifiedReview","ChatWarning","ChatOutboxEvent","MessageReport" TO ${stagingRole};
      GRANT SELECT,INSERT,UPDATE ON "Booking","Handoff","Return","ListingReport","MeetupFallback",
        "MeetupChallenge","MeetupRate","Conversation","ConversationParticipant","ChatMessage",
        "ChatModerationCase","EmailOutbox","EmailDeliveryHealth" TO ${stagingRole};
      GRANT SELECT,INSERT,UPDATE("bookingVersion") ON "MeetupSession" TO ${stagingRole};
      GRANT SELECT,INSERT,DELETE ON "AuthSession","ListingStation","ListingMedia","UserBlock",
        "PasswordRecoveryRequest" TO ${stagingRole};
      GRANT SELECT,INSERT,UPDATE,DELETE ON "AuthRateLimit","ChatRateLimit","PasswordRecovery" TO ${stagingRole};
      GRANT SELECT,INSERT("userId"),UPDATE("completedAt") ON "PhotoOnboarding" TO ${stagingRole};
      GRANT SELECT,INSERT(name,email,"passwordHash",role,"accountStatus","verificationStatus","createdAt","updatedAt","identityVerified"),
        UPDATE(name,"passwordHash","accountStatus","updatedAt") ON "User" TO ${stagingRole};
      GRANT SELECT,DELETE,INSERT("ownerId",title,description,category,"categoryDetails",price,deposit,condition,status,"adminRestricted","createdAt","updatedAt"),
        UPDATE(title,description,category,"categoryDetails",price,deposit,condition,status,"adminRestricted","updatedAt")
        ON "Listing" TO ${stagingRole};

      ALTER TABLE "User" ENABLE ROW LEVEL SECURITY;
      DROP POLICY IF EXISTS staging_read ON "User";
      DROP POLICY IF EXISTS staging_register ON "User";
      DROP POLICY IF EXISTS staging_edit ON "User";
      CREATE POLICY staging_read ON "User" FOR SELECT TO ${stagingRole} USING (true);
      CREATE POLICY staging_register ON "User" FOR INSERT TO ${stagingRole}
        WITH CHECK (role='USER' AND "accountStatus"='ACTIVE' AND "verificationStatus"='UNVERIFIED'
          AND NOT "identityVerified" AND "trustScore" IS NULL AND "confidenceIndicator" IS NULL);
      CREATE POLICY staging_edit ON "User" FOR UPDATE TO ${stagingRole} USING (true)
        WITH CHECK (role='USER' AND NOT EXISTS (SELECT FROM "StaffAccountAssociation" s WHERE s."userId"="User".id)
          AND NOT EXISTS (SELECT FROM "ChatReviewer" r WHERE r."userId"="User".id));

      -- PostgreSQL requires an UPDATE privilege for SELECT FOR SHARE. Permit
      -- locking an existing reviewer but reject all updates and new grants.
      GRANT UPDATE("createdAt") ON "ChatReviewer" TO ${stagingRole};
      ALTER TABLE "ChatReviewer" ENABLE ROW LEVEL SECURITY;
      DROP POLICY IF EXISTS staging_read ON "ChatReviewer";
      DROP POLICY IF EXISTS staging_lock ON "ChatReviewer";
      CREATE POLICY staging_read ON "ChatReviewer" FOR SELECT TO ${stagingRole} USING (true);
      CREATE POLICY staging_lock ON "ChatReviewer" FOR UPDATE TO ${stagingRole} USING (true) WITH CHECK (false);

      ALTER TABLE "Dispute" ENABLE ROW LEVEL SECURITY;
      DROP POLICY IF EXISTS staging_read ON "Dispute";
      DROP POLICY IF EXISTS staging_open ON "Dispute";
      CREATE POLICY staging_read ON "Dispute" FOR SELECT TO ${stagingRole} USING (true);
      CREATE POLICY staging_open ON "Dispute" FOR INSERT TO ${stagingRole}
        WITH CHECK (status='OPEN' AND "resolvedBy" IS NULL AND "resolvedAt" IS NULL AND finding IS NULL
          AND "decisionSummary" IS NULL AND "adminNotes" IS NULL AND "bookingOutcome" IS NULL);
    `);
    // Restrict sequence access to tables that permit inserts.
    const sequences = await client.query<{ name: string }>(`
      SELECT format('%I.%I', 'public', s.relname) AS name FROM pg_class s
      JOIN pg_depend d ON d.objid=s.oid AND d.classid='pg_class'::regclass
        AND d.refclassid='pg_class'::regclass AND d.deptype IN ('a','i')
      WHERE s.relnamespace='public'::regnamespace AND s.relkind='S'
        AND has_any_column_privilege($1,d.refobjid,'INSERT')`, [stagingRole]);
    for (const { name } of sequences.rows) await client.query(`GRANT USAGE ON SEQUENCE ${name} TO ${stagingRole}`);
    await installLocationEvents(client, stagingRole);
    await installRegistrationPhone(client);
    await installMemberPublishing(client, stagingRole);
    await installSimulatedWallet(client, stagingRole);
    await installStagingDisputes(client);
    await installStagingTrust(client);
    await installDamage(client);
    await installIncidents(client);
    await installReporting(client);
    await installListingRemoval(client);
    await installVideos(client);
    await installHandoffRequests(client);
    await installMeetupActivity(client);
    if (reviewerReleaseTarget(process.env)) {
      reviewerId = await grantExistingStagingReviewer(client, process.env.STAGING_ADMIN_EMAIL);
    }
    await provisionStagingAdmin(client);
  });
  return reviewerId;
}

// The secondary app shares the primary database. Only add its evidence
// table to a previously claimed database. Never run a general migration,
// import reference data, seed accounts or change existing grants here.
export async function installSignupPhotoTable(client: Client, env: NodeJS.ProcessEnv) {
  if (!primaryStagingOrigin(env)) throw new Error("Wrong staging service.");
  await claimStagingDatabase(client, env, true);
  const sql = await readFile(resolve("prisma/migrations/20261218120000_signup_photo_pair/migration.sql"), "utf8");
  await atomic(client, async () => {
    await client.query("SET LOCAL lock_timeout = '4s'");
    await client.query(sql);
    await client.query('GRANT SELECT, INSERT ON public."SignupPhotoPair" TO lendya_staging_app');
  });
}

// Marked primary upgrades skip Prisma deploy. Apply the same additive guard
// there and grant the runtime only the new column permission it needs.
async function installListingRemoval(client: Client) {
  const sql = await readFile(resolve("prisma/migrations/20261227000000_listing_removal/migration.sql"), "utf8");
  await client.query(sql);
  await client.query('GRANT UPDATE("removedAt") ON public."Listing" TO lendya_staging_app');
  await client.query(await readFile(resolve("prisma/migrations/20261227010000_listing_notices/migration.sql"), "utf8"));
  await client.query(`
    GRANT SELECT, UPDATE("closedAt","violationNumber","pausedUntil","reviewRequestedAt","reviewReportId","reviewedAt","reviewDecision")
      ON public."ListingIncident" TO lendya_staging_app;
    GRANT SELECT, INSERT("incidentId","reportId",kind,title,escalated), UPDATE("acknowledgedAt",superseded)
      ON public."ListingNotice" TO lendya_staging_app;
    GRANT USAGE ON SEQUENCE public."ListingNotice_id_seq" TO lendya_staging_app;
  `);
}

async function deploy() {
  const secondary = !!primaryStagingOrigin();
  if (process.argv.includes("--signup-photos-only") && !secondary) throw new Error("Wrong staging origin.");
  if (secondary && !process.env.STAGING_OWNER_DATABASE_URL) return;
  const markedPrimary = primaryStagingService(process.env);
  const { owner, app } = setupBinding();
  const client = new Client({ connectionString: owner.toString(), connectionTimeoutMillis: 10_000 });
  try {
    await client.connect();
    if (secondary) {
      await installSignupPhotoTable(client, process.env);
      console.log("Staging signup photo table ready.");
      return;
    }
    await claimStagingDatabase(client, process.env, markedPrimary);
    const runtime = new Client({ connectionString: app.toString(), connectionTimeoutMillis: 10_000 });
    try { await runtime.connect(); }
    finally { await runtime.end(); }
    if (markedPrimary) {
      // Upgrade the existing ledger atomically without re-seeding staging
      // or changing identity, reviewer or marketplace permissions.
      await atomic(client, async () => {
        await client.query("SET LOCAL lock_timeout = '5s'");
        await installHandoffRequests(client);
        await installRentalBilling(client, stagingRole);
        await installStagingDisputes(client);
        await installPickupPolicy(client);
        await installDamage(client);
        await installIncidents(client);
        await installReporting(client);
        await installListingRemoval(client);
        await installVideos(client);
        await installMeetupActivity(client);
      });
      console.log("Staging handoff requests and request deposit holds installed.");
      return;
    }
    for (const script of ["db:migrate", "mrt:import"]) {
      const run = spawnSync("npm", ["run", script], {
        env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "production",
          DATABASE_URL: owner.toString(), PRISMA_HIDE_UPDATE_MESSAGE: "1" },
        stdio: "pipe", timeout: 180_000,
      });
      if (run.status !== 0) throw new Error("Database setup failed.");
      console.log(`Staging ${script} complete.`);
    }
    const reviewerId = await installStagingAccess(client);
    if (reviewerId !== undefined) {
      const check = new Client({ connectionString: app.toString(), connectionTimeoutMillis: 10_000 });
      try {
        await check.connect();
        if (stagingLocationOrigin()) {
          await check.query("BEGIN");
          await check.query("SET LOCAL lendya.handoff_tests = 'on'");
          const { rows: [timing] } = await check.query(
            "SELECT manual_panel.handoff_minutes('PICKUP') AS pickup, manual_panel.handoff_minutes('RETURN') AS handback");
          await check.query("ROLLBACK");
          console.log(`Staging handoff minutes pickup=${timing.pickup} return=${timing.handback}`);
        }
        const { enabled, audited } = await verifyStagingReviewer(check, reviewerId);
        console.log(`Staging chat reviewer readback enabled=${enabled} audited=${audited}`);
      } finally {
        await check.end();
      }
    }
    console.log("Staging database ready.");
  } finally {
    await client.end();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  deploy().catch(() => {
    console.error("Staging database setup stopped. Check private configuration, ownership and migration status. Credentials omitted.");
    process.exitCode = 1;
  });
}
