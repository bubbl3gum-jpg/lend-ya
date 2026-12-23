import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { Client } from "pg";
import { activateNewBooking } from "../../lib/meetup/enrollment";
import { GRACE_MINUTES, NO_SHOW_POINTS, OWNER_RETURN_POINTS, REWARD_POINTS, type Stage } from "../../lib/trust/policy";
import { countTrustReviews, writeAttendance } from "../../lib/trust/ledger";
import { approveRental, readWallet, recordGrant } from "../../lib/wallet/ledger";
import { historicalMeetupProof } from "./historical-meetup-proof";
import { withPreparationPhoto } from "./preparation-photo";

type Actor = { id: number; token: string };

// All actions use the restricted app login. Only the disposable database suite
// supplies an owner connection to backdate its synthetic attendance timestamps.
export async function exerciseTrust(db: PrismaClient, app: Client, clockOwner?: Client) {
  const privileges = await app.query(`SELECT has_table_privilege(current_user,
    'manual_panel.attendance_stage', 'INSERT, UPDATE, DELETE, TRUNCATE') AS stage,
    has_table_privilege(current_user, 'manual_panel.attendance_action', 'INSERT, UPDATE, DELETE, TRUNCATE') AS action,
    has_table_privilege(current_user, 'manual_panel.trust_completion', 'INSERT, UPDATE, DELETE, TRUNCATE') AS completion,
    has_table_privilege(current_user, 'manual_panel.trust_event', 'INSERT, UPDATE, DELETE, TRUNCATE') AS event,
    has_table_privilege(current_user, 'manual_panel.return_follow_up_event', 'INSERT, UPDATE, DELETE, TRUNCATE') AS followup`);
  assert.deepEqual(privileges.rows, [{ stage: false, action: false, completion: false, event: false, followup: false }]);
  await assert.rejects(app.query("INSERT INTO manual_panel.return_follow_up_event DEFAULT VALUES"), { code: "42501" });
  await assert.rejects(app.query("SELECT reference FROM manual_panel.return_follow_up_event"), { code: "42501" });
  const member = async (name: string) => db.user.create({ data: {
    name, email: name + "@example.test", passwordHash: randomUUID(),
  } });
  const session = async ({ id }: { id: number }): Promise<Actor> => {
    const token = randomUUID();
    await db.authSession.create({ data: {
      userId: id, tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 3_600_000),
    } });
    return { id, token };
  };
  const admin = await session(await db.user.findFirstOrThrow({ where: { role: "ADMIN" } }));
  const owner = await session(await member("trust-owner"));
  const renter = await session(await member("trust-renter"));
  const stranger = await session(await member("trust-outsider"));
  const ownerId = owner.id, renterId = renter.id;
  const { id: meetingStationId } = await db.mrtStation.findFirstOrThrow({ where: { operational: true } });
  assert.equal((await recordGrant(db, admin.token, admin.id, {
    userId: renterId, amount: "1000.00", reason: "Attendance fixture", requestId: randomUUID(),
  }))?.outcome, "created");

  const grace = GRACE_MINUTES * 60_000;
  const hour = 3_600_000;
  const pickupLate = new Date(Date.now() - grace - 2 * hour);
  const late = new Date(Date.now() - 25 * hour);
  const request = async (title: string, startAt = late) => {
    const { id: listingId } = await db.listing.create({ data: {
      ownerId, title, description: "Synthetic attendance fixture", category: "Camping",
      price: "12.00", deposit: "25.00", condition: "Good", status: "ACTIVE",
      supportedStations: { create: [{ stationId: meetingStationId }] },
      media: { create: [{ kind: "PHOTO", url: "/fixture.jpg", mimeType: "image/jpeg" }] },
    } });
    return db.$transaction(async tx => {
      const booking = await tx.booking.create({ data: {
        listingId, ownerId, renterId, meetingStationId, startAt, endAt: new Date(+startAt + hour),
        status: "PENDING", dailyPrice: "12.00", totalPrice: "12.00", deposit: "25.00",
      } });
      await activateNewBooking(tx, booking);
      return booking.id;
    });
  };
  const accept = (id: number) => db.booking.update({ where: { id }, data: { status: "CONFIRMED" } });
  const stage = (id: number) => db.$queryRaw<unknown[]>`
    SELECT stage, due_at, reviewable FROM manual_panel.attendance_stage WHERE booking_id = ${id}`;
  const queue = (id: number) => db.$queryRaw<unknown[]>`
    SELECT stage,outstanding,action,open_dispute_id IS NOT NULL AS disputed
      FROM manual_panel.attendance_queue WHERE booking_id=${id}`;
  const points = (id: number) => db.$queryRaw<unknown[]>`
    SELECT stage, user_id, points FROM manual_panel.trust_event WHERE booking_id = ${id} ORDER BY user_id`;
  const record = async (actor: Actor, id: number, phase: Stage, action: string,
    review: string | null = null, note = "Synthetic account of the meeting") => {
    const row = await writeAttendance(db, actor.token, actor.id, id, phase, action, note, review);
    return row.result;
  };
  const followUp = async (actor: Actor, id: number, action: string, reference: string | null = null) => {
    const [row] = await db.$queryRaw<{ result: string }[]>`
      SELECT manual_panel.return_follow_up(${actor.token}::text, ${actor.id}::int, ${id}::int,
        ${action}::text, ${reference}::text) AS result`;
    return row.result;
  };
  const followUpStatus = async (actor: Actor, id: number) => {
    const [row] = await db.$queryRaw<{ status: Record<string, string | null> | null }[]>`
      SELECT manual_panel.return_follow_up_status(${actor.token}::text, ${actor.id}::int, ${id}::int) AS status`;
    return row.status;
  };
  const audit = (id: number) => db.adminAuditLog.findMany({
    where: { targetType: "BOOKING", targetId: id }, orderBy: { id: "asc" },
  });
  const snapshot = async (id: number) => ({
    booking: await db.booking.findUniqueOrThrow({ where: { id }, include: {
      handoff: true, return: true, disputes: true, meetup: true,
    } }),
    custody: await db.$queryRaw<unknown[]>`SELECT * FROM "RentalCustody" WHERE "bookingId" = ${id}`,
    billing: await db.$queryRaw<unknown[]>`SELECT * FROM manual_panel.rental_state WHERE booking_id = ${id}`,
    renter: await readWallet(db, renterId, false), owner: await readWallet(db, ownerId, false),
  });

  // Nothing ages an unaccepted request into an incident. No review before grace.
  const later = new Date(Date.now() + hour);
  const future = await request("Upcoming pickup", later);
  await accept(future);
  assert.deepEqual(await stage(future), [{ stage: "PICKUP", due_at: later, reviewable: false }]);
  assert.deepEqual(await queue(future), []);
  const recent = new Date(Date.now() - grace / 2);
  const waiting = await request("Within grace", recent);
  await accept(waiting);
  assert.deepEqual(await stage(waiting), [{ stage: "PICKUP", due_at: recent, reviewable: false }]);
  assert.equal(await record(admin, waiting, "PICKUP", "RENTER", "both:00"), "unavailable");
  await db.booking.update({ where: { id: waiting }, data: { status: "CANCELLED", cancelledBy: ownerId } });
  assert.deepEqual(await stage(waiting), []);
  const id = await request("Past pickup", pickupLate);
  assert.deepEqual(await stage(id), []);
  await accept(id);
  assert.deepEqual(await stage(id), [{ stage: "PICKUP", due_at: pickupLate, reviewable: true }]);
  const before = await snapshot(id);
  const revoked = await session(admin);
  await db.authSession.deleteMany({ where: { tokenHash: createHash("sha256").update(revoked.token).digest("hex") } });
  assert.equal(await record(revoked, id, "PICKUP", "DISMISS"), "denied");
  assert.equal(await record(stranger, id, "PICKUP", "NOTE"), "denied");
  assert.equal(await record({ ...admin, token: renter.token }, id, "PICKUP", "OWNER", "both:00"), "denied");
  assert.equal(await record(owner, id, "PICKUP", "RENTER", "both:00"), "denied");
  assert.equal(await record(renter, id, "PICKUP", "DISMISS"), "denied");
  assert.equal(await record(owner, id, "PICKUP", "NOTE", null, " "), "invalid");
  assert.equal(await record(admin, id, "PICKUP", "REVERSE"), "unavailable");
  assert.equal(await record(owner, id, "PICKUP", "NOTE"), "created");
  assert.equal(await record(owner, id, "PICKUP", "NOTE"), "replayed");
  assert.equal(await record(owner, id, "PICKUP", "NOTE", null, "Different account"), "conflict");
  assert.equal(await record(admin, id, "PICKUP", "RENTER"), "conflict");
  assert.equal(await record(admin, id, "PICKUP", "RENTER", "both:00"), "conflict");
  assert.equal(await record(renter, id, "PICKUP", "NOTE"), "created");
  assert.equal(await record(admin, id, "PICKUP", "RENTER", "both:10"), "conflict");
  assert.deepEqual(await points(id), []);
  assert.deepEqual(await audit(id), []);

  const uphold = () => record(admin, id, "PICKUP", "RENTER", "both:11");
  assert.deepEqual((await Promise.all([uphold(), uphold()])).sort(), ["created", "replayed"]);
  assert.equal(await record(admin, id, "PICKUP", "OWNER", "both:11"), "conflict");
  assert.deepEqual(await stage(id), []);
  assert.deepEqual(await points(id), [{ stage: "PICKUP", user_id: renterId, points: -NO_SHOW_POINTS }]);
  assert.equal(await followUp(admin, id, "CONTACTED"), "unavailable");
  assert.equal(await record(renter, id, "PICKUP", "REVERSE"), "denied");
  assert.equal(await record(admin, id, "PICKUP", "REVERSE"), "created");
  assert.equal(await record(admin, id, "PICKUP", "REVERSE"), "replayed");
  assert.deepEqual(await points(id), []);
  const trail = await audit(id);
  assert.deepEqual(trail.map(row => row.adminId), [admin.id, admin.id]);
  assert.deepEqual(trail.map(row => row.action), ["HANDOFF_ATTENDANCE_RENTER", "HANDOFF_ATTENDANCE_REVERSE"]);
  assert.deepEqual(trail[0].newState, { stage: "PICKUP", decision: "RENTER", memberId: renterId, review: "both:11" });
  assert.deepEqual(trail[1].previousState, { stage: "PICKUP", decision: "RENTER" });
  assert.deepEqual(await stage(id), []);
  assert.deepEqual(await snapshot(id), before);

  // Use the custody suite's timestamped synthetic QR records and images.
  // pg writes local time to timestamp columns. Match Prisma's UTC wall clock.
  const pgClock = (instant: Date) => new Date(instant.toISOString().slice(0, -1));
  const image = withPreparationPhoto({}).get("cameraPhoto");
  assert.ok(image instanceof Blob);
  const data = new Uint8Array(await image.arrayBuffer());
  const evidence = (bookingId: number, uploaderId: number, phase: string) =>
    db.bookingEvidencePhoto.create({ data: {
      bookingId, uploaderId, stage: phase, mimeType: "image/png", data,
      preparationRole: phase === "HANDOFF_OWNER" ? "CAMERA" : null,
    } });
  const pickup = async (bookingId: number, pickupAt = late) => {
    const where = { id: bookingId };
    await accept(bookingId);
    await evidence(bookingId, ownerId, "HANDOFF_OWNER");
    await db.handoff.create({ data: {
      bookingId, timestamp: new Date(+pickupAt - 60_000), performedBy: ownerId, ownerConditionConfirmed: true,
    } });
    await db.booking.update({ where, data: { status: "HANDOFF_PENDING" } });
    await historicalMeetupProof(app, bookingId, ownerId, renterId, "PICKUP", pgClock(pickupAt));
    await evidence(bookingId, renterId, "HANDOFF_BORROWER");
    await db.handoff.update({ where: { bookingId }, data: {
      confirmedBy: renterId, conditionConfirmed: true, confirmedAt: pickupAt,
    } });
    await db.booking.update({ where, data: { status: "IN_USE" } });
  };
  // One hour rental, 23h59 overdue. Statements are private and single-use.
  // The item is still outstanding but an admin cannot decide or dismiss it.
  const counts = async () => (await countTrustReviews(db, admin.token, admin.id))[0];
  const beforeReturn = await counts();
  const stillWaiting = new Date(Date.now() - 25 * hour + 60_000);
  const explaining = await request("Waiting for return statements", stillWaiting);
  await pickup(explaining, stillWaiting);
  assert.equal(await record(owner, explaining, "RETURN", "NOTE"), "created");
  assert.equal(await record(renter, explaining, "RETURN", "NOTE"), "created");
  assert.equal(await record(stranger, explaining, "RETURN", "NOTE"), "denied");
  assert.equal(await record(owner, explaining, "RETURN", "NOTE", null, "Change"), "conflict");
  for (const decision of ["OWNER", "RENTER", "DISMISS"]) {
    assert.equal(await record(admin, explaining, "RETURN", decision, "both:11"), "waiting");
  }
  assert.deepEqual(await counts(), { ...beforeReturn, returns: beforeReturn.returns + 1 });
  assert.deepEqual(await audit(explaining), []);
  assert.deepEqual(await points(explaining), []);

  const missed = await request("Past return");
  await pickup(missed);
  assert.equal((await counts()).count, beforeReturn.count + 1);
  assert.deepEqual(await stage(missed), [{ stage: "RETURN", due_at: new Date(+late + hour), reviewable: true }]);
  assert.deepEqual(await queue(missed), [{ stage: "RETURN", outstanding: true, action: null, disputed: false }]);
  const proposeAt = new Date(Date.now() + hour).toISOString();
  const beyondTwoWeeks = new Date(Date.now() + 15 * 24 * hour).toISOString();
  const returnPlan = (bookingId: number) => async (actor: Actor, action: string, version: number, at: string | null = null) => {
    const [row] = await db.$queryRaw<{ result: string }[]>`
      SELECT manual_panel.set_return_plan(${actor.token}::text,${actor.id}::int,${bookingId}::int,
        ${action}::text,${version}::int,${at}::timestamptz) AS result`;
    return row.result;
  };
  const privateReason = "Both accounts reviewed. ".padEnd(500, "X");
  const repeatMiss = async (bookingId: number, actor: Actor, version: number,
    reason: string | null = privateReason, both: boolean | null = true) => {
    const [row] = await db.$queryRaw<{ result: string }[]>`
      SELECT manual_panel.record_repeat_miss(${actor.token}::text,${actor.id}::int,${bookingId}::int,
        ${version}::int,${reason}::text,${both}::boolean) AS result`;
    return row.result;
  };
  const plan = returnPlan(missed);
  assert.equal(await plan(owner, "PROPOSE", 0, proposeAt), "unavailable");
  assert.equal(await followUp(admin, missed, "CONTACTED"), "unavailable");
  const inUse = await snapshot(missed);
  assert.equal(await record(admin, missed, "PICKUP", "RENTER", "both:00"), "unavailable");
  assert.equal(await record(admin, missed, "RETURN", "OWNER", "both:00"), "created");
  assert.deepEqual(await points(missed), [{ stage: "RETURN", user_id: ownerId, points: -OWNER_RETURN_POINTS }]);
  assert.equal(await plan(stranger, "PROPOSE", 0, proposeAt), "denied");
  assert.equal(await plan(renter, "PROPOSE", 0, proposeAt), "denied");
  assert.equal(await plan(owner, "PROPOSE", 0, late.toISOString()), "invalid");
  assert.equal(await plan(owner, "PROPOSE", 0, proposeAt), "created");
  assert.equal(await plan(owner, "PROPOSE", 0, proposeAt), "replayed");
  assert.equal(await plan(owner, "ACCEPT", 1), "denied");
  assert.equal(await plan(renter, "DECLINE", 1), "created");
  assert.equal(await plan(renter, "ACCEPT", 2), "conflict");
  // An owner's missed return is outside the renter-only limit and escalation path.
  assert.equal(await followUp(admin, missed, "INVESTIGATE"), "unavailable");
  assert.equal(await plan(owner, "PROPOSE", 2, beyondTwoWeeks), "created");
  assert.equal(await plan(renter, "ACCEPT", 1), "conflict");
  assert.deepEqual((await Promise.all([plan(renter, "ACCEPT", 3), plan(renter, "ACCEPT", 3)])).sort(),
    ["created", "replayed"]);
  assert.equal(await plan(owner, "PROPOSE", 4, proposeAt), "conflict");
  assert.equal(await plan(renter, "DECLINE", 4), "conflict");
  const detail = await app.query("SELECT details FROM manual_panel.return_plan WHERE booking_id=$1", [missed]);
  assert.equal(detail.rows[0].details.accepted, true);
  assert.equal(detail.rows[0].details.version, 4);
  assert.equal(await repeatMiss(missed, admin, 4), "unavailable");
  assert.deepEqual(await snapshot(missed), inUse);
  assert.deepEqual(await queue(missed), [{ stage: "RETURN", outstanding: true, action: "OWNER", disputed: false }]);
  // Reporting the return cannot clear the item. A verified physical receipt can,
  // independently of inspection, payment or the existing trust decision.
  const returned = new Date(Date.now() - 60_000);
  await db.return.create({ data: {
    bookingId: missed, timestamp: new Date(+returned - 30_000), initiatedBy: renterId, returnConfirmed: true,
  } });
  await db.booking.update({ where: { id: missed }, data: { status: "RETURN_PENDING" } });
  assert.deepEqual(await queue(missed), [{ stage: "RETURN", outstanding: true, action: "OWNER", disputed: false }]);
  await historicalMeetupProof(app, missed, ownerId, renterId, "RETURN", pgClock(returned));
  await db.booking.update({ where: { id: missed }, data: { status: "INSPECTION" } });
  assert.equal(await plan(owner, "PROPOSE", 4, proposeAt), "unavailable");
  assert.deepEqual(await queue(missed), [{ stage: "RETURN", outstanding: false, action: "OWNER", disputed: false }]);
  assert.deepEqual(await points(missed), [{ stage: "RETURN", user_id: ownerId, points: -OWNER_RETURN_POINTS }]);

  const overdue = await request("Renter missed return");
  await pickup(overdue);
  assert.equal(await record(admin, overdue, "RETURN", "RENTER", "both:00"), "created");
  const propose = returnPlan(overdue);
  // Anchor the inclusive deadline to Admin confirmation, even after a decline.
  // Keep PostgreSQL microseconds so converting through JS Date cannot mask an off-by-one.
  const clocks = async (bookingId: number) => (await db.$queryRaw<{
    graceEnd: string; deadline: string; overLimit: string;
  }[]>`
    SELECT (recorded_at + interval '24 hours')::text AS "graceEnd",
      (recorded_at + interval '336 hours')::text AS deadline,
      (recorded_at + interval '336 hours 1 microsecond')::text AS "overLimit"
    FROM manual_panel.attendance_decision WHERE booking_id=${bookingId} AND stage='RETURN'`)[0];
  const { deadline, overLimit } = await clocks(overdue);
  assert.equal(await propose(renter, "PROPOSE", 0, overLimit), "limit");
  assert.equal(await propose(renter, "PROPOSE", 0, deadline), "created");
  assert.equal(await propose(owner, "DECLINE", 1), "created");
  assert.equal(await propose(renter, "PROPOSE", 2, overLimit), "limit");
  assert.equal(await propose(renter, "PROPOSE", 2, proposeAt), "created");

  const held = await snapshot(overdue);
  const loss = [{ stage: "RETURN", user_id: renterId, points: -NO_SHOW_POINTS }];
  assert.deepEqual(await points(overdue), loss);
  const unauthorized = [owner, renter, stranger, revoked, { ...admin, token: renter.token }];
  for (const actor of unauthorized) {
    assert.equal(await followUp(actor, overdue, "INVESTIGATE"), "denied");
  }
  assert.equal(await followUp(admin, overdue, "CLOSE"), "invalid");
  assert.equal(await followUp(admin, overdue, "CONTACTED", ""), "invalid");
  assert.equal(await followUp(admin, overdue, "INVESTIGATE", "REF"), "invalid");
  const reference = "A-012/345";
  assert.equal(await followUp(admin, overdue, "REPORTED", reference), "unavailable");
  const investigate = () => followUp(admin, overdue, "INVESTIGATE");
  assert.deepEqual((await Promise.all([investigate(), investigate()])).sort(), ["created", "replayed"]);
  for (const invalid of [null, "", "AB", "/AB", "A B", "A#B", "A".repeat(65)]) {
    assert.equal(await followUp(admin, overdue, "REPORTED", invalid), "invalid");
  }
  const report = () => followUp(admin, overdue, "REPORTED", reference);
  assert.deepEqual((await Promise.all([report(), report()])).sort(), ["created", "replayed"]);
  assert.equal(await followUp(admin, overdue, "REPORTED", "OTHER-123"), "conflict");
  const status = await followUpStatus(admin, overdue);
  assert.equal(status?.reference, reference);
  assert.equal(status?.contactedAt, null);
  assert.ok(status?.investigatedAt && status.reportedAt);
  for (const actor of unauthorized) assert.equal(await followUpStatus(actor, overdue), null);
  const events = await audit(overdue);
  assert.deepEqual(events.map(row => row.action), [
    "HANDOFF_ATTENDANCE_RENTER", "RETURN_FOLLOW_UP_INVESTIGATE", "RETURN_FOLLOW_UP_REPORTED",
  ]);
  assert.ok(events.every(row => row.adminId === admin.id));
  assert.equal(JSON.stringify(events).includes(reference), false, "Private reference leaked to general audit");
  assert.deepEqual(await snapshot(overdue), held);
  assert.deepEqual(await points(overdue), loss);
  assert.deepEqual(await queue(overdue), [{ stage: "RETURN", outstanding: true, action: "RENTER", disputed: false }]);

  // A genuine receipt closes outstanding follow-up, leaving the finding and audit trail intact.
  await db.return.create({ data: {
    bookingId: overdue, timestamp: new Date(+returned - 30_000), initiatedBy: renterId, returnConfirmed: true,
  } });
  await db.booking.update({ where: { id: overdue }, data: { status: "RETURN_PENDING" } });
  await historicalMeetupProof(app, overdue, ownerId, renterId, "RETURN", pgClock(returned));
  await db.booking.update({ where: { id: overdue }, data: { status: "INSPECTION" } });
  assert.equal(await followUp(admin, overdue, "CONTACTED"), "unavailable");
  assert.equal(await repeatMiss(overdue, admin, 3), "unavailable");
  assert.deepEqual(await audit(overdue), events);
  assert.deepEqual(await points(overdue), loss);

  // A separate dispute does not remove an existing missed-return finding.
  const open = await request("Disputed overdue return");
  await pickup(open);
  assert.equal(await record(admin, open, "RETURN", "RENTER", "both:00"), "created");
  await db.$transaction([
    db.dispute.create({ data: {
      bookingId: open, openedBy: ownerId, reason: "Damage", description: "Open follow-up fixture",
    } }),
    db.booking.update({ where: { id: open }, data: { status: "DISPUTED" } }),
  ]);
  const contested = await snapshot(open);
  assert.equal(await followUp(admin, open, "CONTACTED"), "created");
  assert.equal(await followUp(admin, open, "CONTACTED"), "replayed");
  assert.ok((await followUpStatus(admin, open))?.contactedAt);
  assert.equal(await followUp(admin, open, "REPORTED", reference), "unavailable");
  assert.deepEqual(await snapshot(open), contested);
  assert.deepEqual(await points(open), loss);
  assert.equal(await record(admin, open, "RETURN", "REVERSE"), "created");
  assert.equal(await followUp(admin, open, "INVESTIGATE"), "unavailable");
  assert.deepEqual(await points(open), []);
  assert.deepEqual((await audit(open)).map(row => row.action), [
    "HANDOFF_ATTENDANCE_RENTER", "RETURN_FOLLOW_UP_CONTACTED", "HANDOFF_ATTENDANCE_REVERSE",
  ]);

  if (clockOwner) {
    await assert.rejects(app.query("SELECT * FROM manual_panel.return_plan_miss"), { code: "42501" });
    await assert.rejects(app.query("INSERT INTO manual_panel.return_plan_miss DEFAULT VALUES"), { code: "42501" });
    const start = new Date(Date.now() - 96 * hour);
    const replacement = await request("Missed replacement", start);
    await pickup(replacement, start);
    const arrange = returnPlan(replacement);
    const confirm = () => repeatMiss(replacement, admin, 2);
    assert.equal(await record(admin, replacement, "RETURN", "RENTER", "both:00"), "created");
    await clockOwner.query(`UPDATE manual_panel.attendance_action
      SET recorded_at=statement_timestamp()-interval '48 hours'
      WHERE booking_id=$1 AND stage='RETURN' AND action='RENTER'`, [replacement]);
    const initial = await clocks(replacement);
    assert.equal(await confirm(), "unavailable");
    assert.equal(await arrange(renter, "PROPOSE", 0, proposeAt), "created");
    assert.equal(await repeatMiss(replacement, admin, 1), "conflict");
    assert.equal(await arrange(owner, "ACCEPT", 1), "created");
    const agePlan = (minutes: number, firstVersion: number) => clockOwner.query(`
      UPDATE manual_panel.return_plan_event SET proposed_at=statement_timestamp()-$2::int*interval '1 minute',
        recorded_at=statement_timestamp()-interval '1 hour'+version*interval '1 second'
      WHERE booking_id=$1 AND version >= $3`, [replacement, minutes, firstVersion]);
    await agePlan(29, 1);
    assert.equal(await confirm(), "unavailable");
    await agePlan(30, 1);
    const unchanged = await snapshot(replacement);
    for (const actor of unauthorized) assert.equal(await repeatMiss(replacement, actor, 2), "denied");
    for (const reason of [null, "", " \t", "X".repeat(501)]) {
      assert.equal(await repeatMiss(replacement, admin, 2, reason), "invalid");
    }
    for (const both of [false, null]) {
      assert.equal(await repeatMiss(replacement, admin, 2, privateReason, both), "invalid");
    }
    assert.equal(await repeatMiss(replacement, admin, 0), "invalid");
    assert.equal(await repeatMiss(replacement, admin, 1), "conflict");
    assert.deepEqual((await Promise.all([confirm(), confirm()])).sort(), ["created", "replayed"]);
    assert.equal(await repeatMiss(replacement, admin, 2, "Changed reason"), "conflict");
    const [{ details }] = (await app.query("SELECT details FROM manual_panel.return_plan WHERE booking_id=$1",
      [replacement])).rows;
    assert.equal(details.missed, true);
    assert.equal(details.accepted, false);
    assert.equal(details.version, 2);
    const history = await audit(replacement);
    assert.deepEqual(history.map(row => row.action), ["HANDOFF_ATTENDANCE_RENTER", "RETURN_PLAN_MISSED"]);
    assert.equal(history[1].adminId, admin.id);
    assert.equal(JSON.stringify([history, details]).includes(privateReason), false);
    assert.deepEqual(await snapshot(replacement), unchanged);
    assert.deepEqual(await points(replacement), loss);
    assert.deepEqual(await clocks(replacement), initial);
    assert.equal(await arrange(owner, "ACCEPT", 1), "conflict");
    assert.equal(await arrange(renter, "PROPOSE", 2, initial.overLimit), "limit");
    assert.equal(await arrange(renter, "PROPOSE", 2, initial.deadline), "created");
    assert.equal(await arrange(owner, "ACCEPT", 3), "created");
    assert.equal(await confirm(), "conflict");
    await agePlan(30, 3);
    await db.$transaction([
      db.dispute.create({ data: {
        bookingId: replacement, openedBy: ownerId, reason: "Damage", description: "Contested replacement",
      } }),
      db.booking.update({ where: { id: replacement }, data: { status: "DISPUTED" } }),
    ]);
    assert.equal(await repeatMiss(replacement, admin, 4), "unavailable");
    assert.deepEqual(await audit(replacement), history);
    assert.deepEqual(await points(replacement), loss);
  }

  const dismissed = await request("Dismissed pickup");
  await accept(dismissed);
  assert.equal(await record(admin, dismissed, "PICKUP", "DISMISS"), "created");
  assert.equal(await record(admin, dismissed, "PICKUP", "DISMISS"), "replayed");
  assert.equal(await record(admin, dismissed, "PICKUP", "REVERSE"), "conflict");
  assert.deepEqual(await stage(dismissed), []);
  assert.deepEqual(await points(dismissed), []);

  // A status label by itself cannot establish a rental that needs return.
  const ambiguous = await request("Missing custody evidence");
  await accept(ambiguous);
  await db.booking.update({ where: { id: ambiguous }, data: { status: "IN_USE" } });
  assert.deepEqual(await stage(ambiguous), []);
  assert.deepEqual(await points(ambiguous), []);

  const disputed = await request("Open dispute");
  await pickup(disputed);
  await db.$transaction([
    db.dispute.create({ data: {
      bookingId: disputed, openedBy: ownerId, reason: "Damage", description: "Dispute fixture",
    } }),
    db.booking.update({ where: { id: disputed }, data: { status: "DISPUTED" } }),
  ]);
  assert.deepEqual(await stage(disputed), []);
  assert.deepEqual(await queue(disputed), [{ stage: "RETURN", outstanding: true, action: null, disputed: true }]);
  assert.equal(await record(admin, disputed, "RETURN", "OWNER", "both:00"), "unavailable");
  assert.deepEqual(await points(disputed), []);

  const approve = (bookingId: number) => approveRental(db, admin.token, admin.id, bookingId);
  const completion = async (bookingId: number) => {
    const [row] = await db.$queryRaw<{ result: string }[]>`
      SELECT result FROM manual_panel.trust_completion WHERE booking_id=${bookingId}`;
    return row?.result;
  };
  const inspect = async (bookingId: number, returnedAt: Date) => {
    const where = { id: bookingId };
    await evidence(bookingId, ownerId, "INSPECTION_OWNER");
    const inspectedAt = new Date(+returnedAt + 60_000);
    await db.$transaction([
      db.return.update({ where: { bookingId }, data: {
        inspectedBy: ownerId, inspectedAt, inspectionAccepted: true,
        confirmedBy: ownerId, confirmedAt: inspectedAt, conditionConfirmed: true,
      } }),
      db.booking.update({ where, data: { status: "COMPLETED" } }),
    ]);
  };

  // A paid rental with a confirmed missed return retains only the penalty.
  await inspect(missed, returned);
  assert.equal((await approve(missed))?.outcome, "created");
  assert.equal(await completion(missed), "NO_SHOW");
  assert.deepEqual(await points(missed), [{ stage: "RETURN", user_id: ownerId, points: -OWNER_RETURN_POINTS }]);
  await inspect(overdue, returned);
  assert.equal((await approve(overdue))?.outcome, "created");
  assert.deepEqual(await points(overdue), loss);
  assert.equal((await approve(disputed))?.outcome, "unavailable");
  assert.deepEqual(await points(disputed), []);

  const paidRewards = [
    { stage: "COMPLETE", user_id: ownerId, points: REWARD_POINTS },
    { stage: "COMPLETE", user_id: renterId, points: REWARD_POINTS },
  ];
  // Physical return alone, before the owner inspection, cannot award points.
  const finish = async (bookingId: number, returnedAt: Date, includeRenterPhoto = true) => {
    const where = { id: bookingId };
    await pickup(bookingId);
    if (includeRenterPhoto) await evidence(bookingId, renterId, "RETURN_BORROWER");
    await db.return.create({ data: {
      bookingId, timestamp: new Date(+returnedAt - 60_000), initiatedBy: renterId, returnConfirmed: true,
    } });
    await db.booking.update({ where, data: { status: "RETURN_PENDING" } });
    await historicalMeetupProof(app, bookingId, ownerId, renterId, "RETURN", pgClock(returnedAt));
    await db.booking.update({ where, data: { status: "INSPECTION" } });
    assert.deepEqual(await stage(bookingId), []);
    assert.deepEqual(await points(bookingId), []);
    await inspect(bookingId, returnedAt);
    assert.equal(await completion(bookingId), "AWAITING_APPROVAL");
    assert.deepEqual(await points(bookingId), [], "Inspection alone must not award points");
    assert.equal((await approve(bookingId))?.outcome, "created");
    assert.equal(await completion(bookingId), "EARNED");
    assert.deepEqual(await points(bookingId), paidRewards);
    assert.equal((await approve(bookingId))?.outcome, "replayed");
    assert.deepEqual(await points(bookingId), paidRewards);
  };
  await finish(await request("On time"), new Date(+late + hour));
  // Optional photos and elapsed time alone do not establish a no-show.
  await finish(await request("Missing renter photo"), new Date(+late + hour + grace), false);
  await finish(await request("Outside grace"), new Date(+late + hour + grace + 1));

  if (clockOwner) {
    const minute = 60_000;
    const mode = async (enabled: boolean) => {
      const { rows } = await app.query(`SELECT enabled FROM manual_panel.change_location_mode($1,$2,
        (SELECT revision FROM manual_panel.location_event ORDER BY id DESC LIMIT 1),$3)`,
      [admin.token, admin.id, enabled]);
      assert.deepEqual(rows, [{ enabled }]);
    };
    const opted = async <T>(operation: () => Promise<T>) => {
      await app.query("BEGIN");
      try {
        await app.query("SELECT set_config('lendya.handoff_tests','on',true) FROM pg_advisory_xact_lock_shared(73491,2)");
        const value = await operation();
        await app.query("COMMIT");
        return value;
      } catch (error) {
        await app.query("ROLLBACK");
        throw error;
      }
    };
    const minutes = async () => (await app.query(`SELECT manual_panel.handoff_minutes('PICKUP') AS pickup,
      manual_panel.handoff_minutes('RETURN') AS handback`)).rows[0];
    const normal = { pickup: 30, handback: 30 };
    await mode(false);
    assert.deepEqual(await opted(minutes), normal);
    const pickupId = await request("Fast pickup", new Date(Date.now() - 2 * minute));
    await accept(pickupId);
    const testReturn = async (ago: number) => {
      const start = new Date(Date.now() - hour - ago * minute);
      const id = await request("Fast return", start);
      await pickup(id, start);
      return id;
    };
    // Visibility at the due time is separate from new chat, statements and decisions.
    const beforeDue = await testReturn(-2);
    const early = await testReturn(4);
    const id = await testReturn(8);
    const statements = await testReturn(30);
    const fastDismissed = await testReturn(8);
    assert.deepEqual(await queue(beforeDue), []);
    const outstanding = [{ stage: "RETURN", outstanding: true, action: null, disputed: false }];
    assert.deepEqual(await queue(id), outstanding);
    const gates = async () => (await app.query(`SELECT q.booking_id AS id, s.reviewable AS statement,
      q.decision_ready AS decision, extract(epoch FROM s.decision_at-s.due_at)::int / 60 AS minutes
      FROM manual_panel.attendance_queue q JOIN manual_panel.attendance_schedule s USING(booking_id,stage)
      WHERE q.booking_id IN ($1,$2,$3) AND q.outstanding ORDER BY q.booking_id`,
      [early, id, statements])).rows;
    const normalGates = [
      { id: early, statement: false, decision: false, minutes: 1440 },
      { id, statement: false, decision: false, minutes: 1440 },
      { id: statements, statement: true, decision: false, minutes: 1440 },
    ];
    assert.deepEqual(await gates(), normalGates);
    await mode(true);
    assert.deepEqual(await minutes(), normal);
    assert.deepEqual(await opted(minutes), { pickup: 1, handback: 5 });
    assert.deepEqual(await minutes(), normal);
    assert.deepEqual(await gates(), normalGates);
    const submit = async (booking: number, actor: Actor, phase: Stage, action: string, review?: string) =>
      (await app.query(`SELECT manual_panel.record_attendance($1,$2,$3,$4,$5,'Timing fixture',$6) AS outcome`,
        [actor.token, actor.id, booking, phase, action, review ?? null])).rows[0].outcome;
    // Direct legacy callers cannot bypass the normal wait or opt in via a form value.
    assert.equal(await submit(statements, owner, "RETURN", "NOTE"), "created");
    for (const action of ["OWNER", "RENTER", "DISMISS"])
      assert.equal(await submit(statements, admin, "RETURN", action, "both:10:test"), "waiting");
    assert.deepEqual(await points(statements), []);
    assert.deepEqual(await audit(statements), []);
    await opted(async () => {
      assert.deepEqual(await gates(), [
        { id: early, statement: false, decision: false, minutes: 5 },
        { id, statement: true, decision: true, minutes: 5 },
        { id: statements, statement: true, decision: true, minutes: 5 },
      ]);
      assert.equal(await submit(early, admin, "RETURN", "DISMISS"), "unavailable");
      assert.equal(await submit(pickupId, renter, "PICKUP", "NOTE"), "created");
      assert.equal(await submit(early, owner, "RETURN", "NOTE"), "unavailable");
      assert.equal(await submit(id, stranger, "RETURN", "NOTE"), "denied");
      assert.equal(await submit(id, owner, "RETURN", "NOTE"), "created");
      assert.equal(await submit(id, owner, "RETURN", "NOTE"), "replayed");
      const actionable = await app.query(`SELECT booking_id FROM manual_panel.attendance_queue
        WHERE booking_id IN ($1,$2) AND outstanding AND decision_ready`, [early,id]);
      assert.deepEqual(actionable.rows, [{ booking_id: id }]);
      assert.equal(await submit(id, admin, "RETURN", "RENTER", "both:10"), "conflict");
      assert.equal(await submit(id, admin, "RETURN", "RENTER", "both:10:test"), "created");
      assert.equal(await submit(fastDismissed, admin, "RETURN", "DISMISS"), "created");
    });
    await mode(false);
    // The booking still offers chat. The new-thread gate must agree, while
    // a dismissal neither penalizes a participant nor reopens the review.
    const dismissedSchedule = await app.query(`SELECT s.reviewable, q.decision_ready
      FROM manual_panel.attendance_schedule s JOIN manual_panel.attendance_queue q USING(booking_id,stage)
      WHERE s.booking_id=$1 AND s.stage='RETURN' AND s.open_dispute_id IS NULL`, [fastDismissed]);
    assert.deepEqual(dismissedSchedule.rows, [{ reviewable: true, decision_ready: false }]);
    assert.equal(await submit(fastDismissed, renter, "RETURN", "NOTE"), "unavailable");
    assert.deepEqual(await points(fastDismissed), []);
    assert.deepEqual(await opted(minutes), normal);
    assert.equal(await submit(id, admin, "RETURN", "RENTER", "both:10:test"), "replayed");
    assert.equal(await submit(statements, admin, "RETURN", "DISMISS"), "waiting");
    assert.equal(await opted(() => submit(pickupId, owner, "PICKUP", "NOTE")), "unavailable");
    const returnCase = async (actor: Actor, booking = id) =>
      (await app.query("SELECT manual_panel.return_case_status($1,$2,$3) AS state",
        [actor.token, actor.id, booking])).rows[0].state;
    const send = async (actor: Actor, kind: string, previous = "", booking = id) =>
      (await app.query("SELECT manual_panel.record_return_case($1,$2,$3,$4,$5) AS result",
        [actor.token, actor.id, booking, kind, previous])).rows[0].result;
    await assert.rejects(app.query("SELECT * FROM manual_panel.return_case_event"), { code: "42501" });
    await assert.rejects(app.query("INSERT INTO manual_panel.return_case_event DEFAULT VALUES"), { code: "42501" });
    assert.equal(await returnCase(owner, early), null);
    assert.equal(await send(owner, "REQUEST_HELP", "", early), "unavailable");
    for (const actor of [renter, stranger, { ...owner, token: renter.token }]) {
      assert.equal(await returnCase(actor), null);
      assert.equal(await send(actor, "REQUEST_HELP"), "denied");
      assert.equal(await send(actor, "REVIEWING"), "denied");
    }
    assert.equal(await send(owner, "REVIEWING"), "denied");
    assert.equal(await send(admin, "REQUEST_HELP"), "denied");
    assert.equal(await send(admin, "free form contact"), "invalid");
    assert.equal((await returnCase(owner)).canRequest, false);
    assert.equal(await send(owner, "REQUEST_HELP"), "unavailable");
    assert.equal(await followUp(admin, id, "CONTACTED"), "created");
    assert.equal(await followUp(admin, id, "INVESTIGATE"), "created");
    assert.deepEqual(await points(id), loss);
    const boundaries = await app.query(`SELECT x, charge.hours, charge.fee::text AS fee
      FROM (VALUES (300000),(300001)) AS instants(x)
      CROSS JOIN LATERAL manual_panel.late_return_charge(300,500,timestamp '2026-01-01',
        timestamp '2026-01-01' + interval '1 millisecond' * x, NULL, true) charge ORDER BY x`);
    assert.deepEqual(boundaries.rows, [{ x: 300000, hours: 0, fee: "0.00" }, { x: 300001, hours: 1, fee: "12.50" }]);

    // Only the disposable cluster owner sets up synthetic records and historical
    // consent dates. All disclosure requests run as the restricted web login.
    const phone = Buffer.alloc(40, 0x35);
    const photoBytes = Buffer.alloc(80, 0x6b);
    const photo = (userId: number, version: string, hours: number) => clockOwner.query(`
      INSERT INTO "SignupPhotoPair" ("userId","consentVersion","consentedAt",ciphertext)
        VALUES($1,$2,clock_timestamp()-make_interval(hours => $3::int),$4)
      ON CONFLICT ("userId") DO UPDATE SET "consentVersion"=excluded."consentVersion",
        "consentedAt"=excluded."consentedAt"`, [userId, version, hours, photoBytes]);
    const view = async (actor: Actor, booking = id, subject = renterId) =>
      (await app.query(`SELECT * FROM manual_panel.review_return_identity($1,$2,$3,$4)`,
        [actor.token, actor.id, booking, subject])).rows;
    const contact = async (actor: Actor, request = "THEFT_DOCUMENTS") =>
      (await app.query(`SELECT * FROM manual_panel.review_return_identity($1,$2,$3,$4,$5)`,
        [actor.token, actor.id, id, renterId, request])).rows;
    const views = async () => (await audit(id)).filter(e => e.action === "RETURN_PRIVATE_RECORD_VIEWED");
    await clockOwner.query(`INSERT INTO manual_panel.registration_phone(user_id,encrypted_phone,version)
      VALUES ($1,$2,2)`, [renterId, phone]);
    await photo(renterId, "signup-30d-v2", 1);
    assert.deepEqual(await view(admin), [], "The investigation cannot shorten the response period");

    // Completion reads the frozen choice even after leaving Developer Mode.
    const receipt = new Date(Date.now() - minute);
    await clockOwner.query(`UPDATE manual_panel.attendance_action SET recorded_at=$2
      WHERE booking_id=$1 AND action='RENTER'`, [id,new Date(+receipt - 6 * minute)]);
    const expired = await session(admin);
    await clockOwner.query(`UPDATE "AuthSession" SET "expiresAt"=(clock_timestamp() AT TIME ZONE 'UTC')-interval '1 minute'
      WHERE "tokenHash"=$1`, [createHash("sha256").update(expired.token).digest("hex")]);
    assert.deepEqual(await contact(admin), [], "Investigation alone cannot reveal the phone");
    assert.equal(await followUp(admin, id, "REPORTED", reference), "created");
    const progress = await returnCase(owner);
    assert.ok(progress.contactedAt && progress.investigatedAt && progress.reportedAt);
    assert.deepEqual(Object.keys(progress).sort(),
      ["canRequest","confirmedAt","contactedAt","investigatedAt","reportedAt","requestedAt","update"]);
    assert.ok(!JSON.stringify(progress).includes(reference));
    assert.deepEqual(await contact(admin, "OTHER"), []);
    for (const actor of [...unauthorized, expired]) {
      assert.deepEqual(await view(actor), []);
      assert.deepEqual(await contact(actor), []);
    }
    assert.deepEqual(await view(admin, early), []);
    assert.deepEqual(await view(admin, id, ownerId), []);
    assert.deepEqual(await view(admin, id, stranger.id), []);
    const otherAdmin = await member("trust-unassigned-admin");
    await clockOwner.query(`UPDATE "User" SET role='ADMIN' WHERE id=$1`, [otherAdmin.id]);
    try {
      const other = await session(otherAdmin);
      assert.deepEqual(await view(other), [], "Only the investigating Admin can review");
      assert.deepEqual(await contact(other), []);
    } finally {
      await clockOwner.query(`DELETE FROM "User" WHERE id=$1`, [otherAdmin.id]);
    }
    assert.deepEqual(await views(), []);

    await clockOwner.query(`ALTER TABLE "AdminAuditLog" ADD CONSTRAINT fail_review_audit
      CHECK (action <> 'RETURN_PRIVATE_RECORD_VIEWED') NOT VALID`);
    try {
      await assert.rejects(view(admin), { code: "23514" });
      await assert.rejects(contact(admin), { code: "23514" });
      assert.deepEqual(await views(), []);
    } finally {
      await clockOwner.query('ALTER TABLE "AdminAuditLog" DROP CONSTRAINT fail_review_audit');
    }
    const beforeReview = await snapshot(id);
    assert.deepEqual(await contact(admin), [{ phone, photo: false }]);
    const [access] = await views();
    assert.equal(access.adminId, admin.id);
    assert.equal(access.targetType, "BOOKING");
    assert.equal(access.targetId, id);
    assert.deepEqual(access.previousState, { stage: "RETURN" });
    assert.deepEqual(access.newState, { photo: false, contact: true });
    assert.equal(JSON.stringify(access).includes(reference), false);
    assert.equal(JSON.stringify(access).includes(phone.toString("hex")), false);
    assert.equal(JSON.stringify(access).includes(phone.toString("base64")), false);

    assert.deepEqual(await view(admin), [{ phone: null, photo: true }], "Legacy photo access never returns contact");
    // A 30-day expiry blocks disclosure immediately, independently of purging.
    await photo(renterId, "signup-30d-v2", 720);
    assert.deepEqual(await contact(admin), [{ phone, photo: false }]);
    assert.deepEqual(await view(admin), []);
    await clockOwner.query("UPDATE manual_panel.registration_phone SET version=1 WHERE user_id=$1", [renterId]);
    assert.deepEqual(await contact(admin), [], "Earlier phone consent cannot release contact");
    assert.deepEqual(await view(admin), [], "Expired photo and earlier phone consent");
    await photo(renterId, "signup-required-v1", 1);
    assert.deepEqual(await view(admin), [], "An earlier signup is outside this purpose");
    await photo(renterId, "voluntary-30d-v2", 719);
    assert.deepEqual(await view(admin), [{ phone: null, photo: true }]);
    assert.equal((await views()).length, 4);
    assert.deepEqual(await snapshot(id), beforeReview);

    const legacy = await member("trust-legacy-photopair");
    await photo(legacy.id, "account-lifetime-v1", 750);
    await photo(ownerId, "signup-30d-v2", 721);
    await photo(stranger.id, "voluntary-30d-v2", 720);
    const purge = async () => (await app.query(
      "SELECT manual_panel.purge_expired_signup_photos() AS removed")).rows[0].removed;
    assert.equal(await purge(), 2);
    assert.equal(await purge(), 0);
    const retained = await clockOwner.query(`SELECT "userId" FROM "SignupPhotoPair"
      WHERE "userId" IN ($1,$2,$3,$4) ORDER BY "userId"`, [ownerId, renterId, stranger.id, legacy.id]);
    assert.deepEqual(retained.rows, [{ userId: renterId }, { userId: legacy.id }]);

    // Roll back each alternate path to keep the original receipt and billing exercise intact.
    for (const change of ["reschedule", "reverse", "dispute", "LOCATION", "TEST_LOCATION"]) {
      await app.query("BEGIN");
      try {
        if (change === "reschedule") {
          for (const [actor, action, version, at] of [
            [renter, "PROPOSE", 0, proposeAt], [owner, "ACCEPT", 1, null],
          ] as const) {
            const plan = await app.query(`SELECT manual_panel.set_return_plan($1,$2,$3,$4,$5,$6) AS result`,
              [actor.token, actor.id, id, action, version, at]);
            assert.equal(plan.rows[0].result, "created");
          }
        } else if (change === "reverse") {
          assert.equal(await submit(id, admin, "RETURN", "REVERSE"), "created");
        } else if (change === "dispute") {
          await app.query(`INSERT INTO "Dispute" ("bookingId","openedBy",reason,description)
            VALUES ($1,$2,'Damage','Synthetic dispute')`, [id, ownerId]);
        } else {
          // An arrival ends the silence even after its short check-in validity has elapsed.
          await app.query(`INSERT INTO "MeetupCheckIn"
            ("bookingId","userId",purpose,role,outcome,reason,"policyVersion","requestKey","requestHash","createdAt","expiresAt")
            VALUES ($1,$2,'RETURN','BORROWER',$3,$4,'fixture',$5,repeat('a',64),
              (now() AT TIME ZONE 'UTC')-interval '2 minutes',(now() AT TIME ZONE 'UTC')-interval '1 minute')`,
          [id, renterId, change === "LOCATION" ? "VERIFIED" : "UNAVAILABLE", change, randomUUID()]);
        }
        assert.deepEqual(await view(admin), [], change);
      } finally {
        await app.query("ROLLBACK");
      }
    }
    assert.deepEqual(await view(admin), [{ phone: null, photo: true }]);
    assert.equal((await returnCase(owner)).canRequest, true);
    assert.equal(await send(owner, "REQUEST_HELP"), "created");
    assert.equal(await send(owner, "REQUEST_HELP"), "replayed");
    assert.equal((await returnCase(owner)).canRequest, false);
    const requestTime = (await returnCase(admin)).requestedAt;
    assert.ok(requestTime);
    assert.equal(await send(admin, "REVIEWING"), "created");
    assert.equal(await send(admin, "REVIEWING"), "replayed");
    assert.equal(await send(admin, "CONTACTING"), "conflict");
    const published = (await returnCase(owner)).update;
    assert.equal(published.code, "REVIEWING");
    assert.ok(Date.parse(published.at) > Date.parse(requestTime));
    assert.equal(await send(admin, "CONTACTING", new Date(published.at).toISOString()), "created");
    assert.equal((await returnCase(owner)).update.code, "CONTACTING");
    assert.equal(await returnCase(renter), null);
    assert.equal((await app.query(`SELECT count(*)::int AS n FROM "AdminAuditLog"
      WHERE "targetId"=$1 AND action='RETURN_OWNER_UPDATE'`,[id])).rows[0].n, 2);
    assert.deepEqual(await points(id), loss);
    await evidence(id, renterId, "RETURN_BORROWER");
    await db.return.create({ data: {
      bookingId: id, timestamp: new Date(+receipt - minute), initiatedBy: renterId, returnConfirmed: true,
    } });
    await db.booking.update({ where: { id }, data: { status: "RETURN_PENDING" } });
    await historicalMeetupProof(app, id, ownerId, renterId, "RETURN", pgClock(receipt));
    await db.booking.update({ where: { id }, data: { status: "INSPECTION" } });
    await inspect(id, receipt);
    assert.deepEqual(await view(admin), [], "Physical receipt closes access");
    assert.equal((await views()).length, 5);
    assert.equal(await send(owner, "REQUEST_HELP"), "unavailable");
    assert.equal(await send(admin, "OUTSTANDING"), "unavailable");
    assert.equal((await returnCase(owner)).canRequest, false);
    assert.equal((await returnCase(owner)).update.code, "CONTACTING");
    assert.deepEqual((await app.query(`SELECT late_hours, late_fee::text AS fee,
      late_start_at = late_confirmed_at + interval '5 minutes' AS pinned
      FROM manual_panel.rental_state WHERE booking_id=$1`,[id])).rows,
    [{ late_hours: 1, fee: "0.50", pinned: true }]);
  }
}
