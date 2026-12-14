import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { Client } from "pg";
import { activateNewBooking } from "../../lib/meetup/enrollment";
import { approveRental, readWallet, recordGrant } from "../../lib/wallet/ledger";
import { historicalMeetupProof } from "./historical-meetup-proof";

// Use the disposable staging app role and the same custody fixtures as ordinary bills.
export async function exerciseTrustBilling(db: PrismaClient, app: Client) {
  const member = (name: string) => db.user.create({ data: {
    name, email: name + "@example.test", passwordHash: randomUUID(),
  } });
  const { id: ownerId } = await member("cap-owner");
  const { id: renterId } = await member("cap-renter");
  const { id: admin } = await db.user.findFirstOrThrow({ where: { role: "ADMIN" } });
  const token = randomUUID();
  const hour = 3_600_000;
  await db.authSession.create({ data: {
    userId: admin, tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + hour),
  } });
  assert.equal((await recordGrant(db, token, admin, {
    userId: renterId, amount: "1000.00", requestId: randomUUID(), reason: "Billing cap fixture",
  }))?.outcome, "created");
  const { id: meetingStationId } = await db.mrtStation.findFirstOrThrow({ where: { operational: true } });
  const startAt = new Date("2025-01-15T08:00Z");
  const endAt = new Date(+startAt + 24 * hour);
  const pickupAt = new Date(+startAt + 2 * hour - 1);
  const late = new Date(+pickupAt + 30 * hour + 1);
  const pgClock = (instant: Date) => new Date(instant.toISOString().slice(0, -1));
  const approve = (id: number) => approveRental(db, token, admin, id);
  const decide = async (id: number, action: "OWNER" | "RENTER" | "REVERSE") => {
    const [row] = await db.$queryRaw<{ result: string }[]>`
      SELECT manual_panel.record_attendance(${token}::text, ${admin}::int, ${id}::int,
        'RETURN', ${action}::text, 'Synthetic attendance review', 'both:00') AS result`;
    assert.equal(row.result, "created");
  };
  const bill = async (id: number) => {
    const [row] = await db.$queryRaw<{
      hours: number; fee: string; held: boolean; pickup: Date; receipt: Date; cutoff: Date | null;
    }[]>`
      SELECT days * 24 + extra_hours AS hours, fee::text, held, pickup_at AS pickup,
             received_at AS receipt, owner_cutoff_at AS cutoff
      FROM manual_panel.rental_state WHERE booking_id=${id} AND completed_at IS NOT NULL`;
    return row;
  };

  const inspect = async (action: "OWNER" | "RENTER", receipt = late, reverseBeforeCompletion = false) => {
    const { id: listingId } = await db.listing.create({ data: {
      title: "Billing cap", ownerId, description: "Synthetic fixture", category: "Camping",
      price: "300.00", deposit: "50.00", condition: "Good", status: "ACTIVE",
      supportedStations: { create: [{ stationId: meetingStationId }] },
      media: { create: [{ kind: "PHOTO", url: "/fixture.jpg", mimeType: "image/jpeg" }] },
    } });
    const bookingId = await db.$transaction(async tx => {
      const booking = await tx.booking.create({ data: {
        listingId, ownerId, renterId, meetingStationId, startAt, endAt,
        status: "PENDING", dailyPrice: "300.00", totalPrice: "300.00", deposit: "50.00",
      } });
      await activateNewBooking(tx, booking);
      return booking.id;
    });
    const where = { id: bookingId };
    await db.booking.update({ where, data: { status: "CONFIRMED" } });
    await db.handoff.create({ data: {
      bookingId, timestamp: new Date(+pickupAt - 60_000), performedBy: ownerId, ownerConditionConfirmed: true,
    } });
    await db.booking.update({ where, data: { status: "HANDOFF_PENDING" } });
    await historicalMeetupProof(app, bookingId, ownerId, renterId, "PICKUP", pgClock(pickupAt));
    await db.handoff.update({ where: { bookingId }, data: {
      confirmedBy: renterId, conditionConfirmed: true, confirmedAt: pickupAt,
    } });
    await db.booking.update({ where, data: { status: "IN_USE" } });
    await decide(bookingId, action);
    assert.equal(await bill(bookingId), undefined);
    assert.equal((await approve(bookingId))?.outcome, "unavailable");
    await db.return.create({ data: {
      bookingId, timestamp: new Date(+receipt - 60_000), initiatedBy: renterId, returnConfirmed: true,
    } });
    await db.booking.update({ where, data: { status: "RETURN_PENDING" } });
    await historicalMeetupProof(app, bookingId, ownerId, renterId, "RETURN", pgClock(receipt));
    await db.booking.update({ where, data: { status: "INSPECTION" } });
    assert.equal(await bill(bookingId), undefined);
    assert.equal((await approve(bookingId))?.outcome, "unavailable");
    if (reverseBeforeCompletion) await decide(bookingId, "REVERSE");
    const inspectedAt = new Date(+receipt + hour);
    await db.$transaction([
      db.return.update({ where: { bookingId }, data: {
        inspectedAt, inspectedBy: ownerId, inspectionAccepted: true,
        confirmedBy: ownerId, confirmedAt: inspectedAt, conditionConfirmed: true,
      } }),
      db.booking.update({ where, data: { status: "COMPLETED" } }),
    ]);
    return bookingId;
  };

  // Actual duration is 30h + 1ms. The owner cap uses the verified pickup,
  // leaving 22h + 1ms billable, rather than the quoted 24h.
  const id = await inspect("OWNER");
  const capped = { hours: 23, fee: "287.50", held: true, pickup: pickupAt, receipt: late, cutoff: endAt };
  assert.deepEqual(await bill(id), capped);
  assert.equal((await readWallet(db, renterId, false)).held, "50.00");
  assert.equal((await readWallet(db, ownerId, false)).available, "0.00");
  await decide(id, "REVERSE");
  assert.deepEqual(await bill(id), capped);
  assert.deepEqual(await approve(id), { outcome: "created", fee: "287.50" });
  assert.deepEqual(await approve(id), { outcome: "replayed", fee: "287.50" });
  assert.deepEqual(await bill(id), { ...capped, held: false });
  const renter = await readWallet(db, renterId, false);
  assert.equal(renter.held, undefined);
  assert.equal(renter.available, "712.50");
  assert.equal((await readWallet(db, ownerId, false)).available, "287.50");
  const audit = await db.adminAuditLog.findFirstOrThrow({ where: {
    targetType: "BOOKING", targetId: id, action: "SIMULATED_RENTAL_APPROVED",
  } });
  const state = audit.newState as { ownerCutoffAt: string };
  assert.equal(Date.parse(state.ownerCutoffAt), +endAt);

  const full = { ...capped, hours: 31, fee: "387.50", cutoff: null };
  assert.deepEqual(await bill(await inspect("RENTER")), full);
  assert.deepEqual(await bill(await inspect("OWNER", late, true)), full);
  // Even an out-of-order historical receipt cannot extend billing to the cap.
  const early = new Date(+pickupAt + 2 * hour);
  assert.deepEqual(await bill(await inspect("OWNER", early)), {
    ...full, hours: 2, fee: "25.00", receipt: early,
  });
}
