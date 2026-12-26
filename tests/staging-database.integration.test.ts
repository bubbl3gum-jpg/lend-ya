import { exerciseTrustBilling } from "./support/trust-billing";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { Client } from "pg";
import { activateNewBooking } from "../lib/meetup/enrollment";
import { requireActiveAccounts } from "../lib/marketplace-permissions";
import { exerciseRegistrationPhone } from "./support/staging-phone";
import { exerciseStagingMail } from "./support/staging-mail";
import { exerciseRentalBilling } from "./support/staging-rental";
import { exerciseTrust } from "./support/staging-trust";
import { exerciseDisputes } from "./support/staging-dispute";
import { exerciseHandoffRequests } from "./support/staging-handoffs";
import { exerciseTrustDeposit } from "./support/staging-deposit";
import { recordGrant, readWallet } from "../lib/wallet/ledger";
import { exerciseStagingWallet, insufficientCredits } from "./support/staging-wallet";
import { recordPhotoAcknowledgement } from "../lib/identity/portrait-workspace";
import { PrismaClient } from "@prisma/client";
import { utcPostgresUrl } from "../lib/postgres-utc";
import { PrismaPg } from "@prisma/adapter-pg";
import { claimStagingDatabase, installSignupPhotoTable, installStagingAccess } from "../scripts/staging-database";
import { grantExistingStagingReviewer, verifyStagingReviewer } from "../scripts/staging-chat-reviewer";
import { stagingRole, verifiedStagingWorkspace } from "../lib/staging-workspace";
import { activeMemberPublications, appendAnnouncementEvent, insertDraft, publishToMembers } from "../lib/announcements/draft";

async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const info = server.address();
  await new Promise<void>(resolve => server.close(() => resolve()));
  if (!info || typeof info === "string") throw new Error("Could not reserve test port.");
  return info.port;
}
const bin = process.env.STAGING_TEST_PG_BIN;

// An independent disposable *cluster* is necessary to test creation of the fixed
// PostgreSQL login. Never connect to an existing server or use inbound credentials.
test("fresh isolated cluster, durable marks, idempotent migrations, least privilege and refusal", {
  skip: bin ? false : "Set STAGING_TEST_PG_BIN to the directory containing initdb and pg_ctl.",
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "lendya-staging-test-"));
  const cluster = join(root, "pg");
  const auth = join(root, "auth");
  const port = await freePort();
  const secret = () => randomBytes(32).toString("hex");
  const admin = secret();
  const password = secret();
  const host = `127.0.0.1:${port}`;
  const adminUrl = `postgresql://postgres:${admin}@${host}/hustlen_test_railway_staging`;
  const appUrl = `postgresql://${stagingRole}:${password}@${host}/hustlen_test_railway_staging`;
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "production", LENDYA_STAGING: "1", STAGING_ORIGIN: "https://fixture.up.railway.app",
    RAILWAY_PROJECT_ID: randomUUID(), RAILWAY_ENVIRONMENT_ID: randomUUID(),
    MEETUP_CODE_SECRET: secret(), MEETUP_CONFIRMATION_TTL_SECONDS: "600",
    STAGING_ADMIN_EMAIL: "fixture@example.test", STAGING_ADMIN_PASSWORD: secret(),
    STAGING_OWNER_DATABASE_URL: adminUrl.replace(host, "db.railway.internal:5432"),
    DATABASE_URL: appUrl.replace(host, "db.railway.internal:5432"),
  };
  // Isolate from local .env files and unrelated test/hosted configuration.
  const original = process.env;
  process.env = { PATH: original.PATH, HOME: original.HOME, TMPDIR: root, ...env };
  const command = (program: string, ...args: string[]) => {
    const result = spawnSync(program, args, {
      env: { PATH: original.PATH, HOME: original.HOME, TMPDIR: root, LANG: "C", NODE_ENV: "production", DATABASE_URL: adminUrl },
      stdio: "pipe", timeout: 90_000,
    });
    assert.equal(result.status, 0, `${program} ${args[0]} failed (details withheld)`);
  };
  let running = false;
  const control = (...args: string[]) => command(join(bin!, "pg_ctl"), "-D", cluster, "-w", ...args);
  t.after(async () => {
    process.env = original;
    if (running) control("-m", "fast", "stop");
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(auth, admin, { mode: 0o600 });
  command(join(bin!, "initdb"), "-D", cluster, "-U", "postgres", "--auth=scram-sha-256",
    "--pwfile=" + auth, "-E", "UTF8", "--no-locale", "--no-sync");
  control("-l", join(root, "server.log"), "-o", `-p ${port} -h 127.0.0.1 -k ${root}`, "start");
  running = true;
  async function connect(url: string) {
    const client = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
    await client.connect();
    assert.equal((await client.query("SHOW data_directory")).rows[0].data_directory, cluster);
    return client;
  }
  const initial = await connect(adminUrl.replace("/hustlen_test_railway_staging", "/postgres"));
  try { await initial.query("CREATE DATABASE hustlen_test_railway_staging"); }
  finally { await initial.end(); }
  const owner = await connect(adminUrl);
  const runtime = new PrismaClient({ adapter: new PrismaPg({ connectionString: utcPostgresUrl(appUrl, true), max: 4 }) });
  try {
    await assert.rejects(installStagingAccess(owner));
    await owner.query("CREATE TABLE existing_record (id int)");
    await assert.rejects(claimStagingDatabase(owner), /nonempty/);
    assert.equal((await owner.query("SELECT FROM pg_roles WHERE rolname=$1", [stagingRole])).rowCount, 0);
    await owner.query("DROP TABLE existing_record");
    const secondary = { ...env, RAILWAY_SERVICE_NAME: "lendya-eugene", STAGING_ORIGIN: "https://lendya-eugene-staging.up.railway.app" };
    await assert.rejects(installSignupPhotoTable(owner, env), /Wrong staging service/);
    await assert.rejects(installSignupPhotoTable(owner, secondary), /unrelated/);
    await assert.rejects(claimStagingDatabase(owner, env, true), /unrelated/);
    await claimStagingDatabase(owner);
    await claimStagingDatabase(owner, env, true);
    await assert.rejects(claimStagingDatabase(owner, { ...env, RAILWAY_PROJECT_ID: randomUUID() }), /unrelated/);
    await assert.rejects(installStagingAccess(owner));
    for (let run = 0; run < 2; run++) {
      await claimStagingDatabase(owner);
      command("npm", "run", "db:migrate");
      command("npm", "run", "mrt:import");
      if (!run) {
        // Model the existing staging database before this additive migration.
        await owner.query('DROP TABLE "SignupPhotoPair"');
        await assert.rejects(installSignupPhotoTable(owner, { ...secondary, RAILWAY_PROJECT_ID: randomUUID() }), /unrelated/);
        await installSignupPhotoTable(owner, secondary);
        await installSignupPhotoTable(owner, secondary);
        assert.equal(await runtime.signupPhotoPair.count(), 0);
      }
      await installStagingAccess(owner);
      assert.equal(await runtime.mrtStation.count(), 120);
      assert.equal((await runtime.$queryRaw<{ enabled: boolean }[]>`SELECT enabled FROM manual_panel.location_event`).length, 1);
      assert.equal(await runtime.user.count({ where: { role: "ADMIN" } }), 1);
      if (!run) await runtime.user.create({ data: { name: "Synthetic", email: "person@example.test", passwordHash: secret() } });
    }
    assert.equal(await runtime.user.count(), 2);
    assert.equal(await runtime.chatReviewer.count(), 0);
    const checkRole = new Client({ connectionString: appUrl, connectionTimeoutMillis: 5000 });
    await checkRole.connect();
    try {
      const grant = () => grantExistingStagingReviewer(owner, env.STAGING_ADMIN_EMAIL);
      await assert.rejects(grantExistingStagingReviewer(owner, "person@example.test"), /existing active/);
      await assert.rejects(grantExistingStagingReviewer(owner, "missing@example.test"), /existing active/);
      await owner.query("BEGIN");
      await owner.query(`CREATE FUNCTION fail_grant_audit() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'fixture audit failure'; END $$;
        CREATE TRIGGER fail_grant_audit BEFORE INSERT ON "AdminAuditLog"
        FOR EACH ROW EXECUTE FUNCTION fail_grant_audit()`);
      await assert.rejects(grant(), /fixture audit failure/);
      await owner.query("ROLLBACK");
      assert.equal(await runtime.chatReviewer.count(), 0);
      await owner.query("BEGIN");
      const id = await grant();
      assert.equal(await grant(), id);
      await owner.query("COMMIT");
      assert.deepEqual(await verifyStagingReviewer(checkRole, id), { enabled: true, audited: true });
      assert.equal(await runtime.adminAuditLog.count({where: {action:"CHAT_REVIEWER_GRANT",targetId:id}}), 1);
      await owner.query("BEGIN");
      await owner.query('UPDATE "ChatReviewer" SET enabled=false WHERE "userId"=$1', [id]);
      await grant();
      assert.equal((await verifyStagingReviewer(owner, id)).enabled, false);
      await owner.query('DELETE FROM "ChatReviewer" WHERE "userId"=$1', [id]);
      await grant();
      assert.equal((await verifyStagingReviewer(owner, id)).enabled, false);
      await owner.query("ROLLBACK");
    } finally { await checkRole.end(); }
    assert.equal(await verifiedStagingWorkspace(runtime), false);
    delete process.env.STAGING_OWNER_DATABASE_URL;
    assert.equal(await verifiedStagingWorkspace(runtime), true);
    process.env.RAILWAY_ENVIRONMENT_ID = randomUUID();
    assert.equal(await verifiedStagingWorkspace(runtime), false);
    process.env.RAILWAY_ENVIRONMENT_ID = env.RAILWAY_ENVIRONMENT_ID;
    const [settings] = await runtime.$queryRaw<{jit:string; zone:string}[]>`
      SELECT current_setting('jit') AS jit, current_setting('timezone') AS zone`;
    assert.deepEqual(settings, { jit: "off", zone: "UTC" });
    await exerciseRegistrationPhone(runtime, owner);
    await exerciseStagingMail(runtime);
    await exerciseMarketplaceGrants(runtime, appUrl, owner);
    await exerciseStagingWallet(runtime);
    await exerciseStagingOnboarding(runtime);
    await exerciseAnnouncementDrafts(runtime);
    // A subsequent staging release must preserve all grants and their audit history.
    await installStagingAccess(owner);
    const totals = await runtime.$queryRaw<{ grants: number; balance: string }[]>`
      SELECT count(*)::int AS grants, sum(amount)::text AS balance FROM manual_panel.wallet_grant`;
    assert.deepEqual(totals, [{ grants: 53, balance: "423.96" }]);
    assert.equal(await runtime.adminAuditLog.count({ where: { action: "SIMULATED_CREDIT_GRANT" } }), 53);
    assert.equal(await runtime.photoOnboarding.count({ where: { completedAt: { not: null } } }), 1);
    assert.equal(await runtime.announcementEvent.count(), 6);
    assert.equal(await runtime.announcement.count({ where: { state: "ARCHIVED" } }), 2);
    assert.equal((await runtime.$queryRaw<unknown[]>`SELECT FROM manual_panel.member_publication`).length, 1);
    const app = new Client({ connectionString: appUrl });
    await app.connect();
    try {
      const rates = await app.query(`SELECT days, extra_hours, fee::text FROM
        unnest(ARRAY[1, 7200000, 86400000, 86400001, 93600000, 172799999]) elapsed(ms)
        CROSS JOIN LATERAL manual_panel.rental_charge(300, ms * interval '1 millisecond') ORDER BY ms`);
      assert.deepEqual(rates.rows, [
        { days: 0, extra_hours: 1, fee: "12.50" },
        { days: 0, extra_hours: 2, fee: "25.00" },
        { days: 1, extra_hours: 0, fee: "300.00" },
        { days: 1, extra_hours: 1, fee: "312.50" },
        { days: 1, extra_hours: 2, fee: "325.00" },
        { days: 2, extra_hours: 0, fee: "600.00" },
      ]);
      // One final rounding, never a rounded hourly price multiplied by hours.
      assert.equal((await app.query("SELECT fee FROM manual_panel.rental_charge(100, interval '3 hours')")).rows[0].fee, "12.50");
      await exerciseRentalBilling(runtime, app, owner);
      await exerciseTrust(runtime, app, owner);
      await exerciseDisputes(runtime, app);
      await exerciseTrustBilling(runtime, app);
      await exerciseTrustDeposit(runtime, owner);
      await exerciseHandoffRequests(runtime, app);
      const history = () => app.query(`SELECT booking_id, held, days, extra_hours, fee, completed_at, approved_at
        FROM manual_panel.rental_state ORDER BY booking_id`);
      const saved = (await history()).rows;
      assert.ok(saved.some(row => row.approved_at && row.fee === "925.00"));
      await installStagingAccess(owner);
      assert.deepEqual((await history()).rows, saved);
      for (const statement of [
        'UPDATE "User" SET role=\'ADMIN\'',
        'UPDATE "User" SET "identityVerified"=true',
        'UPDATE "PhotoOnboarding" SET "userId"=1', 'DELETE FROM "PhotoOnboarding"',
        'UPDATE "User" SET "passwordHash"=\'blocked\' WHERE role=\'ADMIN\'',
        'INSERT INTO "User"(name,email,role,"passwordHash","updatedAt") VALUES(\'x\',\'x@test.invalid\',\'ADMIN\',\'blocked\',now())',
        'UPDATE "Dispute" SET status=\'RESOLVED\'',
        'INSERT INTO "ChatReviewer"("userId") SELECT id FROM "User" WHERE role=\'USER\'',
        'UPDATE "ChatReviewer" SET enabled=true', 'DELETE FROM "ChatMessage"',
        'DELETE FROM "SignupPhotoPair"', 'UPDATE "SignupPhotoPair" SET "userId"=1',
        'DELETE FROM "ChatOutboxEvent"', 'DELETE FROM "MessageReport"',
        'UPDATE "UserBlock" SET "createdAt"=now()', 'INSERT INTO "ChatAnalysisJob" DEFAULT VALUES',
        'DELETE FROM "BookingEvidencePhoto"', 'DELETE FROM "AdminAuditLog"',
        'UPDATE "Announcement" SET "startsAt"=now()', 'DELETE FROM "Announcement"',
        'DELETE FROM "AnnouncementEvent"', 'UPDATE "AnnouncementEvent" SET action=\'PUBLISH\'',
        'TRUNCATE "Announcement" CASCADE',
        'SELECT * FROM manual_panel.registration_phone', 'DELETE FROM manual_panel.registration_phone',
        'UPDATE manual_panel.registration_phone SET version = 1',
        'DELETE FROM manual_panel.member_publication',
        'INSERT INTO manual_panel.member_publication DEFAULT VALUES',
        'UPDATE manual_panel.member_publication SET version=1',
        'INSERT INTO manual_panel.wallet_grant DEFAULT VALUES', 'UPDATE manual_panel.wallet_grant SET amount = 10',
        'UPDATE manual_panel.rental_terms SET requested_at=NULL',
        'UPDATE manual_panel.wallet_fence SET version=0', 'SELECT manual_panel.lock_wallet(1)',
        'INSERT INTO manual_panel.rental_terms DEFAULT VALUES', 'DELETE FROM manual_panel.rental_terms',
        'INSERT INTO manual_panel.rental_bill DEFAULT VALUES', 'DELETE FROM manual_panel.rental_bill',
        'INSERT INTO manual_panel.rental_event DEFAULT VALUES', 'DELETE FROM manual_panel.rental_event',
        "UPDATE manual_panel.rental_event SET kind='APPROVED'", 'TRUNCATE manual_panel.rental_event',
        'DELETE FROM manual_panel.wallet_grant', 'TRUNCATE manual_panel.wallet_grant',
        'INSERT INTO manual_panel.location_event(enabled) VALUES(false)', 'CREATE TABLE public.shadow(id int)',
        'SELECT FROM founder_decision.evidence', 'DELETE FROM "StaffAccountAssociation"',
      ]) await assert.rejects(app.query(statement), { code: "42501" });
      await app.query('UPDATE "User" SET name=\'Changed\' WHERE role=\'USER\'');
      await app.query('SELECT id FROM "User" FOR SHARE');
    } finally { await app.end(); }
    await owner.query(`GRANT UPDATE(role) ON "User" TO ${stagingRole}`);
    assert.equal(await verifiedStagingWorkspace(runtime), false);
  } finally {
    await runtime.$disconnect();
    await owner.end();
  }
});

async function exerciseAnnouncementDrafts(db: PrismaClient) {
  const { id: actorId } = await db.user.findFirstOrThrow({ where: { role: "ADMIN" } });
  const { id: memberId } = await db.user.findFirstOrThrow({ where: { role: "USER" } });
  const event = (announcementId: string, version: number, action: string) => ({
    announcementId, actorId, action, previousVersion: version - 1, resultingVersion: version,
    requestId: randomUUID(), requestHash: "a".repeat(64),
  });
  await assert.rejects(insertDraft(db, actorId, "No event", "Must roll back"));
  await assert.rejects(db.$transaction(async tx => {
    const row = await insertDraft(tx, memberId, "No member drafts", "Must roll back");
    await appendAnnouncementEvent(tx, event(row.id, 1, "CREATE"));
  }));
  const id = await db.$transaction(async tx => {
    const row = await insertDraft(tx, actorId, "Private draft", "Synthetic fixture");
    await appendAnnouncementEvent(tx, event(row.id, 1, "CREATE"));
    return row.id;
  });
  for (const action of ["EDIT", "ARCHIVE"]) {
    await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Announcement" WHERE id=${id}::uuid FOR UPDATE`;
      const row = await tx.announcement.update({
        where: { id }, data: { version: { increment: 1 },
          ...(action === "EDIT" ? { body: "Edited text" } : { state: "ARCHIVED" }) },
      });
      await appendAnnouncementEvent(tx, event(id, row.version, action));
    });
  }
  const events = await db.announcementEvent.findMany({ orderBy: { resultingVersion: "asc" } });
  assert.deepEqual(events.map(e => e.action), ["CREATE", "EDIT", "ARCHIVE"]);
  assert.equal((await db.announcement.findUniqueOrThrow({ where: { id } })).body, "Edited text");

  const token = randomUUID(), memberToken = randomUUID();
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  const expiresAt = new Date(Date.now() + 3600_000);
  await db.authSession.createMany({ data: [
    { userId: actorId, tokenHash: hash(token), expiresAt },
    { userId: memberId, tokenHash: hash(memberToken), expiresAt },
  ] });
  const notice = await db.$transaction(async tx => {
    const draft = await insertDraft(tx, actorId, "Public fixture", "Visible only after publishing");
    await appendAnnouncementEvent(tx, event(draft.id, 1, "CREATE"));
    return draft.id;
  });
  const read = () => activeMemberPublications(db, hash(memberToken));
  assert.deepEqual(await read(), []);
  const publish = (session = token, actor = actorId, days = 7) =>
    publishToMembers(db, session, actor, notice, 1, days, randomUUID(), hash("fixture"));
  assert.equal(await publish(memberToken, memberId), null);
  assert.equal(await publish(memberToken), null);
  assert.equal(await publish(token, actorId, 32), null);
  assert.equal(await publish(randomUUID()), null);
  assert.deepEqual(await read(), []);
  const attempts = await Promise.all([publish(), publish()]);
  assert.deepEqual(attempts.sort(), [2, null]);
  assert.deepEqual(await activeMemberPublications(db, hash(randomUUID())), []);
  const visible = await read();
  assert.deepEqual(visible.map(row => row.id), [notice]);
  assert.equal(+visible[0].expiresAt - +visible[0].startsAt, 7 * 86400000);
  await db.$transaction(async tx => {
    await tx.announcement.update({ where: { id: notice }, data: { state: "ARCHIVED", version: 3 } });
    await appendAnnouncementEvent(tx, event(notice, 3, "WITHDRAW"));
  });
  assert.deepEqual(await read(), []);
  assert.deepEqual((await db.announcementEvent.findMany({
    where: { announcementId: notice }, orderBy: { resultingVersion: "asc" },
  })).map(e => e.action), ["CREATE","PUBLISH","WITHDRAW"]);
  await db.authSession.deleteMany({ where: { tokenHash: { in: [hash(token), hash(memberToken)] } } });
}

async function exerciseStagingOnboarding(db: PrismaClient) {
  // Provisioning never enrolls existing accounts. The runtime can insert only
  // the new member ID and update only the private completion timestamp.
  assert.equal(await db.photoOnboarding.count(), 0);
  const token = randomUUID();
  const userId = await db.$transaction(async tx => {
    const user = await tx.user.create({ data: {
      email: "onboarding@example.test", name: "Synthetic member", passwordHash: randomUUID(),
    } });
    await tx.photoOnboarding.create({ data: { userId: user.id } });
    await tx.authSession.create({ data: {
      userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 3600_000),
    } });
    return user.id;
  });
  const receipt = async () => (await db.photoOnboarding.findUniqueOrThrow({ where: { userId } })).completedAt;
  assert.equal(await recordPhotoAcknowledgement(db, userId, randomUUID()), false);
  assert.equal(await receipt(), null);
  assert.equal(await recordPhotoAcknowledgement(db, userId, token), true);
  const first = await receipt();
  assert.ok(first);
  assert.equal(await recordPhotoAcknowledgement(db, userId, token), true);
  assert.deepEqual(await receipt(), first);
  assert.deepEqual(await db.user.findUniqueOrThrow({
    where: { id: userId }, select: { identityVerified: true, verificationStatus: true },
  }), { identityVerified: false, verificationStatus: "UNVERIFIED" });
}

// Check real generated-client statements and database triggers under the web
// login. HTTP authorization and scanner acceptance have separate suites.
async function exerciseMarketplaceGrants(db: PrismaClient, appUrl: string, owner: Client) {
  const { id: adminId } = await db.user.findFirstOrThrow({ where: { role: "ADMIN" } });
  const { id: ownerId, trustScore: ownerScore } = await db.user.findFirstOrThrow({ where: { role: "USER" } });
  const { id: renterId } = await db.user.create({
    data: { name: "Test renter", email: "renter@example.test", passwordHash: randomUUID(), role: "USER" },
  });
  const station = await db.mrtStation.findFirstOrThrow({ where: { operational: true } });
  const listing = await db.listing.create({ data: {
    ownerId, title: "Synthetic tent", description: "Temporary fixture", category: "Camping",
    price: 300, deposit: null, condition: "Good", status: "ACTIVE",
    supportedStations: { create: [{ stationId: station.id }] },
    media: { create: [{ kind: "PHOTO", url: "/fixture.jpg", mimeType: "image/jpeg" }] },
  } });
  const startAt = new Date(Date.now() + 86_400_000);
  const requestBooking = () => db.$transaction(async tx => {
    await requireActiveAccounts(tx, [ownerId, renterId]);
    await tx.$queryRaw`SELECT id FROM "Listing" WHERE id=${listing.id} FOR UPDATE`;
    const request = await tx.booking.create({ data: {
      listingId: listing.id, ownerId, renterId, meetingStationId: station.id,
      startAt, endAt: new Date(+startAt + 86_400_000),
      status: "PENDING", dailyPrice: 300, totalPrice: 300, deposit: null,
    } });
    await activateNewBooking(tx, request);
    return request;
  });
  // A zero-deposit listing still requires enough available credit for the rental.
  await assert.rejects(requestBooking(), insufficientCredits);
  assert.equal(await db.booking.count({ where: { renterId } }), 0);
  const token = randomUUID();
  const session = await db.authSession.create({ data: {
    userId: adminId, tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 3_600_000),
  } });
  assert.equal((await recordGrant(db, token, adminId, {
    userId: renterId, amount: "300.00", reason: "No deposit fixture", requestId: randomUUID(),
  }))?.outcome, "created");
  await db.authSession.delete({ where: { id: session.id } });
  const booking = await requestBooking();
  const wallet = await readWallet(db, renterId, false);
  assert.equal(wallet.available, "300.00");
  assert.equal(wallet.held, undefined);
  assert.equal(wallet.entries.length, 1);
  await db.booking.update({ where: { id: booking.id }, data: { status: "CONFIRMED" } });
  // Only the disposable cluster owner can seed these synthetic scores.
  await owner.query('UPDATE "User" SET "trustScore"=CASE WHEN id=$1 THEN 90 ELSE 100 END WHERE id IN ($1,$2)', [ownerId, renterId]);
  // Run the service with Next's server-only marker and a fresh singleton bound
  // only to this disposable cluster's restricted web login.
  const chat = spawnSync(process.execPath, [
    "--import", "tsx", "--conditions=react-server", "tests/support/staging-chat.ts", String(booking.id),
  ], {
    env: {
      PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, NODE_ENV: "production", CHAT_ENABLED: "true", DATABASE_URL: appUrl,
      NODE_PATH: join(process.cwd(), "node_modules/next/dist/compiled"),
    },
    encoding: "utf8", timeout: 30_000,
  });
  await owner.query('UPDATE "User" SET "trustScore"=CASE WHEN id=$1 THEN $3::int END WHERE id IN ($1,$2)', [ownerId, renterId, ownerScore]);
  assert.equal(chat.status, 0, chat.stderr || "Staging chat service check failed");

  assert.equal((await db.meetupSession.findUniqueOrThrow({ where: { bookingId: booking.id } })).bookingVersion, 1);
  await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${adminId} FOR SHARE`;
    await tx.listing.update({ where: { id: listing.id }, data: { adminRestricted: true } });
    await tx.adminAuditLog.create({ data: {
      adminId, action: "LISTING_RESTRICTED", targetType: "LISTING", targetId: listing.id,
      reason: "Synthetic grant check", previousState: { restricted: false }, newState: { restricted: true },
    } });
  });
  assert.equal(await db.adminAuditLog.count({ where: { targetType: "LISTING", targetId: listing.id, adminId } }), 1);

  // Exercise removal using the restricted runtime role, including a funded
  // pending request and an already accepted pickup on the same listing.
  const removal = spawnSync(process.execPath, [
    "--import", "./tests/support/server-boundary-loader.mjs", "--import", "tsx",
    "tests/support/staging-listing-removal.ts", String(booking.id),
  ], {
    env: {
      PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, NODE_ENV: "test",
      DATABASE_URL: appUrl, TEST_DATABASE_URL: appUrl, MRT_TEST_RUN_ID: randomBytes(12).toString("hex"),
    },
    encoding: "utf8", timeout: 30_000,
  });
  assert.equal(removal.status, 0, removal.stderr || "Staging listing removal check failed");
}
