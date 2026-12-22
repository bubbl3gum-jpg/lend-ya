import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { Client } from "pg";
import { activateNewBooking } from "../../lib/meetup/enrollment";
import { confirmReturnFinding, countTrustReviews, writeAttendance } from "../../lib/trust/ledger";
import { recordGrant } from "../../lib/wallet/ledger";
import { historicalMeetupProof } from "./historical-meetup-proof";
import { withPreparationPhoto } from "./preparation-photo";
import { returnProposalSql, rollbackReturnProposalSql } from "./return-proposal";

// Only called from the independent loopback cluster test. Roll back even the
// rollback rehearsal so the old service and fixtures run on the original schema.
export async function checkFreshReturnProposal(owner: Client) {
  await owner.query("BEGIN");
  try {
    assert.equal((await owner.query('SELECT FROM "Booking" LIMIT 1')).rowCount, 0);
    await owner.query(returnProposalSql);
    assert.equal((await owner.query("SELECT FROM manual_panel.return_review")).rowCount, 0);
    await owner.query(rollbackReturnProposalSql);
    assert.equal((await owner.query("SELECT to_regclass('manual_panel.return_review') AS view")).rows[0].view, null);
  } finally {
    await owner.query("ROLLBACK");
  }
}

type Actor = { id: number; token: string };
type Finding = "OWNER" | "RENTER" | "DISMISS";
const minute = 60_000, day = 1440 * minute;

export async function exerciseReturnProposal(db: PrismaClient, app: Client, schemaOwner: Client) {
  const session = async (id: number): Promise<Actor> => {
    const token = randomUUID();
    await db.authSession.create({ data: {
      userId: id, tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 3_600_000),
    } });
    return { id, token };
  };
  const member = async (name: string) => session((await db.user.create({ data: {
    name, email: name + "@example.test", passwordHash: randomUUID(),
  } })).id);
  const admin = await session((await db.user.findFirstOrThrow({ where: { role: "ADMIN" } })).id);
  const owner = await member("review-owner"), renter = await member("review-renter");
  const other = await member("review-outsider");
  assert.equal((await recordGrant(db, admin.token, admin.id, {
    userId: renter.id, amount: "1000.00", reason: "Synthetic review fixture", requestId: randomUUID(),
  }))?.outcome, "created");
  const { id: station } = await db.mrtStation.findFirstOrThrow({ where: { operational: true } });
  const photo = withPreparationPhoto({}).get("cameraPhoto");
  assert.ok(photo instanceof Blob);
  const data = new Uint8Array(await photo.arrayBuffer());

  // Set fixture times relative to the database, never by sleeping or altering
  // the application's clock. Use the existing custody suite's real proof rows.
  const rental = async (overdueMs: number) => {
    const { id: listingId } = await db.listing.create({ data: {
      ownerId: owner.id, title: "Return review", description: "Synthetic tent", category: "Camping",
      price: "12.00", deposit: "25.00", condition: "Good", status: "ACTIVE",
      supportedStations: { create: [{ stationId: station }] },
      media: { create: [{ kind: "PHOTO", url: "/fixture.jpg", mimeType: "image/jpeg" }] },
    } });
    const now = (await app.query("SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::float8 AS ms")).rows[0].ms;
    const endAt = new Date(now - overdueMs), startAt = new Date(+endAt - 3_600_000);
    const id = await db.$transaction(async tx => {
      const booking = await tx.booking.create({ data: {
        listingId, ownerId: owner.id, renterId: renter.id, meetingStationId: station, startAt, endAt,
        status: "PENDING", dailyPrice: "12.00", totalPrice: "12.00", deposit: "25.00",
      } });
      await activateNewBooking(tx, booking);
      return booking.id;
    });
    const status = (value: "CONFIRMED" | "HANDOFF_PENDING" | "IN_USE") =>
      db.booking.update({ where: { id }, data: { status: value } });
    await status("CONFIRMED");
    await db.bookingEvidencePhoto.create({ data: {
      bookingId: id, uploaderId: owner.id, stage: "HANDOFF_OWNER", mimeType: "image/png", data, preparationRole: "CAMERA",
    } });
    await db.handoff.create({ data: {
      bookingId: id, timestamp: new Date(+startAt - minute), performedBy: owner.id, ownerConditionConfirmed: true,
    } });
    await status("HANDOFF_PENDING");
    await historicalMeetupProof(app, id, owner.id, renter.id, "PICKUP", new Date(startAt.toISOString().slice(0, -1)));
    await db.bookingEvidencePhoto.create({ data: {
      bookingId: id, uploaderId: renter.id, stage: "HANDOFF_BORROWER", mimeType: "image/png", data,
    } });
    await db.handoff.update({ where: { bookingId: id }, data: {
      confirmedBy: renter.id, conditionConfirmed: true, confirmedAt: startAt,
    } });
    await status("IN_USE");
    return id;
  };

  // The older deployment called the seven-argument function directly.
  const reason = "Synthetic review of both sides";
  const legacy = async (actor: Actor, id: number, action: string, review = "both:00") =>
    (await app.query("SELECT manual_panel.record_attendance($1,$2,$3,'RETURN',$4,$5,$6) AS result",
      [actor.token, actor.id, id, action, reason, review])).rows[0].result;
  const confirm = async (actor: Actor, id: number, finding: Finding, revision = 0) =>
    (await confirmReturnFinding(db, actor.token, actor.id, id, finding, revision)).result;
  const decide = async (id: number, finding: Finding, revision = 0, review = "both:00", actor = admin) =>
    (await writeAttendance(db, actor.token, actor.id, id, "RETURN", finding, reason, review, revision)).result;
  const state = async (id: number) => (await app.query(
    "SELECT * FROM manual_panel.return_review WHERE booking_id=$1", [id])).rows[0];
  const points = async (id: number) => (await app.query(
    "SELECT user_id,points FROM manual_panel.trust_event WHERE booking_id=$1", [id])).rows;
  const unchanged = async (id: number) => {
    const { rows } = await app.query(`SELECT held, approved_at, completed_at, status::text FROM manual_panel.rental_state
      WHERE booking_id=$1`, [id]);
    assert.deepEqual(rows, [{ held: true, approved_at: null, completed_at: null, status: "IN_USE" }]);
  };
  const audit = (id: number) => db.adminAuditLog.findMany({
    where: { targetType: "BOOKING", targetId: id, action: { startsWith: "HANDOFF_ATTENDANCE_" } },
    select: { action: true, adminId: true, reason: true }, orderBy: { id: "asc" },
  });

  // Demonstrate the compatibility gap on the unmodified database first.
  const bypass = await rental(40 * minute);
  assert.equal(await legacy(admin, bypass, "DISMISS"), "created");
  const prior = await rental(40 * minute);
  assert.equal(await legacy(owner, prior, "NOTE"), "created");
  assert.equal(await confirm(owner, prior, "RENTER"), "unavailable");
  assert.equal((await writeAttendance(db, admin.token, admin.id, prior, "RETURN",
    "RENTER", reason, "both:10")).result, "waiting");
  const history = async () => (await app.query("SELECT * FROM manual_panel.attendance_action ORDER BY id")).rows;
  const saved = await history();
  await assert.rejects(app.query(returnProposalSql), /Owned loopback fixture required/);
  await schemaOwner.query(returnProposalSql);
  assert.deepEqual(await history(), saved);
  await unchanged(prior);
  for (const table of ["return_finding_vote", "return_finding_revision"]) {
    await assert.rejects(app.query("SELECT FROM manual_panel." + table), { code: "42501" });
    await assert.rejects(app.query("INSERT INTO manual_panel." + table + " DEFAULT VALUES"), { code: "42501" });
  }
  assert.equal((await app.query(`SELECT has_function_privilege(current_user,
    'manual_panel.record_attendance_v1(text,int,int,text,text,text,text)','EXECUTE') AS allowed`)).rows[0].allowed, false);

  // Private statements and an Admin's statement-review checkbox are not votes.
  assert.equal(await legacy(renter, prior, "NOTE"), "created");
  assert.equal(await legacy(admin, prior, "RENTER", "both:11"), "waiting");
  assert.equal(await decide(prior, "RENTER", 0, "both:11"), "waiting");
  assert.equal(await confirm(other, prior, "RENTER"), "denied");
  assert.equal(await confirm(admin, prior, "RENTER"), "denied");
  assert.equal(await confirm({ ...owner, token: renter.token }, prior, "RENTER"), "denied");
  assert.equal(await confirm(owner, prior, "RENTER"), "created");
  assert.equal(await confirm(owner, prior, "RENTER"), "replayed");
  assert.equal(await decide(prior, "RENTER", 0, "both:11"), "waiting");
  assert.equal(await confirm(renter, prior, "OWNER"), "created");
  assert.equal((await state(prior)).agreed, null);
  assert.equal(await decide(prior, "OWNER", 0, "both:11"), "waiting");
  assert.equal(await confirm(owner, prior, "OWNER"), "created");
  const revised = await state(prior);
  assert.equal(revised.revision, 1);
  assert.equal(revised.renter_finding, null);
  assert.equal(revised.agreed, null);
  assert.equal(await confirm(renter, prior, "OWNER"), "conflict");
  assert.equal(await confirm(renter, prior, "OWNER", 1), "created");
  assert.equal(await decide(prior, "OWNER", 0, "both:11"), "conflict");
  assert.equal(await decide(prior, "OWNER", 1, "both:00"), "conflict");
  assert.deepEqual(await points(prior), []);
  assert.deepEqual(await audit(prior), []);

  // Even restoring the original time cannot revive a superseded agreement.
  await schemaOwner.query(returnProposalSql);
  assert.equal((await state(prior)).agreed, "OWNER");
  await schemaOwner.query(`UPDATE "Booking" SET "endAt"="endAt"+interval '2 minutes' WHERE id=$1`, [prior]);
  await schemaOwner.query(`UPDATE "Booking" SET "endAt"="endAt"-interval '2 minutes' WHERE id=$1`, [prior]);
  assert.equal((await state(prior)).agreed, null);
  assert.equal(await decide(prior, "OWNER", 1, "both:11"), "conflict");
  // Seed a populated upgrade with an accepted replacement appointment.
  // The normal plan writer is only available after an initial finding.
  await schemaOwner.query(`INSERT INTO manual_panel.return_plan_event
    (booking_id,version,actor_id,action,proposed_at) VALUES
    ($1,1,$2,'PROPOSE',now()+interval '1 hour'),($1,2,$3,'ACCEPT',now()+interval '1 hour')`,
  [prior, owner.id, renter.id]);
  const replacement = await state(prior);
  assert.ok(+replacement.due_at > +revised.due_at);
  assert.equal(await confirm(owner, prior, "OWNER", replacement.revision), "unavailable");
  assert.equal(await decide(prior, "OWNER", replacement.revision, "both:11"), "unavailable");
  assert.equal(await legacy(admin, prior, "OWNER", "both:11"), "unavailable");
  await unchanged(prior);

  const before = await countTrustReviews(db);
  const early = await rental(0);
  assert.deepEqual(await countTrustReviews(db), { count: before.count, returns: before.returns + 1 });
  assert.equal((await app.query(`SELECT outstanding FROM manual_panel.attendance_queue
    WHERE booking_id=$1 AND stage='RETURN'`, [early])).rows[0].outstanding, true);
  assert.equal(await confirm(owner, early, "RENTER"), "created");
  assert.equal(await confirm(renter, early, "RENTER"), "created");
  assert.equal(await legacy(owner, early, "NOTE"), "unavailable");
  assert.deepEqual(await countTrustReviews(db), { count: before.count + 1, returns: before.returns + 1 });
  assert.equal(await legacy(admin, early, "RENTER"), "waiting");
  assert.equal(await decide(early, "DISMISS"), "waiting");
  assert.equal(await decide(early, "OWNER"), "waiting");
  assert.equal(await decide(early, "RENTER", 0, "both:00", owner), "denied");
  assert.deepEqual(await points(early), []);
  assert.deepEqual(await audit(early), []);
  const race = await Promise.all([decide(early, "RENTER"), decide(early, "RENTER")]);
  assert.deepEqual(race.sort(), ["created", "replayed"]);
  assert.deepEqual(await points(early), [{ user_id: renter.id, points: -10 }]);
  assert.deepEqual(await audit(early), [{ action: "HANDOFF_ATTENDANCE_RENTER", adminId: admin.id, reason }]);
  assert.deepEqual(await countTrustReviews(db), { count: before.count, returns: before.returns + 1 });
  await unchanged(early);

  // The separate free day begins at the actual decision, even when expedited.
  const charges = await app.query(`WITH decision AS (
    SELECT recorded_at AT TIME ZONE 'UTC' AS confirmed FROM manual_panel.attendance_decision
    WHERE booking_id=$1 AND stage='RETURN')
    SELECT c.hours,c.fee::text FROM decision
    CROSS JOIN (VALUES (interval '24 hours'), (interval '24 hours 1 second')) AS offsets(elapsed)
    CROSS JOIN LATERAL manual_panel.late_return_charge(12,25,confirmed,confirmed+elapsed,NULL) c
    ORDER BY elapsed`, [early]);
  assert.deepEqual(charges.rows, [{ hours: 0, fee: "0.00" }, { hours: 1, fee: "0.50" }]);
  assert.equal(await legacy(admin, early, "REVERSE"), "created");
  assert.deepEqual(await points(early), []);
  await unchanged(early);

  assert.equal(await legacy(owner, await rental(29 * minute), "NOTE"), "unavailable");
  assert.equal(await legacy(owner, await rental(30 * minute), "NOTE"), "created");
  const near = await rental(day - minute);
  const deadline = await state(near);
  assert.equal(+deadline.review_at - +deadline.due_at, day);
  assert.equal(await legacy(admin, near, "DISMISS"), "waiting");
  assert.equal(await decide(near, "DISMISS"), "waiting");
  const expired = await rental(day);
  assert.deepEqual(await points(expired), []);
  assert.deepEqual(await audit(expired), []);
  assert.equal(await confirm(owner, expired, "OWNER"), "unavailable");
  assert.equal(await legacy(admin, expired, "DISMISS"), "created");
  assert.equal(await decide(await rental(day), "DISMISS"), "created");
  assert.deepEqual(await points(expired), []);

  const contested = await rental(35 * minute);
  await Promise.all([confirm(owner, contested, "OWNER"), confirm(renter, contested, "OWNER")]);
  assert.equal((await state(contested)).agreed, "OWNER");
  await db.$transaction([
    db.dispute.create({ data: {
      bookingId: contested, openedBy: owner.id, reason: "Damage", description: "Synthetic concern",
    } }),
    db.booking.update({ where: { id: contested }, data: { status: "DISPUTED" } }),
  ]);
  assert.equal(await decide(contested, "OWNER"), "unavailable");
  assert.deepEqual(await audit(contested), []);
  assert.deepEqual(await points(contested), []);

  // Rollback must preserve the audit trail without resurrecting agreement on reapply.
  assert.equal(await confirm(owner, near, "DISMISS"), "created");
  assert.equal(await confirm(renter, near, "DISMISS"), "created");
  const after = await history();
  await schemaOwner.query(rollbackReturnProposalSql);
  assert.deepEqual(await history(), after);
  assert.equal(await confirm(renter, near, "DISMISS"), "unavailable");
  await schemaOwner.query(returnProposalSql);
  assert.equal((await state(near)).agreed, null);
  assert.equal(await decide(near, "DISMISS"), "conflict");
  assert.deepEqual(await history(), after);
}
