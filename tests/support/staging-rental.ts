import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { inspect } from "node:util";
import type { PrismaClient } from "@prisma/client";
import type { Client } from "pg";
import { historicalMeetupProof } from "./historical-meetup-proof";
import { withPreparationPhoto } from "./preparation-photo";
import { scoreHistory } from "../../lib/trust/policy";
import { requireActiveAccounts } from "../../lib/marketplace-permissions";
import { activateNewBooking } from "../../lib/meetup/enrollment";
import { approveRental, readWallet, recordGrant } from "../../lib/wallet/ledger";

// Disposable staging cluster only. Exercise the triggers as the restricted web
// role, without substituting these status fixtures for the real handoff tests.
export async function exerciseRentalBilling(db: PrismaClient, app: Client) {
  const { id: admin } = await db.user.findFirstOrThrow({ where: { role: "ADMIN" } });
  const member = (name: string) => db.user.create({ data: {
    name, email: name + "@example.test", passwordHash: randomUUID(),
  } });
  const { id: ownerId } = await member("billing-owner");
  const { id: renterId } = await member("billing-renter");
  const token = randomUUID(), memberToken = randomUUID();
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  const expiresAt = new Date(Date.now() + 3600_000);
  await db.authSession.createMany({ data: [
    { userId: admin, tokenHash: hash(token), expiresAt },
    { userId: renterId, tokenHash: hash(memberToken), expiresAt },
  ] });
  const { id: meetingStationId } = await db.mrtStation.findFirstOrThrow({ where: { operational: true } });
  const hour = 3_600_000;
  const pickupAt = new Date("2025-01-10T12:30Z");
  const request = async (title: string, price = "300.00", deposit: string | null = "500.05") => {
    const { id: listingId } = await db.listing.create({ data: {
      ownerId, title, description: "Temporary billing fixture", category: "Camping",
      price, deposit, condition: "Good", status: "ACTIVE",
      supportedStations: { create: [{ stationId: meetingStationId }] },
      media: { create: [{ kind: "PHOTO", url: "/fixture.jpg", mimeType: "image/jpeg" }] },
    } });
    return db.$transaction(async tx => {
      const booking = await tx.booking.create({ data: {
        listingId, ownerId, renterId, meetingStationId, status: "PENDING",
        startAt: pickupAt, endAt: new Date(+pickupAt + 24 * hour),
        dailyPrice: price, totalPrice: price, deposit,
      } });
      await activateNewBooking(tx, booking);
      return booking.id;
    });
  };
  const ids = [await request("First tent"), await request("Second tent")];
  const billing = async (id: number) => {
    const [row] = await db.$queryRaw<{
      accepted: boolean; held: boolean; disputed: boolean; billed: boolean; approved: boolean;
    }[]>`SELECT accepted, held, disputed, completed_at IS NOT NULL AS billed, approved_at IS NOT NULL AS approved
          FROM manual_panel.rental_state WHERE booking_id = ${id}`;
    return row;
  };
  const initial = { accepted: false, held: false, disputed: false, billed: false, approved: false };
  for (const id of ids) assert.deepEqual(await billing(id), initial);
  const approve = (id: number) => approveRental(db, token, admin, id);
  const rewards = (id: number) => db.$queryRaw<{ user_id: number; points: number }[]>`
    SELECT user_id, points FROM manual_panel.trust_event
    WHERE booking_id=${id} AND stage='COMPLETE' ORDER BY user_id`;
  assert.equal(await approveRental(db, memberToken, renterId, ids[0]), undefined);
  assert.equal(await approveRental(db, memberToken, admin, ids[0]), undefined);
  assert.equal(await approveRental(db, randomUUID(), admin, ids[0]), undefined);
  assert.equal((await approve(ids[0]))?.outcome, "unavailable");
  assert.equal((await approve(2147483647))?.outcome, "unavailable");

  const balance = async (available: string, held: string, movements: number) => {
    const wallet = await readWallet(db, renterId, false);
    assert.equal(wallet.available, available);
    assert.equal(wallet.held ?? "0.00", held);
    assert.equal(wallet.entries.length, movements);
  };
  const grant = { userId: renterId, amount: "500.05", reason: "Deposit only", requestId: randomUUID() };
  assert.equal((await recordGrant(db, token, admin, grant))?.outcome, "created");
  await balance("500.05", "0.00", 1);

  // Use distinct items and lock both transactions' accounts for share as
  // acceptance does. Each transaction can afford its deposit in isolation.
  const ready = Promise.withResolvers<void>();
  let waiting = 0;
  const attempts = await Promise.allSettled(ids.map(id => db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Booking" WHERE id=${id} FOR UPDATE`;
    await requireActiveAccounts(tx, [ownerId, renterId]);
    if (++waiting === ids.length) ready.resolve();
    await ready.promise;
    return tx.booking.update({ where: { id }, data: { status: "CONFIRMED" } });
  }, { isolationLevel: "ReadCommitted" })));
  const success = attempts.find(result => result.status === "fulfilled");
  const failure = attempts.find(result => result.status === "rejected");
  assert.ok(success && failure);
  assert.match(inspect(failure.reason, { depth: 8 }), /Insufficient simulated credits for deposit/);
  const accepted = success.value.id;
  const pending = ids.find(id => id !== accepted)!;
  const state = (id: number) => db.booking.findUniqueOrThrow({ where: { id }, select: { status: true } });
  assert.equal((await state(accepted)).status, "CONFIRMED");
  assert.equal((await state(pending)).status, "PENDING");
  assert.equal((await db.meetupSession.findUniqueOrThrow({ where: { bookingId: pending } })).bookingVersion, 0);
  assert.deepEqual(await billing(pending), initial);
  const held = { ...initial, accepted: true, held: true };
  assert.deepEqual(await billing(accepted), held);
  await balance("0.00", "500.05", 2);
  assert.equal((await approve(accepted))?.outcome, "unavailable");
  assert.equal((await recordGrant(db, token, admin, grant))?.available, "0.00");

  // Retrying a cancellation must not release the same deposit twice.
  const cancel = () => db.booking.updateMany({
    where: { id: accepted, status: "CONFIRMED" },
    data: { status: "CANCELLED", cancelledBy: renterId, cancelledAt: new Date() },
  });
  assert.deepEqual((await Promise.all([cancel(), cancel()])).map(x => x.count).sort(), [0, 1]);
  await balance("500.05", "0.00", 3);
  assert.deepEqual(await billing(accepted), { ...held, held: false });
  assert.equal((await approve(accepted))?.outcome, "unavailable");

  // Use the same synthetic check-ins, challenges and receipt events as the
  // custody tests, under the staging application login. Leave a gap between
  // receipt and inspection so charging for inspection time would fail the test.
  // pg serializes dates in local time for timestamp-without-zone columns.
  // Match the UTC wall clock Prisma writes, including on Macs in Taipei.
  const pgClock = (instant: Date) => new Date(instant.toISOString().slice(0, -1));
  const inspectRental = async (
    bookingId: number, elapsed: number, acceptable: boolean, location: "LOCATION" | "TEST_LOCATION" = "LOCATION",
  ) => {
    const receivedAt = new Date(+pickupAt + elapsed);
    const where = { id: bookingId };
    // The required preparation photo only. No optional photos at either handoff.
    const image = withPreparationPhoto({}).get("cameraPhoto");
    assert.ok(image instanceof Blob);
    await db.bookingEvidencePhoto.create({ data: {
      bookingId, uploaderId: ownerId, stage: "HANDOFF_OWNER", preparationRole: "CAMERA",
      mimeType: "image/png", data: new Uint8Array(await image.arrayBuffer()),
    } });
    await db.handoff.create({ data: {
      bookingId, timestamp: new Date(+pickupAt - 60000), performedBy: ownerId, ownerConditionConfirmed: true,
    } });
    await db.booking.update({ where, data: { status: "HANDOFF_PENDING" } });
    await historicalMeetupProof(app, bookingId, ownerId, renterId, "PICKUP", pgClock(pickupAt), location);
    await db.handoff.update({ where: { bookingId }, data: {
      confirmedBy: renterId, conditionConfirmed: true, confirmedAt: pickupAt,
    } });
    await db.booking.update({ where, data: { status: "IN_USE" } });
    await db.return.create({ data: {
      bookingId, timestamp: new Date(+receivedAt - 60000), initiatedBy: renterId, returnConfirmed: true,
    } });
    await db.booking.update({ where, data: { status: "RETURN_PENDING" } });
    await historicalMeetupProof(app, bookingId, ownerId, renterId, "RETURN", pgClock(receivedAt), location);
    await db.booking.update({ where, data: { status: "INSPECTION" } });
    const [proof] = await db.$queryRaw<unknown[]>`SELECT "pickupAt", "receivedAt", ambiguous, "pickupProvenance", "receiptProvenance"
      FROM "RentalCustody" WHERE "bookingId" = ${bookingId}`;
    assert.deepEqual(proof, { pickupAt, receivedAt, ambiguous: false, pickupProvenance: location, receiptProvenance: location });
    assert.equal((await approve(bookingId))?.outcome, "unavailable");
    assert.deepEqual(await rewards(bookingId), []);
    const inspectedAt = new Date(+receivedAt + 3 * hour);
    await db.$transaction(async tx => {
      await tx.return.update({ where: { bookingId }, data: {
        inspectedAt, inspectedBy: ownerId, inspectionAccepted: acceptable,
        ...(acceptable ? { confirmedAt: inspectedAt, confirmedBy: ownerId, conditionConfirmed: true } : {}),
      } });
      if (acceptable) await tx.booking.update({ where, data: { status: "COMPLETED" } });
    });
  };

  // The failed request is retryable. A negative inspection and an open case
  // must both leave the funds protected and unavailable to ordinary Admins.
  await db.booking.update({ where: { id: pending }, data: { status: "CONFIRMED" } });
  await inspectRental(pending, 24 * hour, false);
  assert.equal((await approve(pending))?.outcome, "unavailable");
  assert.deepEqual(await rewards(pending), []);
  await balance("0.00", "500.05", 4);
  assert.deepEqual(await billing(pending), held);
  await db.$transaction([
    db.dispute.create({ data: {
      bookingId: pending, openedBy: ownerId, reason: "Damage", description: "Synthetic inspection issue",
    } }),
    db.booking.update({ where: { id: pending }, data: { status: "DISPUTED" } }),
  ]);
  assert.equal((await approve(pending))?.outcome, "unavailable");
  assert.deepEqual(await rewards(pending), []);
  await balance("0.00", "500.05", 4);
  assert.deepEqual(await billing(pending), { ...held, disputed: true });
  assert.equal((await readWallet(db, ownerId, false)).entries.length, 0);

  // Keep the first dispute open. A second booking may only release its own
  // deposit. A 24-hour quote turns into a 50-hour bill from the two receipts.
  const grantMore = async (amount: string) => {
    assert.equal((await recordGrant(db, token, admin, {
      ...grant, requestId: randomUUID(), reason: "Rental funding", amount,
    }))?.outcome, "created");
  };
  await grantMore("500.05");
  const completed = await request("Longer than scheduled");
  await db.booking.update({ where: { id: completed }, data: { status: "CONFIRMED" } });
  await balance("0.00", "1000.10", 6);
  await inspectRental(completed, 50 * hour, true, "TEST_LOCATION");
  assert.deepEqual(await rewards(completed), []);
  const invoice = (id: number) => db.$queryRaw<unknown[]>`
    SELECT days, extra_hours::int AS hours, fee::text, quoted_fee::text AS quote
    FROM manual_panel.rental_state WHERE booking_id=${id} AND clean AND completed_at IS NOT NULL`;
  assert.deepEqual(await invoice(completed), [{ days: 2, hours: 2, fee: "625.00", quote: "300.00" }]);
  const queued = { ...held, billed: true };
  assert.deepEqual(await billing(completed), queued);
  assert.equal((await approve(completed))?.outcome, "insufficient");
  assert.deepEqual(await rewards(completed), []);
  await balance("0.00", "1000.10", 6);
  await grantMore("124.94");
  assert.equal((await approve(completed))?.outcome, "insufficient");
  assert.deepEqual(await rewards(completed), []);
  await balance("124.94", "1000.10", 7);
  await grantMore("0.01");
  assert.equal(await approveRental(db, memberToken, renterId, completed), undefined);
  assert.deepEqual(await billing(completed), queued);
  await balance("124.95", "1000.10", 8);
  const audit = () => db.adminAuditLog.findMany({ where: {
    action: "SIMULATED_RENTAL_APPROVED", targetType: "BOOKING", targetId: completed,
  } });
  assert.deepEqual(await audit(), []);
  assert.deepEqual(await rewards(completed), []);
  const approvals = await Promise.all([approve(completed), approve(completed)]);
  assert.deepEqual(approvals.map(x => x?.outcome).sort(), ["created", "replayed"]);
  assert.deepEqual(approvals.map(x => x?.fee), ["625.00", "625.00"]);
  assert.deepEqual(await billing(completed), { ...queued, approved: true, held: false });
  const awarded = await rewards(completed);
  assert.deepEqual(awarded, [{ user_id: ownerId, points: 2 }, { user_id: renterId, points: 2 }]);
  for (const memberId of [ownerId, renterId]) {
    const deltas = awarded.filter(e => e.user_id === memberId).map(e => e.points);
    assert.equal(scoreHistory(null, deltas).score, 82);
  }
  assert.equal((await approve(completed))?.outcome, "replayed");
  assert.deepEqual(await rewards(completed), awarded);
  assert.deepEqual(await rewards(pending), []);
  assert.deepEqual(await billing(pending), { ...held, disputed: true });
  await balance("0.00", "500.05", 10);
  const movements = (await readWallet(db, renterId, false)).entries
    .filter(e => e.kind !== "GRANT" && e.bookingId === completed)
    .map(e => [e.kind, e.amount]).sort();
  assert.deepEqual(movements, [
    ["DEPOSIT_HOLD", "-500.05"], ["DEPOSIT_RELEASE", "500.05"], ["RENTAL_FEE", "-625.00"],
  ]);
  const owner = await readWallet(db, ownerId, false);
  assert.equal(owner.available, "625.00");
  assert.deepEqual(owner.entries.map(e => [e.kind, e.amount]), [["OWNER_PAYOUT", "625.00"]]);
  const records = await audit();
  assert.equal(records.length, 1);
  assert.equal(records[0].adminId, admin);
  assert.deepEqual(records[0].previousState, { billing: "PENDING_APPROVAL", available: "124.95" });
  assert.deepEqual(records[0].newState, {
    billing: "PAID", available: "0.00", amount: "625.00", depositReleased: "500.05",
    renterId, ownerId, days: 2, extraHours: 2,
  });

  // One millisecond into the next hour rounds time up. Round the total to
  // cents once, since rounding each hourly component would give 108.34.
  const rounded = await request("Hourly rounding", "100.00", null);
  await db.booking.update({ where: { id: rounded }, data: { status: "CONFIRMED" } });
  await inspectRental(rounded, 25 * hour + 1, true);
  assert.deepEqual(await invoice(rounded), [{ days: 1, hours: 2, fee: "108.33", quote: "100.00" }]);
  assert.equal((await approve(rounded))?.outcome, "insufficient");
  await balance("0.00", "500.05", 10);

  await db.authSession.deleteMany({ where: { tokenHash: { in: [hash(token), hash(memberToken)] } } });
  assert.equal(await approve(pending), undefined);
}
