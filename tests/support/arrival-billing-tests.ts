import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { Client } from "pg";
import { activateNewBooking } from "../../lib/meetup/enrollment";
import { arrivalCharges } from "../../lib/wallet/arrival";
import { approveRental, readWallet, recordGrant } from "../../lib/wallet/ledger";
import type { RentalBilling } from "../../lib/wallet/types";
import { historicalMeetupProof } from "./historical-meetup-proof";
import { withPreparationPhoto } from "./preparation-photo";

// The local cluster's owner supplies controlled arrival times. The ordinary
// application role creates the rental, custody records, inspection and payment.
export async function exerciseArrivalBilling(db: PrismaClient, app: Client, schemaOwner: Client) {
  const hour = 3_600_000;
  const { id: admin } = await db.user.findFirstOrThrow({ where: { role: "ADMIN" } });
  const member = (name: string) => db.user.create({ data: {
    name, email: name + "@example.test", passwordHash: randomUUID(),
  } });
  const { id: ownerId } = await member("arrival-bill-owner");
  const { id: renterId } = await member("arrival-bill-renter");
  const token = randomUUID();
  await db.authSession.create({ data: {
    userId: admin, tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + hour),
  } });
  assert.equal((await recordGrant(db, token, admin, {
    userId: renterId, amount: "5000.00", reason: "Arrival billing fixture", requestId: randomUUID(),
  }))?.outcome, "created");
  const { id: meetingStationId } = await db.mrtStation.findFirstOrThrow({ where: { operational: true } });
  const photo = withPreparationPhoto({}).get("cameraPhoto");
  assert.ok(photo instanceof Blob);
  const data = new Uint8Array(await photo.arrayBuffer());
  const now = (await app.query("SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::float8 AS ms")).rows[0].ms;
  const endAt = new Date(now - 4 * hour);
  const startAt = new Date(+endAt - 24 * hour);
  const receivedAt = new Date(+endAt + 3 * hour);
  const pgClock = (d: Date) => new Date(d.toISOString().slice(0, -1));
  const approve = (id: number) => approveRental(db, token, admin, id);
  const bonus = async (id: number) => (await app.query(
    "SELECT user_id,points FROM manual_panel.trust_event WHERE booking_id=$1 AND stage='COMPLETE' ORDER BY user_id", [id],
  )).rows;
  const bill = async (id: number) => {
    const [row] = await db.$queryRaw<{
      fee: string; held: boolean; arrival: NonNullable<RentalBilling["arrival"]>;
      receipt: Date; legacyLate: string | null; approved: boolean;
    }[]>`
      SELECT fee::text, held, received_at AS receipt, late_fee::text AS "legacyLate",
             approved_at IS NOT NULL AS approved, a.arrival
        FROM manual_panel.rental_state JOIN ${await arrivalCharges(db)} a USING (booking_id)
       WHERE booking_id=${id} AND completed_at IS NOT NULL AND clean`;
    assert.ok(row);
    assert.equal(row.legacyLate, null);
    assert.deepEqual(row.receipt, receivedAt);
    return row;
  };

  const complete = async (offset: number | null, deposit: string | null = "500.00", incident = false) => {
    const { id: listingId } = await db.listing.create({ data: {
      ownerId, title: "Arrival fixture", description: "Synthetic tent", category: "Camping",
      price: "300.00", deposit, condition: "Good", status: "ACTIVE",
      supportedStations: { create: [{ stationId: meetingStationId }] },
      media: { create: [{ kind: "PHOTO", url: "/fixture.jpg", mimeType: "image/jpeg" }] },
    } });
    const bookingId = await db.$transaction(async tx => {
      const b = await tx.booking.create({ data: {
        listingId, ownerId, renterId, meetingStationId, startAt, endAt, status: "PENDING",
        dailyPrice: "300.00", totalPrice: "300.00", deposit,
      } });
      await activateNewBooking(tx, b);
      return b.id;
    });
    const where = { id: bookingId };
    await db.booking.update({ where, data: { status: "CONFIRMED" } });
    await db.bookingEvidencePhoto.create({ data: {
      bookingId, uploaderId: ownerId, stage: "HANDOFF_OWNER", mimeType: "image/png", data, preparationRole: "CAMERA",
    } });
    await db.handoff.create({ data: {
      bookingId, timestamp: new Date(+startAt - 60_000), performedBy: ownerId, ownerConditionConfirmed: true,
    } });
    await db.booking.update({ where, data: { status: "HANDOFF_PENDING" } });
    await historicalMeetupProof(app, bookingId, ownerId, renterId, "PICKUP", pgClock(startAt));
    await db.handoff.update({ where: { bookingId }, data: {
      confirmedBy: renterId, conditionConfirmed: true, confirmedAt: startAt,
    } });
    await db.booking.update({ where, data: { status: "IN_USE" } });
    // The independent appointment tests cover bilateral authorization. Here,
    // place the approved appointment exactly at the simulated first GPS time.
    if (offset !== null) {
      const updated = await schemaOwner.query(`UPDATE manual_panel.return_policy
        SET due_at=original_due_at + $2 * interval '1 millisecond',
            renter_at=original_due_at + $2 * interval '1 millisecond' WHERE booking_id=$1`, [bookingId, offset]);
      assert.equal(updated.rowCount, 1);
    }
    if (incident) {
      await schemaOwner.query(`UPDATE manual_panel.return_policy SET incident='OWNER_SILENCE',
        escalated_at=clock_timestamp() AT TIME ZONE 'UTC' WHERE booking_id=$1`, [bookingId]);
    }
    assert.equal((await approve(bookingId))?.outcome, "unavailable");
    await db.return.create({ data: {
      bookingId, timestamp: new Date(+receivedAt - 60_000), initiatedBy: renterId, returnConfirmed: true,
    } });
    await db.booking.update({ where, data: { status: "RETURN_PENDING" } });
    await historicalMeetupProof(app, bookingId, ownerId, renterId, "RETURN", pgClock(receivedAt),
      offset === null ? "TEST_LOCATION" : "LOCATION");
    await db.booking.update({ where, data: { status: "INSPECTION" } });
    assert.equal((await approve(bookingId))?.outcome, "unavailable");
    const inspectedAt = new Date(+receivedAt + 60_000);
    await db.$transaction([
      db.return.update({ where: { bookingId }, data: {
        inspectedAt, inspectedBy: ownerId, inspectionAccepted: true, confirmedAt: inspectedAt,
        confirmedBy: ownerId, conditionConfirmed: true,
      } }),
      db.booking.update({ where, data: { status: "COMPLETED" } }),
    ]);
    return bookingId;
  };

  // The renter waits five hours after an early, mutually agreed arrival.
  const early = await complete(-2 * hour);
  assert.deepEqual((await bill(early)).arrival, {
    baseEndAt: new Date(+endAt - 2 * hour).toISOString(), extraStartAt: null, extraEndAt: null,
    incidentOpen: false, blocked: false,
  });
  assert.equal((await bill(early)).fee, "275.00");
  assert.equal((await readWallet(db, renterId, false)).held, "500.00");
  assert.deepEqual(await bonus(early), []);
  assert.equal(await approveRental(db, randomUUID(), admin, early), undefined);
  assert.deepEqual((await Promise.all([approve(early), approve(early)])).map(r => r?.outcome).sort(), ["created", "replayed"]);
  assert.deepEqual(await bonus(early), [{ user_id: ownerId, points: 2 }, { user_id: renterId, points: 2 }]);
  const wallet = await readWallet(db, renterId, false);
  assert.equal(wallet.available, "4725.00");
  assert.equal(wallet.held, undefined);
  assert.equal((await readWallet(db, ownerId, false)).available, "275.00");

  const grace = await complete(hour);
  assert.equal((await bill(grace)).fee, "300.00");
  assert.equal((await bill(grace)).arrival.extraStartAt, null);
  assert.equal((await approve(grace))?.outcome, "created");

  // An exact millisecond beyond grace is retained, never rounded or priced.
  // Even a later agreed appointment cannot move the original grace deadline.
  for (const [offset, deposit] of [[hour + 1, "500.00"], [2 * hour, null], [null, "500.00"]] as const) {
    const id = await complete(offset, deposit);
    const row = await bill(id);
    assert.equal(row.fee, "300.00");
    assert.deepEqual(row.arrival, {
      baseEndAt: endAt.toISOString(), extraStartAt: new Date(+endAt + hour).toISOString(),
      extraEndAt: (offset === null ? receivedAt : new Date(+endAt + offset)).toISOString(),
      incidentOpen: false, blocked: true,
    });
    const before = await readWallet(db, renterId, false);
    assert.equal((await approve(id))?.outcome, "unavailable");
    await assert.rejects(app.query("SELECT * FROM manual_panel.approve_rental_v1($1,$2,$3)",
      [token, admin, id]), { code: "42501" });
    // A stale writer, even called as fixture owner, cannot bypass the gate.
    await assert.rejects(schemaOwner.query("SELECT * FROM manual_panel.approve_rental_v1($1,$2,$3)",
      [token, admin, id]), { code: "HL001" });
    assert.equal((await bill(id)).held, deposit !== null);
    assert.equal((await bill(id)).approved, false);
    assert.deepEqual(await readWallet(db, renterId, false), before);
    assert.deepEqual(await bonus(id), []);
  }

  // Isolate the incident gate from late time. The arrival itself is on time.
  const incident = await complete(0, "500.00", true);
  assert.equal((await bill(incident)).arrival.incidentOpen, true);
  assert.equal((await approve(incident))?.outcome, "unavailable");
  assert.equal((await bill(incident)).held, true);
  assert.deepEqual(await bonus(incident), []);
}
