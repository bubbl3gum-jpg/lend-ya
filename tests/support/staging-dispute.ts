import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { Client } from "pg";
import { activateNewBooking } from "../../lib/meetup/enrollment";
import { readWallet, recordGrant } from "../../lib/wallet/ledger";
import { historicalMeetupProof } from "./historical-meetup-proof";
import { withPreparationPhoto } from "./preparation-photo";

type Actor = { id: number; token: string };
type Decision = { action: string; subject: string | null; deduction: number | null; reason: string | null };
type Review = Pick<Decision, "action" | "subject" | "deduction"> & { revision: bigint };

// Both connections use the restricted app role in the disposable staging database.
export async function exerciseDisputes(db: PrismaClient, app: Client) {
  const privilege = await app.query(`SELECT has_table_privilege(current_user,
    'manual_panel.dispute_decision', 'INSERT, UPDATE, DELETE, TRUNCATE') AS writable`);
  assert.deepEqual(privilege.rows, [{ writable: false }]);
  await assert.rejects(app.query("INSERT INTO manual_panel.dispute_decision DEFAULT VALUES"), { code: "42501" });

  const hash = (token: string) => createHash("sha256").update(token).digest("hex");
  const session = async ({ id }: { id: number }, ttl = 3_600_000): Promise<Actor> => {
    const token = randomUUID();
    await db.authSession.create({ data: { userId: id, tokenHash: hash(token), expiresAt: new Date(Date.now() + ttl) } });
    return { id, token };
  };
  const member = async (name: string) => session(await db.user.create({ data: {
    name, email: name + "@example.test", passwordHash: randomUUID(),
  } }));
  const admin = await session(await db.user.findFirstOrThrow({ where: { role: "ADMIN" } }));
  const owner = await member("dispute-owner"), renter = await member("dispute-renter");
  const ownerId = owner.id, renterId = renter.id;
  const { id: meetingStationId } = await db.mrtStation.findFirstOrThrow({ where: { operational: true } });
  assert.equal((await recordGrant(db, admin.token, admin.id, {
    userId: renterId, amount: "1000.00", reason: "Dispute fixture", requestId: randomUUID(),
  }))?.outcome, "created");

  const photo = withPreparationPhoto({}).get("cameraPhoto");
  assert.ok(photo instanceof Blob);
  const data = new Uint8Array(await photo.arrayBuffer());
  const pgClock = (instant: Date) => new Date(instant.toISOString().slice(0, -1));
  const startAt = new Date("2025-01-10T12:30Z"), endAt = new Date("2025-01-10T14:30Z");
  const open = async (stage: "IN_USE" | "RETURN_PENDING" | "INSPECTION" | "PROBLEM") => {
    const { id: listingId } = await db.listing.create({ data: {
      ownerId, title: "Tent " + stage, description: "Synthetic dispute fixture", category: "Camping",
      price: "12.00", deposit: "25.00", condition: "Good", status: "ACTIVE",
      supportedStations: { create: [{ stationId: meetingStationId }] },
      media: { create: [{ kind: "PHOTO", url: "/fixture.jpg", mimeType: "image/jpeg" }] },
    } });
    const bookingId = await db.$transaction(async tx => {
      const booking = await tx.booking.create({ data: {
        listingId, ownerId, renterId, meetingStationId, startAt, endAt,
        status: "PENDING", dailyPrice: "12.00", totalPrice: "12.00", deposit: "25.00",
      } });
      await activateNewBooking(tx, booking);
      return booking.id;
    });
    const where = { id: bookingId };
    await db.booking.update({ where, data: { status: "CONFIRMED" } });
    await db.bookingEvidencePhoto.create({ data: {
      bookingId, uploaderId: ownerId, stage: "HANDOFF_OWNER", preparationRole: "CAMERA", mimeType: "image/png", data,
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
    if (stage !== "IN_USE") {
      await db.return.create({ data: {
        bookingId, timestamp: new Date(+endAt - 60_000), initiatedBy: renterId, returnConfirmed: true,
      } });
      await db.booking.update({ where, data: { status: "RETURN_PENDING" } });
    }
    if (stage === "INSPECTION" || stage === "PROBLEM") {
      await historicalMeetupProof(app, bookingId, ownerId, renterId, "RETURN", pgClock(endAt));
      await db.booking.update({ where, data: { status: "INSPECTION" } });
    }
    if (stage === "PROBLEM") {
      await db.return.update({ where: { bookingId }, data: {
        inspectedBy: ownerId, inspectedAt: new Date(+endAt + 60_000), inspectionAccepted: false,
        inspectionChecklist: {
          matchesItem: "yes", visuallyInspected: "yes", damageDocumented: "yes",
          accessoriesChecked: "yes", functionTested: "not_applicable",
        },
      } });
    }
    const [dispute] = await db.$transaction([
      db.dispute.create({ data: { bookingId, openedBy: ownerId, reason: "Damage", description: "Synthetic tent damage" } }),
      db.booking.update({ where, data: { status: "DISPUTED" } }),
    ]);
    return dispute;
  };

  const decide = async (actor: Actor, id: number, revision: bigint, decision: Decision) => {
    const { action, subject, deduction, reason } = decision;
    const [row] = await db.$queryRaw<{ result: string }[]>`
      SELECT manual_panel.decide_dispute(${actor.token}::text, ${actor.id}::int, ${id}::int,
        ${revision}::bigint, ${action}::text, ${subject}::text, ${deduction}::int, ${reason}::text) AS result`;
    return row.result;
  };
  const review = async (id: number) => {
    const [row] = await db.$queryRaw<Review[]>`
      SELECT revision, action, subject, deduction FROM manual_panel.dispute_review WHERE dispute_id = ${id}`;
    assert.equal(typeof row.revision, "bigint");
    return row;
  };
  const points = (bookingId: number) => db.$queryRaw<unknown[]>`
    SELECT stage, user_id, points FROM manual_panel.trust_event WHERE booking_id = ${bookingId}`;
  const audits = (id: number) => db.adminAuditLog.findMany({
    where: { targetType: "DISPUTE", targetId: id, action: "DISPUTE_RESOLVED" }, select: { adminId: true },
  });
  const preserved = async (bookingId: number) => ({
    custody: await db.$queryRaw<unknown[]>`
      SELECT "pickupAt", "receivedAt", "pickupProvenance", "receiptProvenance", submitted, inspected, "inspectionAccepted", ambiguous
      FROM "RentalCustody" WHERE "bookingId" = ${bookingId}`,
    handoff: await db.handoff.findUniqueOrThrow({ where: { bookingId } }),
    returned: await db.return.findUnique({ where: { bookingId } }),
    owner: await readWallet(db, ownerId, false), renter: await readWallet(db, renterId, false),
  });
  const dismiss = { action: "DISMISS", subject: null, deduction: 0, reason: "No fault established." };
  const confirm = { action: "CONFIRM", subject: "RENTER", deduction: 7, reason: "Damage documented.".padEnd(500, "X") };
  for (const [stage, decision, expected] of [
    ["IN_USE", dismiss, "IN_USE"],
    ["RETURN_PENDING", { ...confirm, subject: "OWNER", deduction: 1 }, "RETURN_PENDING"],
    ["INSPECTION", { ...confirm, deduction: 100 }, "INSPECTION"],
    ["PROBLEM", confirm, "ADMIN_CLOSED"],
  ] as const) {
    const dispute = await open(stage);
    const { id, bookingId } = dispute;
    // A new evidence row after the first review invalidates that revision.
    if (stage === "PROBLEM") {
      const stale = await review(id);
      await db.bookingEvidencePhoto.create({ data: {
        bookingId, uploaderId: ownerId, stage: "INSPECTION_OWNER", mimeType: "image/png", data,
      } });
      assert.ok((await review(id)).revision > stale.revision);
      assert.equal(await decide(admin, id, stale.revision, decision), "conflict");
      assert.deepEqual(await points(bookingId), []);
      assert.deepEqual(await audits(id), []);
    }
    const { revision } = await review(id);
    const before = await preserved(bookingId);
    const submit = () => decide(admin, id, revision, decision);
    if (stage === "IN_USE") {
      const outsider = await member("dispute-outsider");
      const expired = await session(admin, -60_000);
      const revoked = await session(admin);
      await db.authSession.deleteMany({ where: { tokenHash: hash(revoked.token) } });
      for (const actor of [owner, renter, outsider, expired, revoked, { ...admin, token: renter.token }]) {
        assert.equal(await decide(actor, id, revision, confirm), "denied");
      }
      for (const invalid of [
        { ...dismiss, subject: "RENTER" }, { ...dismiss, deduction: 1 }, { ...confirm, action: "UNKNOWN" },
        { ...confirm, subject: "OTHER" }, { ...confirm, subject: null },
        ...[null, -1, 0, 101].map(deduction => ({ ...confirm, deduction })),
        ...[null, "", " \t", "X".repeat(501)].map(reason => ({ ...confirm, reason })),
      ]) assert.equal(await decide(admin, id, revision, invalid), "invalid");
      assert.equal(await decide(admin, id, revision + BigInt(1), confirm), "conflict");
      assert.equal(await decide(admin, 2147483647, revision, confirm), "unavailable");
      assert.deepEqual(await db.dispute.findUniqueOrThrow({ where: { id } }), dispute);
      assert.deepEqual(await audits(id), []);
      assert.deepEqual(await points(bookingId), []);
      assert.deepEqual(await preserved(bookingId), before);
    }

    assert.deepEqual((await Promise.all([submit(), submit()])).sort(), ["created", "replayed"]);
    assert.equal(await submit(), "replayed");
    assert.equal(await decide(renter, id, revision, decision), "denied");
    assert.equal(await decide(admin, id, revision, decision.action === "DISMISS" ? confirm : dismiss), "conflict");
    assert.equal(await decide(admin, id, revision, { ...decision, reason: "New explanation" }), "conflict");
    const result = await review(id);
    const { action, subject, deduction, reason } = decision;
    assert.equal(result.action, action);
    assert.equal(result.subject, subject);
    assert.equal(result.deduction, deduction);
    const resolved = await db.dispute.findUniqueOrThrow({ where: { id }, include: { booking: true } });
    assert.equal(resolved.status, "RESOLVED");
    assert.equal(resolved.resolvedBy, admin.id);
    assert.ok(resolved.resolvedAt);
    assert.equal(resolved.decisionSummary, reason);
    assert.equal(resolved.booking.status, expected);
    assert.deepEqual(await points(bookingId), subject === null ? [] : [
      { stage: "DISPUTE", user_id: subject === "OWNER" ? ownerId : renterId, points: -deduction },
    ]);
    assert.deepEqual(await audits(id), [{ adminId: admin.id }]);
    assert.deepEqual(await preserved(bookingId), before);
    assert.deepEqual(await db.$queryRaw`
      SELECT held, disputed, completed_at, approved_at FROM manual_panel.rental_state WHERE booking_id = ${bookingId}`,
      [{ held: true, disputed: false, completed_at: null, approved_at: null }]);
  }
}
