import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { Client, QueryResult } from "pg";
import { activateNewBooking } from "../../lib/meetup/enrollment";
import { recordPickupDecline } from "../../lib/meetup/decline-ledger";
import { trustDeposit } from "../../lib/trust/deposit";
import { approveRental, readWallet, recordGrant } from "../../lib/wallet/ledger";
import { declineProposalSql, rollbackDeclineProposalSql } from "./decline-proposal";
import { historicalMeetupProof } from "./historical-meetup-proof";
import { withPreparationPhoto } from "./preparation-photo";

const installed = async (client: Client) => (await client.query(
  "SELECT to_regprocedure('manual_panel.decline_pickup(text,int,int,text,text)') IS NOT NULL AS installed",
)).rows[0].installed;

export async function checkFreshDeclineProposal(owner: Client) {
  await owner.query("BEGIN");
  try {
    assert.equal((await owner.query('SELECT FROM "Booking" LIMIT 1')).rowCount, 0);
    await owner.query(declineProposalSql);
    assert.equal(await installed(owner), true);
    await owner.query(rollbackDeclineProposalSql);
    assert.equal(await installed(owner), false);
  } finally {
    await owner.query("ROLLBACK");
  }
}

// The disposable staging cluster supplies separate owner and application logins.
// Only the owner can apply the proposal or inject an inconsistent ledger fixture.
export async function exerciseDeclineProposal(db: PrismaClient, app: Client, schemaOwner: Client) {
  const member = async (name: string) => (await db.user.create({ data: {
    name, email: name + "@example.test", passwordHash: randomUUID(),
  } })).id;
  const ownerId = await member("decline-owner"), renterId = await member("decline-renter");
  const { id: admin } = await db.user.findFirstOrThrow({ where: { role: "ADMIN" } });
  const token = async (userId: number) => {
    const raw = randomUUID();
    await db.authSession.create({ data: {
      userId, tokenHash: createHash("sha256").update(raw).digest("hex"),
      expiresAt: new Date(Date.now() + 3_600_000),
    } });
    return raw;
  };
  const renterToken = await token(renterId), adminToken = await token(admin);
  assert.equal((await recordGrant(db, adminToken, admin, {
    userId: renterId, amount: "2000.00", reason: "Synthetic pickup tests", requestId: randomUUID(),
  }))?.outcome, "created");
  const { id: meetingStationId } = await db.mrtStation.findFirstOrThrow({ where: { operational: true } });
  const image = withPreparationPhoto({}).get("cameraPhoto");
  assert.ok(image instanceof Blob);
  const data = new Uint8Array(await image.arrayBuffer());
  const minute = 60_000;
  const pickupAt = new Date(Date.now() - 60 * minute);
  const prepare = async (deposit: string | null = "500.00", score = 80, legacy = false) => {
    const listing = await db.listing.create({ data: {
      ownerId, title: "Tent", description: "Synthetic pickup", category: "Camping",
      price: "300.00", deposit, condition: "Good", status: "ACTIVE",
      supportedStations: { create: [{ stationId: meetingStationId }] },
      media: { create: [{ kind: "PHOTO", url: "/fixture.jpg", mimeType: "image/jpeg" }] },
    } });
    const bookingId = await db.$transaction(async tx => {
      // A pre-wallet rental has no rental_terms row. Reproduce its state without
      // deleting or manufacturing a hold.
      const booking = await tx.booking.create({ data: {
        listingId: listing.id, ownerId, renterId, meetingStationId, startAt: pickupAt,
        endAt: new Date(+pickupAt + 24 * 60 * minute), status: legacy ? "CONFIRMED" : "PENDING",
        dailyPrice: listing.price, totalPrice: listing.price, deposit: trustDeposit(listing.deposit, score),
      } });
      await activateNewBooking(tx, booking);
      return booking.id;
    });
    const where = { id: bookingId };
    if (!legacy) await db.booking.update({ where, data: { status: "CONFIRMED" } });
    await db.bookingEvidencePhoto.create({ data: {
      bookingId, uploaderId: ownerId, stage: "HANDOFF_OWNER", preparationRole: "CAMERA",
      mimeType: "image/png", data,
    } });
    await db.handoff.create({ data: {
      bookingId, performedBy: ownerId, ownerConditionConfirmed: true,
      conditionNotes: "Synthetic preparation", timestamp: new Date(+pickupAt - minute),
    } });
    await db.booking.update({ where, data: { status: "HANDOFF_PENDING" } });
    return bookingId;
  };

  // Simulate the current arrival readings and, when requested, redemption
  // without physical receipt. The runtime writer must revoke the uncompleted QR.
  const arrive = async (bookingId: number, scanned = false) => {
    const check = (userId: number, role: string) => db.meetupCheckIn.create({ data: {
      bookingId, userId, purpose: "PICKUP", role, outcome: "VERIFIED", reason: "LOCATION",
      policyVersion: "mrt-location-pilot-1", requestKey: randomUUID(), requestHash: "a".repeat(64),
      expiresAt: new Date(Date.now() + 5 * minute),
    } });
    const { id: ownerCheckId } = await check(ownerId, "OWNER");
    const { id: borrowerCheckId } = await check(renterId, "BORROWER");
    if (!scanned) return null;
    const booking = await db.booking.findUniqueOrThrow({ where: { id: bookingId }, include: { meetup: true } });
    const challengeId = randomUUID();
    await db.meetupChallenge.create({ data: {
      id: challengeId, bookingId, issuerId: ownerId, verifierId: renterId, purpose: "PICKUP",
      ownerCheckId, borrowerCheckId, issueKey: randomUUID(), tokenHash: "b".repeat(64), codeHash: "c".repeat(64),
      bookingVersion: booking.meetup!.bookingVersion, bookingUpdatedAt: booking.updatedAt,
      bookingState: booking.status, consumedAt: new Date(), expiresAt: new Date(Date.now() + minute),
      confirmationExpiresAt: new Date(Date.now() + 5 * minute), verificationKey: randomUUID(),
      verificationHash: "d".repeat(64),
    } });
    await db.meetupEvent.createMany({ data: [
      { bookingId, actorId: ownerId, purpose: "PICKUP", challengeId, kind: "CHALLENGE_ISSUED" },
      { bookingId, actorId: renterId, purpose: "PICKUP", challengeId, kind: "CHALLENGE_VERIFIED" },
    ] });
    return challengeId;
  };
  const reason = "A tent pole is bent";
  const decline = (id: number, challengeId: string | null = null, note: string | null = reason) =>
    db.$transaction(tx => recordPickupDecline(tx, id, renterId, note, challengeId, renterToken));
  const evidence = async (bookingId: number) => ({
    photos: await db.bookingEvidencePhoto.findMany({ where: { bookingId } }),
    preparation: await db.handoff.findUniqueOrThrow({ where: { bookingId } }),
    checks: await db.meetupCheckIn.findMany({ where: { bookingId }, orderBy: { id: "asc" } }),
  });
  const wallet = () => readWallet(db, renterId, false);
  const balance = async (available: string, held = "0.00") => {
    const current = await wallet();
    assert.equal(current.available, available);
    assert.equal(current.held ?? "0.00", held);
  };
  const snapshot = async (bookingId: number) => ({
    booking: await db.booking.findUniqueOrThrow({ where: { id: bookingId } }),
    history: await db.meetupEvent.findMany({ where: { bookingId }, orderBy: { id: "asc" } }),
    challenges: await db.meetupChallenge.findMany({ where: { bookingId } }),
    evidence: await evidence(bookingId), wallet: await wallet(),
  });
  const movements = async (id: number) => (await app.query(`SELECT kind,amount::text FROM manual_panel.wallet_movement
    WHERE booking_id=$1 ORDER BY kind`, [id])).rows;
  const trust = async (id: number) => (await app.query(`SELECT user_id,points FROM manual_panel.trust_event
    WHERE booking_id=$1 ORDER BY user_id`, [id])).rows;
  const approve = (id: number) => approveRental(db, adminToken, admin, id);
  const cancelled = async (bookingId: number, amount: string, note: string | null) => {
    const { booking, history } = await snapshot(bookingId);
    assert.equal(booking.status, "CANCELLED");
    assert.equal(booking.cancelledBy, renterId);
    assert.ok(booking.cancelledAt);
    assert.equal(booking.cancellationReason, note);
    assert.deepEqual(history.filter(e => e.kind === "PICKUP_DECLINED").map(e => e.actorId), [renterId]);
    assert.equal(history.some(e => e.kind === "PHYSICAL_RECEIPT_ACK"), false);
    assert.equal((await approve(bookingId))?.outcome, "unavailable");
    assert.equal((await schemaOwner.query("SELECT FROM manual_panel.rental_bill WHERE booking_id=$1", [bookingId])).rowCount, 0);
    assert.deepEqual(await trust(bookingId), []);
    assert.deepEqual(await movements(bookingId), amount === "0.00" ? [] : [
      { kind: "DEPOSIT_HOLD", amount: "-" + amount }, { kind: "DEPOSIT_RELEASE", amount },
    ]);
    await balance("2000.00");
    assert.equal((await readWallet(db, ownerId, false)).available, "0.00");
  };

  await balance("2000.00");
  const first = await prepare();
  const scanned = await arrive(first, true);
  assert.ok(scanned);
  await balance("1500.00", "500.00");
  const held = await snapshot(first);
  assert.equal(await installed(app), false);
  await assert.rejects(decline(first, scanned), { status: 503 });
  assert.deepEqual(await snapshot(first), held);
  await assert.rejects(app.query(declineProposalSql), /Owned loopback fixture required/);
  await schemaOwner.query(declineProposalSql);
  await schemaOwner.query(declineProposalSql);
  assert.equal(await installed(app), true);
  assert.deepEqual(await snapshot(first), held);

  // Neither a forged participant identity nor a bare UPDATE can release money.
  for (const [credential, actor] of [[adminToken, renterId], [adminToken, admin], [renterToken, ownerId]]) {
    const result: QueryResult<{ result: string }> = await app.query("SELECT manual_panel.decline_pickup($1,$2,$3,$4,$5) AS result",
      [credential, actor, first, reason, scanned]);
    assert.equal(result.rows[0].result, "forbidden");
  }
  await assert.rejects(app.query(`UPDATE "Booking" SET status='CANCELLED',"cancelledBy"=$2
    WHERE id=$1`, [first, renterId]), { code: "42501" });
  await assert.rejects(app.query(`INSERT INTO "MeetupEvent" ("bookingId","actorId",kind,purpose)
    VALUES ($1,$2,'PICKUP_DECLINED','PICKUP')`, [first, renterId]), { code: "42501" });
  assert.deepEqual(await snapshot(first), held);

  // PostgreSQL sequence increments survive rollback. This confirms the forced
  // failure really reached the release write before the transaction rolled back.
  await schemaOwner.query(`
    CREATE SEQUENCE manual_panel.fixture_release_attempt;
    CREATE FUNCTION manual_panel.reject_fixture_release() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM nextval('manual_panel.fixture_release_attempt');
        RAISE EXCEPTION 'Synthetic release failure';
      END $$;
    CREATE TRIGGER reject_fixture_release BEFORE INSERT ON manual_panel.rental_event
      FOR EACH ROW WHEN (NEW.kind='RELEASED') EXECUTE FUNCTION manual_panel.reject_fixture_release();
  `);
  try {
    await assert.rejects(decline(first, scanned));
    assert.equal((await schemaOwner.query("SELECT is_called FROM manual_panel.fixture_release_attempt")).rows[0].is_called, true);
    assert.deepEqual(await snapshot(first), held);
    await balance("1500.00", "500.00");
  } finally {
    await schemaOwner.query(`
      DROP TRIGGER reject_fixture_release ON manual_panel.rental_event;
      DROP FUNCTION manual_panel.reject_fixture_release();
      DROP SEQUENCE manual_panel.fixture_release_attempt;
    `);
  }
  const accepted = { status: "CANCELLED", released: "500.00", replayed: false };
  const retry = { ...accepted, replayed: true };
  const attempts = await Promise.all([decline(first, scanned), decline(first, scanned)]);
  assert.deepEqual(attempts.sort((a, b) => +a.replayed - +b.replayed), [accepted, retry]);
  assert.deepEqual(await decline(first, scanned), retry);
  await assert.rejects(decline(first, scanned, "Changed reason"), { status: 409 });
  await cancelled(first, "500.00", reason);
  assert.deepEqual(await evidence(first), held.evidence);
  const challenge = await db.meetupChallenge.findUniqueOrThrow({ where: { id: scanned } });
  assert.ok(challenge.revokedAt && challenge.consumedAt && !challenge.completedAt);
  const closed = await snapshot(first);
  await schemaOwner.query(rollbackDeclineProposalSql);
  assert.equal(await installed(app), false);
  assert.deepEqual(await snapshot(first), closed);
  await schemaOwner.query(declineProposalSql);
  assert.deepEqual(await decline(first, scanned), retry);
  assert.deepEqual(await snapshot(first), closed);

  const discounted = await prepare("500.05", 90);
  await arrive(discounted);
  await balance("1549.95", "450.05");
  assert.equal((await decline(discounted, null, null)).released, "450.05");
  await cancelled(discounted, "450.05", null);

  for (const legacy of [false, true]) {
    // A legacy positive price snapshot is not evidence that any deposit moved.
    const id = await prepare(legacy ? "500.00" : null, 80, legacy);
    await arrive(id);
    const before = await wallet();
    assert.deepEqual(await movements(id), []);
    assert.equal((await decline(id)).released, "0.00");
    await cancelled(id, "0.00", reason);
    assert.deepEqual(await wallet(), before);
  }

  // Real billing terms with a missing or already released hold are ambiguous.
  // Only the test owner can produce these inconsistent fixture states.
  for (const corrupt of [
    "DELETE FROM manual_panel.rental_event WHERE booking_id=$1 AND kind='ACCEPTED'",
    "INSERT INTO manual_panel.rental_event (booking_id,kind) VALUES ($1,'RELEASED')",
  ]) {
    const id = await prepare();
    await arrive(id);
    await schemaOwner.query(corrupt, [id]);
    const pending = await snapshot(id);
    await assert.rejects(decline(id), { status: 409 });
    const direct = await app.query("SELECT manual_panel.decline_pickup($1,$2,$3,$4,NULL) AS result",
      [renterToken, renterId, id, reason]);
    assert.equal(direct.rows[0].result, "unavailable");
    assert.deepEqual(await snapshot(id), pending);
    assert.deepEqual(await trust(id), []);
    await balance("2000.00");
  }

  // With both proposals installed, a clean 55-minute rental still uses both
  // receipt times, inspection and one Admin payment before rewarding either side.
  const id = await prepare();
  const pgClock = (time: Date) => new Date(time.toISOString().slice(0, -1));
  const received = new Date(+pickupAt + 55 * minute);
  await historicalMeetupProof(app, id, ownerId, renterId, "PICKUP", pgClock(pickupAt));
  await db.handoff.update({ where: { bookingId: id }, data: {
    confirmedBy: renterId, conditionConfirmed: true, confirmedAt: pickupAt,
  } });
  await db.booking.update({ where: { id }, data: { status: "IN_USE" } });
  await assert.rejects(decline(id));
  await balance("1500.00", "500.00");
  await db.return.create({ data: {
    bookingId: id, timestamp: new Date(+received - minute), initiatedBy: renterId, returnConfirmed: true,
  } });
  await db.booking.update({ where: { id }, data: { status: "RETURN_PENDING" } });
  await historicalMeetupProof(app, id, ownerId, renterId, "RETURN", pgClock(received));
  await db.booking.update({ where: { id }, data: { status: "INSPECTION" } });
  const inspected = new Date(+received + minute);
  await db.$transaction([
    db.return.update({ where: { bookingId: id }, data: {
      inspectedAt: inspected, inspectedBy: ownerId, inspectionAccepted: true,
      confirmedAt: inspected, confirmedBy: ownerId, conditionConfirmed: true,
    } }),
    db.booking.update({ where: { id }, data: { status: "COMPLETED" } }),
  ]);
  assert.deepEqual(await trust(id), []);
  await balance("1500.00", "500.00");
  assert.equal((await approve(id))?.outcome, "created");
  assert.equal((await approve(id))?.outcome, "replayed");
  await balance("1987.50");
  assert.equal((await readWallet(db, ownerId, false)).available, "12.50");
  assert.deepEqual(await trust(id), [{ user_id: ownerId, points: 2 }, { user_id: renterId, points: 2 }]);

  // A synthetic receipt uses the same booking lock, consumed challenge and
  // custody rows as pickup. The HTTP suite exercises the full scanner route.
  const bookingId = await prepare();
  const challengeId = await arrive(bookingId, true);
  assert.ok(challengeId);
  const ready = Promise.withResolvers<void>();
  let contenders = 0;
  const rendezvous = async () => {
    if (++contenders === 2) ready.resolve();
    await ready.promise;
  };
  const receive = db.$transaction(async tx => {
    await rendezvous();
    await tx.$queryRaw`SELECT id FROM "Booking" WHERE id=${bookingId} FOR UPDATE`;
    const booking = await tx.booking.findUniqueOrThrow({ where: { id: bookingId } });
    if (booking.status !== "HANDOFF_PENDING") return false;
    const completedAt = new Date();
    const updated = await tx.meetupChallenge.updateMany({
      where: { id: challengeId, bookingId, verifierId: renterId, purpose: "PICKUP", revokedAt: null,
        completedAt: null, consumedAt: { not: null }, confirmationExpiresAt: { gt: completedAt } },
      data: { completedAt, completionHash: "e".repeat(64) },
    });
    assert.equal(updated.count, 1);
    await tx.meetupEvent.create({ data: {
      bookingId, actorId: renterId, purpose: "PICKUP", challengeId, kind: "PHYSICAL_RECEIPT_ACK",
    } });
    await tx.handoff.update({ where: { bookingId }, data: {
      confirmedBy: renterId, conditionConfirmed: true, confirmedAt: completedAt,
    } });
    await tx.booking.update({ where: { id: bookingId }, data: { status: "IN_USE" } });
    return true;
  }, { isolationLevel: "ReadCommitted" });
  const refuse = db.$transaction(async tx => {
    await rendezvous();
    return recordPickupDecline(tx, bookingId, renterId, reason, challengeId, renterToken);
  }, { isolationLevel: "ReadCommitted" });
  const [receipt, refusal] = await Promise.allSettled([receive, refuse]);
  if (receipt.status === "rejected") throw receipt.reason;
  const receivedItem = receipt.value;
  if (receivedItem) {
    assert.equal(refusal.status, "rejected");
    assert.equal(refusal.reason.status, 409);
    await balance("1487.50", "500.00");
  } else {
    assert.equal(refusal.status, "fulfilled");
    assert.deepEqual(refusal.value, accepted);
    await balance("1987.50");
  }
  const custody = await app.query(`SELECT status::text, "pickupAt" IS NOT NULL AS received, ambiguous
    FROM "RentalCustody" WHERE "bookingId"=$1`, [bookingId]);
  assert.deepEqual(custody.rows, [{ status: receivedItem ? "IN_USE" : "CANCELLED", received: receivedItem, ambiguous: false }]);
  const events = (await snapshot(bookingId)).history
    .filter(e => e.kind === "PHYSICAL_RECEIPT_ACK" || e.kind === "PICKUP_DECLINED");
  assert.deepEqual(events.map(e => e.kind), [receivedItem ? "PHYSICAL_RECEIPT_ACK" : "PICKUP_DECLINED"]);
  assert.deepEqual(await movements(bookingId), [
    { kind: "DEPOSIT_HOLD", amount: "-500.00" },
    ...receivedItem ? [] : [{ kind: "DEPOSIT_RELEASE", amount: "500.00" }],
  ]);
  assert.deepEqual(await trust(bookingId), []);
}
