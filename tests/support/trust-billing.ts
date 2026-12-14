import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { Client } from "pg";
import { activateNewBooking } from "../../lib/meetup/enrollment";
import { approveRental, readWallet, recordGrant } from "../../lib/wallet/ledger";
import { historicalMeetupProof } from "./historical-meetup-proof";

// Use the disposable staging app role and the same custody fixtures as ordinary bills.
export async function exerciseTrustBilling(db: PrismaClient, app: Client) {
  // Runtime previews use the very same calculator as completion. Exercise
  // exact database-time boundaries independently of JavaScript Date precision.
  const preview = await app.query(`
    WITH cases(id, elapsed, replacement) AS (VALUES
      (1, interval '24 hours', NULL::interval),
      (2, interval '24 hours 1 microsecond', NULL),
      (3, interval '27 hours', interval '25 hours'),
      (4, interval '27 hours', interval '28 hours'),
      (5, interval '65 hours', NULL),
      (6, interval '15 days', NULL)
    ), origin AS (SELECT timestamp '2025-01-01 00:00' AS confirmed)
    SELECT charge.hours, charge.fee::text, starts_at = confirmed + interval '24 hours' AS grace,
           ends_at <= confirmed + interval '14 days' AS limited
    FROM cases CROSS JOIN origin CROSS JOIN LATERAL manual_panel.late_return_charge(
      300, 500, confirmed, confirmed + elapsed, confirmed + replacement
    ) charge ORDER BY id`);
  assert.deepEqual(preview.rows, [
    [0, "0.00"], [1, "12.50"], [1, "12.50"], [3, "37.50"], [41, "500.00"], [312, "500.00"],
  ].map(([hours, fee]) => ({ hours, fee, grace: true, limited: true })));
  assert.equal((await app.query(`
    SELECT * FROM manual_panel.rental_charge(300, interval '-1 second')`)).rowCount, 0);

  const member = (name: string) => db.user.create({ data: {
    name, email: name + "@example.test", passwordHash: randomUUID(),
  } });
  const { id: ownerId } = await member("cap-owner");
  const { id: renterId } = await member("cap-renter");
  const { id: admin } = await db.user.findFirstOrThrow({ where: { role: "ADMIN" } });
  const hour = 3_600_000;
  const session = async (userId: number) => {
    const value = randomUUID();
    await db.authSession.create({ data: {
      userId, tokenHash: createHash("sha256").update(value).digest("hex"),
      expiresAt: new Date(Date.now() + hour),
    } });
    return value;
  };
  const token = await session(admin);
  const ownerToken = await session(ownerId);
  const renterToken = await session(renterId);
  assert.equal((await recordGrant(db, token, admin, {
    userId: renterId, amount: "1000.00", requestId: randomUUID(), reason: "Billing cap fixture",
  }))?.outcome, "created");
  const { id: meetingStationId } = await db.mrtStation.findFirstOrThrow({ where: { operational: true } });
  // Overdue at review time, with future replacement meetups allowed.
  const startAt = new Date(Date.now() - 26 * hour);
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

  const grace = new Map<number, number>();
  const lateCharge = async (id: number) => {
    const [row] = await db.$queryRaw<{
      due: Date; elapsed: number; hours: number; lateFee: string; total: string;
    }[]>`
      SELECT scheduled_end_at AS due,
             (extract(epoch FROM (date_trunc('milliseconds',late_end_at) -
                  date_trunc('milliseconds',late_start_at))) * 1000)::float8 AS elapsed,
             late_hours AS hours, late_fee::text AS "lateFee", fee::text AS total
      FROM manual_panel.rental_state WHERE booking_id=${id} AND late_fee IS NOT NULL
        AND late_start_at = late_confirmed_at + interval '24 hours'
        AND late_confirmed_at = (SELECT recorded_at AT TIME ZONE 'UTC'
          FROM manual_panel.attendance_action WHERE booking_id=${id} AND stage='RETURN' AND action='RENTER')`;
    return row;
  };

  type Options = {
    reverseBeforeCompletion?: boolean;
    deposit?: string | null;
    price?: string;
    proposal?: { at: number; response?: "ACCEPT" | "DECLINE" };
    dispute?: boolean;
  };
  // A number denotes milliseconds after the end of this decision's grace period.
  const inspect = async (action: "OWNER" | "RENTER", returnAt: Date | number = late, {
    reverseBeforeCompletion, deposit = "50.00", price = "300.00", proposal, dispute,
  }: Options = {}) => {
    const { id: listingId } = await db.listing.create({ data: {
      title: "Billing cap", ownerId, description: "Synthetic fixture", category: "Camping",
      price, deposit: deposit === null ? null : "50.00", condition: "Good", status: "ACTIVE",
      supportedStations: { create: [{ stationId: meetingStationId }] },
      media: { create: [{ kind: "PHOTO", url: "/fixture.jpg", mimeType: "image/jpeg" }] },
    } });
    const bookingId = await db.$transaction(async tx => {
      const booking = await tx.booking.create({ data: {
        listingId, ownerId, renterId, meetingStationId, startAt, endAt,
        status: "PENDING", dailyPrice: price, totalPrice: price, deposit,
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
    // QR records use milliseconds. Truncate the decision only in this fixture
    // so offsets of 0 and 1 bracket the exact microsecond grace boundary.
    const [clock] = await db.$queryRaw<{ ms: number }[]>`
      SELECT floor(extract(epoch FROM recorded_at) * 1000)::float8 AS ms
      FROM manual_panel.attendance_decision WHERE booking_id=${bookingId} AND stage='RETURN'`;
    const graceEnd = clock.ms + 24 * hour;
    grace.set(bookingId, graceEnd);
    const receipt = returnAt instanceof Date ? returnAt : new Date(graceEnd + returnAt);
    if (proposal) {
      const [sent] = await db.$queryRaw<{ result: string }[]>`
        SELECT manual_panel.set_return_plan(${renterToken},${renterId}::int,${bookingId}::int,
          'PROPOSE',0,${new Date(graceEnd + proposal.at).toISOString()}::timestamptz) AS result`;
      assert.equal(sent.result, "created");
      if (proposal.response) {
        const [answered] = await db.$queryRaw<{ result: string }[]>`
          SELECT manual_panel.set_return_plan(${ownerToken},${ownerId}::int,${bookingId}::int,
            ${proposal.response}::text,1,NULL::timestamptz) AS result`;
        assert.equal(answered.result, "created");
      }
    }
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
    if (dispute) {
      await db.$transaction([
        db.dispute.create({ data: {
          bookingId, openedBy: ownerId, reason: "Damage", description: "Synthetic inspection issue",
        } }),
        db.booking.update({ where, data: { status: "DISPUTED" } }),
      ]);
      return bookingId;
    }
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

  assert.equal(await lateCharge(id), undefined);

  // Four late hours at 12.50 would cost 50.00. Only the agreed 45.00
  // deposit can cap the extra, even though the listing still shows 50.00.
  const delayed = await inspect("RENTER", 4 * hour, { deposit: "45.00" });
  const receipt = new Date(grace.get(delayed)! + 4 * hour);
  const charge = { due: endAt, elapsed: 4 * hour, hours: 4, lateFee: "45.00", total: "332.50" };
  assert.deepEqual(await lateCharge(delayed), charge);
  assert.deepEqual(await bill(delayed), { ...capped, cutoff: null, receipt, fee: "332.50" });
  assert.equal((await readWallet(db, renterId, false)).held, "45.00");
  const approvals = await Promise.all([approve(delayed), approve(delayed)]);
  assert.deepEqual(approvals.map(a => a?.outcome).sort(), ["created", "replayed"]);
  assert.ok(approvals.every(a => a?.fee === "332.50"));
  await decide(delayed, "REVERSE");
  assert.deepEqual(await lateCharge(delayed), charge);
  const paid = await readWallet(db, renterId, false);
  assert.equal(paid.held, undefined);
  assert.equal(paid.available, "380.00");
  assert.equal((await readWallet(db, ownerId, false)).available, "620.00");
  assert.deepEqual(paid.entries.filter(e => e.kind !== "GRANT" && e.bookingId === delayed)
    .map(e => [e.kind, e.amount]).sort(), [
    ["DEPOSIT_HOLD", "-45.00"], ["DEPOSIT_RELEASE", "45.00"], ["RENTAL_FEE", "-332.50"],
  ]);
  const approvalsLogged = await db.adminAuditLog.findMany({ where: {
    targetType: "BOOKING", targetId: delayed, action: "SIMULATED_RENTAL_APPROVED",
  } });
  assert.equal(approvalsLogged.length, 1);
  const log = approvalsLogged[0].newState as { lateFee: string; lateHours: number; lateEndAt: string };
  assert.equal(log.lateFee, "45.00");
  assert.equal(log.lateHours, 4);
  assert.equal(Date.parse(log.lateEndAt), +receipt);

  // Additional funds cover the pending deposits in the boundary fixtures.
  assert.equal((await recordGrant(db, token, admin, {
    userId: renterId, amount: "1000.00", requestId: randomUUID(), reason: "Boundary fixtures",
  }))?.outcome, "created");
  const full = { ...capped, hours: 31, fee: "387.50", cutoff: null };
  for (const role of ["OWNER", "RENTER"] as const) {
    const reversed = await inspect(role, late, { reverseBeforeCompletion: true });
    assert.deepEqual(await bill(reversed), full);
    assert.equal(await lateCharge(reversed), undefined);
  }
  // Even an out-of-order historical receipt cannot extend billing to the cap.
  const early = new Date(+pickupAt + 2 * hour);
  for (const role of ["OWNER", "RENTER"] as const) {
    assert.deepEqual(await bill(await inspect(role, early)), {
      ...full, hours: 2, fee: "25.00", receipt: early,
    });
  }

  const noLate = { ...charge, hours: 0, elapsed: 0, lateFee: "0.00", total: "287.50" };
  assert.deepEqual(await lateCharge(await inspect("RENTER", late)), noLate);
  assert.deepEqual(await lateCharge(await inspect("RENTER", 0)), noLate);
  const first = 1;
  assert.deepEqual(await lateCharge(await inspect("RENTER", first)), {
    ...charge, hours: 1, elapsed: first, lateFee: "12.50", total: "300.00",
  });
  assert.deepEqual(await lateCharge(await inspect("RENTER", 4 * hour, { deposit: null })), {
    ...charge, lateFee: "0.00", total: "287.50",
  });

  // A later receipt cannot add hours after an accepted replacement meetup.
  // A proposal alone or one the owner declined has no effect.
  const at = hour + 1;
  const agreed = await inspect("RENTER", 4 * hour, { proposal: { at, response: "ACCEPT" } });
  assert.deepEqual(await lateCharge(agreed), {
    ...charge, hours: 2, elapsed: at, lateFee: "25.00", total: "312.50",
  });
  const sooner = await inspect("RENTER", first, { proposal: { at, response: "ACCEPT" } });
  assert.deepEqual(await lateCharge(sooner), {
    ...charge, hours: 1, elapsed: first, lateFee: "12.50", total: "300.00",
  });
  for (const proposal of [{ at }, { at, response: "DECLINE" as const }]) {
    assert.deepEqual(await lateCharge(await inspect("RENTER", 4 * hour, { proposal })), {
      ...charge, lateFee: "50.00", total: "337.50",
    });
  }

  // A low daily rate exposes the 14-day time limit independently of money.
  const limit = 13 * 24 * hour;
  const prolonged = await inspect("RENTER", limit + 1, { price: "1.00" });
  assert.deepEqual(await lateCharge(prolonged), {
    ...charge, elapsed: limit, hours: 312, lateFee: "13.00", total: "13.96",
  });
  const disputed = await inspect("RENTER", 4 * hour, { dispute: true });
  assert.equal(await bill(disputed), undefined);
  assert.equal((await approve(disputed))?.outcome, "unavailable");
  const [hold] = await db.$queryRaw<{ held: boolean }[]>`
    SELECT held FROM manual_panel.rental_state WHERE booking_id=${disputed}`;
  assert.equal(hold.held, true);
}
