import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { Client } from "pg";
import { recoveryAccountEligible } from "../../lib/password-account";
import { activateNewBooking } from "../../lib/meetup/enrollment";
import { readWallet, recordGrant } from "../../lib/wallet/ledger";

// Only the disposable staging cluster calls this. Execute all decisions under
// the restricted web login, including the negative and concurrent attempts.
export async function exerciseAdminDeletion(runtime: PrismaClient, owner: Client) {
  const admin = await runtime.user.findFirstOrThrow({ where: { role: "ADMIN", accountStatus: "ACTIVE" } });
  const member = () => runtime.user.create({ data: {
    name: "Synthetic member", email: randomUUID() + "@example.test", passwordHash: randomUUID(),
  } });
  const target = await member(), lender = await member(), renter = await member(), reporter = await member();
  const { id: meetingStationId } = await runtime.mrtStation.findFirstOrThrow({ where: { operational: true } });
  const listing = (ownerId: number) => runtime.listing.create({ data: {
    ownerId, title: "Synthetic item", description: "Deletion fixture", category: "Camping",
    price: 100, deposit: 50, condition: "Good", status: "ACTIVE",
    supportedStations: { create: [{ stationId: meetingStationId }] },
    media: { create: [{ kind: "PHOTO", url: "/fixture.jpg", mimeType: "image/jpeg" }] },
  } });
  const first = await listing(target.id), second = await listing(target.id);
  const token = randomUUID(), memberToken = randomUUID(), expired = randomUUID();
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  const expiresAt = new Date(Date.now() + 3600_000);
  await runtime.authSession.createMany({ data: [
    { userId: admin.id, tokenHash: hash(token), expiresAt },
    { userId: admin.id, tokenHash: hash(expired), expiresAt: new Date(0) },
    { userId: target.id, tokenHash: hash(memberToken), expiresAt },
    { userId: target.id, tokenHash: hash(randomUUID()), expiresAt },
  ] });
  const reason = "Synthetic retirement";
  async function retire(kind: "USER" | "LISTING", { id, updatedAt }: { id: number; updatedAt: Date },
    options: { session?: string; actor?: number; confirmation?: string; reason?: string } = {}) {
    const [row] = await runtime.$queryRaw<{ outcome: string }[]>`
      SELECT manual_panel.delete_record(${options.session ?? token}, ${options.actor ?? admin.id}::int,
        ${kind}, ${id}::int, ${updatedAt.toISOString()}::timestamptz AT TIME ZONE 'UTC',
        ${options.confirmation ?? "DELETE #" + id}, ${options.reason ?? reason}) AS outcome`;
    return row.outcome;
  }
  const currentListing = (id: number) => runtime.listing.findUniqueOrThrow({ where: { id } });
  const currentUser = () => runtime.user.findUniqueOrThrow({ where: { id: target.id } });
  const markers = () => runtime.$queryRaw<{ kind: string; target_id: number }[]>`
    SELECT kind, target_id FROM manual_panel.admin_deletion ORDER BY kind, target_id`;

  for (const session of [randomUUID(), expired, memberToken]) {
    assert.equal(await retire("USER", target, { session }), "denied");
  }
  assert.equal(await retire("LISTING", first, { session: memberToken, actor: target.id }), "denied");
  assert.equal(await retire("USER", admin), "denied");
  assert.equal(await retire("LISTING", first, { confirmation: "DELETE #" + second.id }), "invalid");
  assert.equal(await retire("USER", target, { confirmation: "DELETE" }), "invalid");
  assert.equal(await retire("USER", target, { reason: "  " }), "invalid");
  assert.equal(await retire("LISTING", { id: first.id, updatedAt: new Date(0) }), "stale");
  assert.equal(await retire("USER", { id: target.id, updatedAt: new Date(0) }), "stale");
  await assert.rejects(runtime.$queryRaw`SELECT audit_id FROM manual_panel.admin_deletion`, /42501/);
  await assert.rejects(runtime.$executeRaw`DELETE FROM manual_panel.admin_deletion`, /42501/);
  await assert.rejects(runtime.$executeRaw`INSERT INTO manual_panel.admin_deletion DEFAULT VALUES`, /42501/);
  assert.deepEqual(await markers(), []);

  const reported = await listing(lender.id);
  await runtime.listingReport.create({ data: {
    listingId: reported.id, reporterId: reporter.id, reason: "Synthetic open report",
  } });
  assert.deepEqual((await runtime.$queryRaw<{ exact: boolean }[]>`
    SELECT "updatedAt" = (${reported.updatedAt.toISOString()}::timestamptz AT TIME ZONE 'UTC') AS exact
    FROM "Listing" WHERE id=${reported.id}::int`), [{ exact: true }]);
  assert.equal(await retire("LISTING", reported), "case");
  assert.equal(await retire("USER", lender), "case");
  assert.equal(await retire("USER", reporter), "case");
  const held = await listing(lender.id);
  assert.equal((await recordGrant(runtime, token, admin.id, {
    userId: renter.id, amount: "50.00", reason: "Test deposit", requestId: randomUUID(),
  }))?.outcome, "created");
  const booking = await runtime.$transaction(async tx => {
    const request = await tx.booking.create({ data: {
      listingId: held.id, ownerId: lender.id, renterId: renter.id, meetingStationId, status: "PENDING",
      startAt: new Date(Date.now() + 86_400_000), endAt: new Date(Date.now() + 172_800_000),
      dailyPrice: 100, totalPrice: 100, deposit: 50,
    } });
    await activateNewBooking(tx, request);
    return request;
  });
  await runtime.booking.update({ where: { id: booking.id }, data: { status: "CONFIRMED" } });
  assert.equal(await retire("LISTING", held), "rental");
  assert.equal(await retire("USER", renter), "rental");
  assert.equal(await retire("USER", lender), "rental");
  assert.equal((await readWallet(runtime, renter.id, false)).held, "50.00");
  assert.deepEqual(await markers(), []);

  const retired = (id: number) => ({ kind: "LISTING", target_id: id });
  assert.deepEqual((await Promise.all([retire("LISTING", first), retire("LISTING", first)])).sort(),
    ["deleted", "stale"]);
  assert.equal(await retire("LISTING", await currentListing(first.id)), "stale");
  assert.deepEqual(await markers(), [retired(first.id)]);
  await assert.rejects(runtime.$executeRaw`
    UPDATE "Listing" SET status='ACTIVE', "adminRestricted"=false WHERE id=${first.id}`, /23514/);
  await assert.rejects(runtime.$executeRaw`DELETE FROM "Listing" WHERE id=${first.id}`, /23514/);

  const userId = target.id, recoveryTokenHash = hash(randomUUID());
  await runtime.passwordRecovery.create({ data: { userId, tokenHash: recoveryTokenHash, expiresAt } });
  await runtime.emailOutbox.createMany({ data: [
    { id: randomUUID(), userId, kind: "RECOVERY", encryptedPayload: randomUUID(), recoveryTokenHash, expiresAt },
    { id: randomUUID(), userId, kind: "PASSWORD_CHANGED", encryptedPayload: randomUUID(), expiresAt,
      status: "PROCESSING", leaseToken: randomUUID(), leaseUntil: expiresAt },
  ] });
  await owner.query("INSERT INTO manual_panel.registration_phone(user_id,encrypted_phone,version) VALUES ($1,$2,2)",
    [userId, randomBytes(40)]);
  const access = async () => ({
    sessions: await runtime.authSession.count({ where: { userId } }),
    recovery: await runtime.passwordRecovery.count({ where: { userId } }),
    phone: (await owner.query("SELECT FROM manual_panel.registration_phone WHERE user_id=$1", [userId])).rowCount,
    queued: await runtime.emailOutbox.count({ where: { userId, encryptedPayload: { not: null } } }),
  });

  // Fail late, after account cleanup and the USER audit but before the
  // remaining listing can be retired. No part of that decision may survive.
  await owner.query(`
    CREATE FUNCTION fail_deletion_audit() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'synthetic listing audit failure'; END $$;
    CREATE TRIGGER fail_deletion_audit BEFORE INSERT ON "AdminAuditLog" FOR EACH ROW
      WHEN (NEW.action='LISTING_DELETED') EXECUTE FUNCTION fail_deletion_audit()`);
  try {
    await assert.rejects(retire("USER", target), /synthetic listing audit failure/);
  } finally {
    await owner.query('DROP TRIGGER fail_deletion_audit ON "AdminAuditLog"; DROP FUNCTION fail_deletion_audit()');
  }
  assert.deepEqual(await currentUser(), target);
  assert.deepEqual(await currentListing(second.id), second);
  assert.deepEqual(await markers(), [retired(first.id)]);
  assert.deepEqual(await access(), { sessions: 2, recovery: 1, phone: 1, queued: 2 });
  assert.deepEqual((await Promise.all([retire("USER", target), retire("USER", target)])).sort(),
    ["deleted", "stale"]);
  const deleted = await currentUser();
  assert.equal(deleted.accountStatus, "SUSPENDED");
  assert.equal(deleted.name, "Deleted member");
  assert.match(deleted.email, /^deleted-.*@invalid$/);
  assert.equal(deleted.passwordHash, "!deleted");
  assert.equal(await recoveryAccountEligible(runtime, userId), false);
  assert.equal(await retire("USER", deleted), "stale");
  await assert.rejects(runtime.$executeRaw`UPDATE "User" SET "accountStatus"='ACTIVE' WHERE id=${userId}`, /23514/);
  assert.deepEqual(await access(), { sessions: 0, recovery: 0, phone: 0, queued: 0 });
  assert.equal(await runtime.emailOutbox.count({ where: {
    userId, status: "CANCELLED", encryptedPayload: null, leaseUntil: null, leaseToken: null,
  } }), 2);
  assert.deepEqual(await markers(), [retired(first.id), retired(second.id), { kind: "USER", target_id: userId }]);
  for (const item of [first, second]) {
    const current = await currentListing(item.id);
    assert.equal(current.status, "INACTIVE");
    assert.equal(current.adminRestricted, true);
    assert.equal(await runtime.listingMedia.count({ where: { listingId: item.id } }), 1);
  }
  const history = await runtime.adminAuditLog.findMany({ where: { reason, adminId: admin.id }, orderBy: { id: "asc" },
    select: { action: true, targetId: true, newState: true } });
  assert.deepEqual(history, [
    { action: "LISTING_DELETED", targetId: first.id, newState: { deleted: true, accountDeletion: false } },
    { action: "USER_DELETED", targetId: userId, newState: { deleted: true } },
    { action: "LISTING_DELETED", targetId: second.id, newState: { deleted: true, accountDeletion: true } },
  ]);

  // Retiring an item with a settled rental must preserve the rental and
  // its actual invoice, even when the same owner has another open case.
  const settled = await runtime.listing.findFirstOrThrow({
    where: { title: "Longer than scheduled", bookings: { some: { status: "COMPLETED" } } },
  });
  const receipts = () => runtime.$queryRaw`
    SELECT b.id, b.status, s.pickup_at, s.received_at, s.fee, s.approved_at
    FROM "Booking" b JOIN manual_panel.rental_state s ON s.booking_id=b.id
    WHERE b."listingId"=${settled.id} AND s.approved_at IS NOT NULL ORDER BY b.id`;
  const saved = await receipts();
  assert.ok(Array.isArray(saved) && saved.length > 0);
  assert.equal(await retire("LISTING", settled), "deleted");
  assert.deepEqual(await receipts(), saved);
}
