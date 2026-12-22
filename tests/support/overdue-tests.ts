import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { inspect } from "node:util";
import type { PrismaClient } from "@prisma/client";
import type { Client } from "pg";
import { activateNewBooking } from "../../lib/meetup/enrollment";
import { LOCATION_POLICY } from "../../lib/meetup/location";
import { countReturnIncidents, readReturnIncidents } from "../../lib/return-policy/admin-queue";
import { changeAppointment, checkAppointment, checkBorrowing, participantPolicy, schedule } from "../../lib/return-policy/service";
import { readReturnIncident } from "../../lib/return-policy/report";
import { recordGrant } from "../../lib/wallet/ledger";
import { historicalMeetupProof } from "./historical-meetup-proof";
import { withPreparationPhoto } from "./preparation-photo";

type Actor = { id: number; token: string };
const hour = 3_600_000;

// Called only in the owned staging cluster. The owner moves fixture deadlines,
// while all participant actions run under the ordinary restricted login.
export async function exerciseOverdue(db: PrismaClient, app: Client, schemaOwner: Client,
  checkService: (early: number, open: number) => void, background: () => Promise<void>) {
  const session = async (id: number): Promise<Actor> => {
    const token = randomUUID();
    await db.authSession.create({ data: {
      userId: id, tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + hour),
    } });
    return { id, token };
  };
  const member = async (name: string) => session((await db.user.create({ data: {
    name, email: name + "@example.test", passwordHash: randomUUID(),
  } })).id);
  const admin = await session((await db.user.findFirstOrThrow({ where: { role: "ADMIN" } })).id);
  const owner = await member("overdue-owner"), renter = await member("overdue-renter");
  const outsider = await member("overdue-outsider");
  assert.equal((await recordGrant(db, admin.token, admin.id, {
    userId: renter.id, amount: "1000.00", reason: "Synthetic return cases", requestId: randomUUID(),
  }))?.outcome, "created");
  const { id: meetingStationId } = await db.mrtStation.findFirstOrThrow({ where: { operational: true } });
  const photo = withPreparationPhoto({}).get("cameraPhoto");
  assert.ok(photo instanceof Blob);
  const data = new Uint8Array(await photo.arrayBuffer());
  const request = async (dueInHours = -1) => {
    const { id: listingId } = await db.listing.create({ data: {
      ownerId: owner.id, title: "Private fixture title", description: "Synthetic tent", category: "Camping",
      price: "12.00", deposit: "25.00", condition: "Good", status: "ACTIVE",
      supportedStations: { create: [{ stationId: meetingStationId }] },
      media: { create: [{ kind: "PHOTO", url: "/fixture.jpg", mimeType: "image/jpeg" }] },
    } });
    const now = (await app.query("SELECT extract(epoch FROM clock_timestamp())::float8 * 1000 AS ms")).rows[0].ms;
    return db.$transaction(async tx => {
      const booking = await tx.booking.create({ data: {
        listingId, ownerId: owner.id, renterId: renter.id, meetingStationId, status: "PENDING",
        startAt: new Date(now - 36 * hour), endAt: new Date(now + dueInHours * hour),
        dailyPrice: "12.00", totalPrice: "24.00", deposit: "25.00",
      } });
      await activateNewBooking(tx, booking);
      return booking;
    });
  };
  const acceptRequest = (id: number) => db.booking.update({ where: { id }, data: { status: "CONFIRMED" } });
  const rental = async (dueInHours?: number) => {
    const { id, startAt } = await request(dueInHours);
    await acceptRequest(id);
    await db.bookingEvidencePhoto.create({ data: {
      bookingId: id, uploaderId: owner.id, stage: "HANDOFF_OWNER", preparationRole: "CAMERA",
      createdAt: new Date(+startAt - 120_000),
      mimeType: "image/png", data,
    } });
    await db.handoff.create({ data: {
      bookingId: id, timestamp: new Date(+startAt - 60_000), performedBy: owner.id, ownerConditionConfirmed: true,
    } });
    await db.booking.update({ where: { id }, data: { status: "HANDOFF_PENDING" } });
    await historicalMeetupProof(app, id, owner.id, renter.id, "PICKUP", new Date(startAt.toISOString().slice(0, -1)));
    await db.bookingEvidencePhoto.create({ data: {
      bookingId: id, uploaderId: renter.id, stage: "HANDOFF_BORROWER", createdAt: startAt,
      mimeType: "image/png", data,
    } });
    await db.handoff.update({ where: { bookingId: id }, data: {
      confirmedBy: renter.id, conditionConfirmed: true, confirmedAt: startAt,
    } });
    await db.booking.update({ where: { id }, data: { status: "IN_USE" } });
    return id;
  };

  const read = async (id: number) => (await app.query(`
    SELECT revision, original_due_at, due_at, proposal_at, renter_at, owner_at, renter_present,
      owner_present, incident, escalated_at, reported_at, resolved_at
    FROM manual_panel.return_policy WHERE booking_id=$1`, [id])).rows[0];
  const act = async (actor: Actor, id: number, revision: number, action: string, minutes?: number) =>
    (await app.query(`SELECT manual_panel.return_appointment($1,$2,$3,$4,$5,
      (clock_timestamp() AT TIME ZONE 'UTC') + $6::integer * interval '1 minute') AS result`,
    [actor.token, actor.id, id, revision, action, minutes ?? null])).rows[0].result;
  const clear = async (actor: Actor, id: number, revision: number, reason = "Both sides reviewed") =>
    (await app.query("SELECT manual_panel.clear_return_incident($1,$2,$3,$4,$5) AS result",
      [actor.token, actor.id, id, revision, reason])).rows[0].result;
  const arrive = (id: number, actor: Actor, outcome = "VERIFIED", reason = "LOCATION", ttl = 120) =>
    app.query(`INSERT INTO "MeetupCheckIn"
      ("bookingId","userId",purpose,role,outcome,reason,"policyVersion","requestKey","requestHash","createdAt","expiresAt")
      VALUES ($1,$2,'RETURN',$3,$4,$5,$6,$7,repeat('a',64),clock_timestamp() AT TIME ZONE 'UTC',
        (clock_timestamp() AT TIME ZONE 'UTC') + $8::int * interval '1 second')`,
    [id, actor.id, actor.id === owner.id ? "OWNER" : "BORROWER", outcome, reason, LOCATION_POLICY, randomUUID(), ttl]);
  // PostgreSQL timestamp(3) rounds to nearest. Floor the controlled instant
  // so that an immediate sweep at the threshold cannot see a future fraction.
  const shiftDue = (id: number, minutes: number) => schemaOwner.query(`UPDATE manual_panel.return_policy
    SET due_at=date_trunc('milliseconds',clock_timestamp() AT TIME ZONE 'UTC') - $2::integer * interval '1 minute' WHERE booking_id=$1`, [id, minutes]);
  const sweep = () => app.query("SELECT manual_panel.sweep_returns()");
  const snapshot = (id: number) => db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Booking" WHERE id=${id} FOR UPDATE`;
    const row = await schedule(tx, id, true);
    assert.ok(row);
    const [custody] = await tx.$queryRaw<{ pickupAt: Date; receivedAt: Date | null }[]>`
      SELECT "pickupAt","receivedAt" FROM "RentalCustody" WHERE "bookingId"=${id}`;
    assert.ok(custody.pickupAt);
    const view = (actor: Actor) => participantPolicy(row, actor.id, !custody.receivedAt, custody.receivedAt, custody.pickupAt);
    return { row, renterView: view(renter), ownerView: view(owner) };
  });
  const report = (id: number, viewer = owner) =>
    db.$transaction(tx => readReturnIncident(tx, id, viewer.id), { isolationLevel: "RepeatableRead" });
  const held = async (id: number) => {
    const state = await app.query(`SELECT held, approved_at, completed_at, status::text
      FROM manual_panel.rental_state WHERE booking_id=$1`, [id]);
    assert.deepEqual(state.rows, [{ held: true, approved_at: null, completed_at: null, status: "IN_USE" }]);
    assert.equal((await app.query("SELECT FROM manual_panel.trust_event WHERE booking_id=$1", [id])).rowCount, 0);
    assert.equal(await db.bookingEvidencePhoto.count({ where: { bookingId: id } }), 2);
  };

  // Neither direct writes nor an Admin token substitute for the participants.
  await assert.rejects(app.query("UPDATE manual_panel.return_policy SET revision=0"), { code: "42501" });
  await assert.rejects(app.query("DELETE FROM manual_panel.return_action"), { code: "42501" });
  const early = await rental(3);
  checkService(early, await rental());
  const original = await read(early);
  assert.equal(original.revision, 0);
  assert.deepEqual(original.original_due_at, original.due_at);
  await assert.rejects(arrive(early, renter), /return not open/i);
  assert.equal(await act(outsider, early, 0, "PROPOSE", 60), "denied");
  assert.equal(await act(admin, early, 0, "PROPOSE", 60), "denied");
  assert.equal(await act(renter, early, 0, "PROPOSE", 60), "created");
  assert.notEqual(await act(renter, early, 1, "ACCEPT"), "created");
  assert.equal(await act({ ...owner, token: renter.token }, early, 1, "ACCEPT"), "denied");
  await assert.rejects(arrive(early, owner), /return not open/i);
  assert.deepEqual((await read(early)).due_at, original.due_at);
  assert.equal(await act(owner, early, 1, "DECLINE"), "created");
  // Exercise the service with a non-UTC session. A Taipei user choosing a
  // time 45 minutes ahead must see the same instant after the round trip.
  const at = new Date(Date.now() + 45 * 60_000).toISOString();
  const proposal = { action: "PROPOSE", revision: 2, at };
  await assert.rejects(changeAppointment(db, randomUUID(), renter.id, early, proposal), { status: 403 });
  await db.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL TIME ZONE 'Asia/Taipei'`;
    assert.deepEqual(await changeAppointment(tx, renter.token, renter.id, early, proposal), { ok: true });
  });
  const proposed = await snapshot(early);
  assert.deepEqual(proposed.renterView?.proposal, { at, mine: true });
  assert.deepEqual(proposed.ownerView?.proposal, { at, mine: false });
  assert.equal(proposed.renterView?.canCheckIn, false);
  assert.throws(() => checkAppointment(proposed.row), { status: 409 });
  const pending = await read(early);
  assert.equal(await act(owner, early, 1, "ACCEPT"), "conflict");
  assert.deepEqual(await changeAppointment(db, owner.token, owner.id, early, {
    action: "ACCEPT", revision: 3,
  }), { ok: true });
  assert.equal((await snapshot(early)).ownerView?.dueAt, at);
  const changed = await read(early);
  assert.deepEqual(changed.due_at, pending.proposal_at);
  assert.ok(+changed.due_at < +original.due_at);
  assert.deepEqual(changed.original_due_at, original.due_at);
  assert.equal(changed.proposal_at, null);
  await assert.rejects(arrive(early, renter), /return not open/i);

  // Move only the accepted appointment into the past. The initial contractual
  // deadline remains in the future. Failed readings cannot count as arrivals.
  await shiftDue(early, 1);
  const eligible = await snapshot(early);
  assert.equal(eligible.renterView?.canCheckIn, true);
  const sample = { timestamp: +eligible.row.due_at, appointmentRevision: eligible.row.revision };
  assert.doesNotThrow(() => checkAppointment(eligible.row, sample));
  assert.throws(() => checkAppointment(eligible.row, { ...sample, timestamp: sample.timestamp - 1 }), { status: 409 });
  assert.throws(() => checkAppointment(eligible.row, { ...sample, appointmentRevision: 0 }), { status: 409 });
  await assert.rejects(arrive(early, outsider), /return not open/i);
  await arrive(early, renter, "VERIFIED", "LOCATION", -1);
  await arrive(early, renter, "OUTSIDE");
  await arrive(early, owner, "UNAVAILABLE", "TEST_LOCATION");
  await arrive(early, renter, "INACCURATE");
  assert.equal((await read(early)).renter_at, null);
  assert.equal((await read(early)).owner_at, null);
  await arrive(early, renter);
  const first = await read(early);
  assert.ok(first.renter_at);
  assert.equal(first.owner_at, null);
  await arrive(early, renter);
  assert.deepEqual((await read(early)).renter_at, first.renter_at);
  await arrive(early, owner);
  assert.ok((await read(early)).owner_at);
  await shiftDue(early, 24 * 60);
  await sweep();
  assert.equal((await read(early)).incident, null);
  await held(early);

  // A replacement requires the other participant's consent even after a
  // report. It requires fresh handoff checks but never restarts billing.
  const missed = await rental();
  await arrive(missed, renter);
  const stopped = await read(missed);
  assert.notEqual(await act(owner, missed, 0, "REPORT"), "created");
  assert.equal(await act(renter, missed, 0, "REPORT"), "created");
  assert.ok((await read(missed)).reported_at);
  assert.equal(await act(renter, missed, 1, "PROPOSE", 90), "created");
  assert.deepEqual((await read(missed)).due_at, stopped.due_at);
  assert.equal(await act(owner, missed, 2, "ACCEPT"), "created");
  const next = await read(missed);
  assert.equal(next.renter_present, false);
  assert.deepEqual(next.renter_at, stopped.renter_at);
  assert.deepEqual(next.original_due_at, stopped.original_due_at);
  await assert.rejects(arrive(missed, owner), /return not open/i);
  const rebooked = await snapshot(missed);
  assert.equal(rebooked.renterView?.renterAt, rebooked.ownerView?.renterAt);
  assert.equal(rebooked.renterView?.received, false);
  assert.equal(rebooked.renterView?.canCheckIn, false);
  assert.equal(rebooked.renterView?.graceEndsAt, new Date(+rebooked.row.original_due_at + hour).toISOString());
  await held(missed);

  const responsive = await rental();
  await arrive(responsive, owner);
  assert.equal(await act(renter, responsive, 0, "RESPOND"), "created");
  await schemaOwner.query(`UPDATE manual_panel.return_policy SET renter_response_at=renter_response_at-interval '1 hour'
    WHERE booking_id=$1`, [responsive]);
  await shiftDue(responsive, 24 * 60 + 1);
  await sweep();
  assert.equal((await read(responsive)).incident, null);

  const silentOwner = await rental();
  await arrive(silentOwner, renter);
  assert.equal(await act(renter, silentOwner, 0, "REPORT"), "created");
  await shiftDue(silentOwner, 24 * 60 - 1);
  await sweep();
  assert.equal((await read(silentOwner)).incident, null);
  await shiftDue(silentOwner, 24 * 60);
  await sweep();
  assert.equal((await read(silentOwner)).incident, "OWNER_SILENCE");
  assert.equal(await report(silentOwner), null);
  await held(silentOwner);
  const neither = await rental(-25);
  await sweep();
  assert.equal((await read(neither)).incident, "NEITHER");
  assert.equal(await report(neither), null);
  await held(neither);

  // Only a delivered response on this particular rental interrupts silence.
  // The report must also omit unrelated chat, held messages and all raw text.
  const message = async (bookingId: number, sender: Actor, linked: boolean, delivered: boolean,
    createdAt = new Date(Date.now() - 30 * 60_000)) => {
    const { listingId } = await db.booking.findUniqueOrThrow({ where: { id: bookingId } });
    const pair = { listingId, ownerId: owner.id, borrowerId: renter.id };
    const conversation = await db.conversation.upsert({
      where: { listingId_ownerId_borrowerId: pair },
      create: { ...pair, participants: { create: [{ userId: owner.id }, { userId: renter.id }] } },
      update: {},
    });
    const sequence = await db.chatMessage.count({ where: { conversationId: conversation.id } }) + 1;
    return db.chatMessage.create({ data: {
      conversationId: conversation.id, senderId: sender.id, bookingId: linked ? bookingId : null,
      createdAt,
      sequence, updatedSequence: sequence, deliverySequence: delivered ? sequence : null,
      status: delivered ? "ALLOWED" : "HELD", categories: [], ruleCodes: [], policyVersion: "fixture",
      clientMessageId: randomUUID(), requestHash: "a".repeat(64), contentHash: "b".repeat(64),
      normalizedHash: "c".repeat(64), body: "Private chat text, contact synthetic@example.test",
    } });
  };
  const answered = await rental();
  await arrive(answered, owner);
  await message(answered, renter, true, true);
  await shiftDue(answered, 24 * 60 + 1);
  await sweep();
  assert.equal((await read(answered)).incident, null);

  const waiting = await request();
  const queueBefore = await countReturnIncidents(db);
  const silentRenter = await rental();
  await arrive(silentRenter, owner);
  await message(silentRenter, renter, true, false);
  await message(silentRenter, renter, false, true);
  await message(silentRenter, owner, true, true);
  assert.equal(await report(silentRenter), null);
  const note = "Private owner note";
  assert.equal((await app.query(`SELECT manual_panel.record_attendance(
    $1,$2,$3,'RETURN','NOTE',$4,NULL) AS result`, [owner.token, owner.id, silentRenter, note])).rows[0].result, "created");
  await shiftDue(silentRenter, 24 * 60);
  await Promise.all([sweep(), db.$queryRaw`SELECT manual_panel.sweep_returns()`]);
  const incident = await read(silentRenter);
  assert.equal(incident.incident, "RENTER_SILENCE");
  assert.ok(incident.escalated_at);
  await sweep();
  assert.deepEqual((await read(silentRenter)).escalated_at, incident.escalated_at);
  assert.equal((await app.query(`SELECT FROM manual_panel.return_action
    WHERE booking_id=$1 AND kind='ESCALATE'`, [silentRenter])).rowCount, 1);
  await assert.rejects(app.query(`SELECT manual_panel.record_attendance(
    $1,$2,$3,'RETURN','RENTER','Synthetic old decision','both:10') AS result`,
  [admin.token, admin.id, silentRenter]), /review only for enrolled returns/);
  const pendingRow = async () => (await readReturnIncidents(db, 1)).rows.find(row => row.bookingId === silentRenter);
  const queued = await pendingRow();
  assert.equal(queued?.incident, "RENTER_SILENCE");
  assert.equal(queued.receivedAt, null);
  assert.equal(queued.resolvedAt, null);
  assert.equal(queued.ownerNote, note);
  assert.equal(queued.renterNote, null);
  assert.deepEqual(await countReturnIncidents(db), { count: queueBefore.count + 1, returns: queueBefore.returns + 1 });
  await held(silentRenter);
  for (const viewer of [renter, outsider, admin]) assert.equal(await report(silentRenter, viewer), null);
  const originalChat = process.env.CHAT_ENABLED;
  try {
    process.env.CHAT_ENABLED = "true";
    const text = await report(silentRenter);
    assert.ok(text);
    assert.ok(text.includes("Booking #" + silentRenter));
    assert.ok(text.includes("Renter account #" + renter.id));
    assert.match(text, /Public profile name  overdue-renter/);
    assert.match(text, /Owner photo #/);
    assert.match(text, /Owner message/);
    assert.doesNotMatch(text, /Renter message|@example.test|Private owner note|Private chat text|Private fixture title|overdue-renter@/);
  } finally {
    if (originalChat === undefined) delete process.env.CHAT_ENABLED;
    else process.env.CHAT_ENABLED = originalChat;
  }

  // Freezing a deposit never transfers it or issues automatic trust points.
  // The restriction covers accepting a request already waiting at escalation.
  const restricted = (error: unknown) => /return review required/i.test(inspect(error, { depth: 8 }));
  await assert.rejects(checkBorrowing(db, renter.id), { status: 409 });
  await checkBorrowing(db, owner.id);
  await assert.rejects(request(), restricted);
  await assert.rejects(acceptRequest(waiting.id), restricted);
  assert.equal(await clear(owner, silentRenter, incident.revision), "denied");
  assert.equal(await clear({ ...admin, token: owner.token }, silentRenter, incident.revision), "denied");
  assert.equal(await clear(admin, silentRenter, incident.revision + 1), "conflict");
  assert.equal(await clear(admin, silentRenter, incident.revision, " "), "invalid");
  assert.equal((await read(silentRenter)).resolved_at, null);
  const results = await Promise.all([
    clear(admin, silentRenter, incident.revision),
    db.$queryRaw<{ result: string }[]>`SELECT manual_panel.clear_return_incident(
      ${admin.token}::text,${admin.id}::int,${silentRenter}::int,${incident.revision}::int,'Both sides reviewed')
      AS result`.then(([row]) => row.result),
  ]);
  assert.deepEqual(results.sort(), ["created", "replayed"]);
  assert.equal(await db.adminAuditLog.count({ where: {
    action: "RETURN_REVIEW_CLEARED", adminId: admin.id, targetId: silentRenter,
  } }), 1);
  assert.equal(await clear(admin, silentRenter, incident.revision), "replayed");
  await sweep();
  assert.ok((await read(silentRenter)).resolved_at);
  assert.ok((await pendingRow())?.resolvedAt);
  assert.deepEqual(await countReturnIncidents(db), { count: queueBefore.count, returns: queueBefore.returns + 1 });
  await held(silentRenter);
  await checkBorrowing(db, renter.id);
  await acceptRequest(waiting.id);
  await request();

  // A first reply after the deadline cannot erase the preceding 24-hour
  // silence even if it arrives between scheduled background checks.
  const lateReply = await rental();
  await arrive(lateReply, owner);
  await shiftDue(lateReply, 24 * 60 + 1);
  await message(lateReply, renter, true, true, new Date());
  assert.equal((await read(lateReply)).incident, "RENTER_SILENCE");
  await held(lateReply);

  // A replacement while an incident is open cannot release its protections.
  // Clearing it re-arms the replacement without erasing the earlier report.
  const firstCase = await read(lateReply);
  const reference = (await report(lateReply))?.match(/RET-\d+-\d+/)?.[0];
  assert.ok(reference);
  assert.equal(await act(renter, lateReply, firstCase.revision, "PROPOSE", 60), "created");
  assert.equal(await act(owner, lateReply, firstCase.revision + 1, "ACCEPT"), "created");
  const rebookedCase = await read(lateReply);
  assert.equal(rebookedCase.incident, "RENTER_SILENCE");
  assert.equal(rebookedCase.resolved_at, null);
  assert.deepEqual(rebookedCase.escalated_at, firstCase.escalated_at);
  await held(lateReply);
  await assert.rejects(checkBorrowing(db, renter.id), { status: 409 });
  assert.equal(await clear(admin, lateReply, firstCase.revision), "conflict");
  assert.equal(await clear(admin, lateReply, rebookedCase.revision), "created");
  assert.equal(await clear(admin, lateReply, rebookedCase.revision), "replayed");
  const rearmed = await read(lateReply);
  assert.equal(rearmed.incident, null);
  assert.equal(rearmed.escalated_at, null);
  assert.deepEqual(rearmed.due_at, rebookedCase.due_at);
  assert.ok((await report(lateReply))?.includes(reference));
  assert.equal(await report(lateReply, outsider), null);
  await checkBorrowing(db, renter.id);

  // This time the renter arrives and the owner is absent. Advance the clock
  // by moving the approved time and its prior confirmation back together.
  await shiftDue(lateReply, 1);
  await arrive(lateReply, renter);
  await schemaOwner.query(`UPDATE manual_panel.return_policy
    SET due_at=due_at-interval '24 hours', owner_response_at=owner_response_at-interval '26 hours',
        appointment_set_at=appointment_set_at-interval '26 hours' WHERE booking_id=$1`, [lateReply]);
  await sweep();
  const secondCase = await read(lateReply);
  assert.equal(secondCase.incident, "OWNER_SILENCE");
  assert.equal((await app.query(`SELECT FROM manual_panel.return_action
    WHERE booking_id=$1 AND kind='ESCALATE'`, [lateReply])).rowCount, 2);
  assert.equal(await clear(admin, lateReply, secondCase.revision), "created");
  await held(lateReply);
  await checkBorrowing(db, renter.id);

  // A legacy writer can neither reissue a QR against the previous appointment
  // nor carry over the checks just because their short TTL is still valid.
  await db.return.create({ data: {
    bookingId: early, initiatedBy: renter.id, returnConfirmed: true, timestamp: new Date(),
  } });
  await db.booking.update({ where: { id: early }, data: { status: "RETURN_PENDING" } });
  const issue = (id: string) => app.query(`INSERT INTO "MeetupChallenge"
    (id,"bookingId",purpose,"issuerId","issueKey","verifierId","bookingState","bookingVersion","bookingUpdatedAt",
      "ownerCheckId","borrowerCheckId","tokenHash","codeHash","createdAt","expiresAt")
    SELECT $1,b.id,'RETURN',b."renterId",$2,b."ownerId",b.status::text,s."bookingVersion",b."updatedAt",
      (SELECT max(id) FROM "MeetupCheckIn" WHERE "bookingId"=b.id AND purpose='RETURN' AND role='OWNER'),
      (SELECT max(id) FROM "MeetupCheckIn" WHERE "bookingId"=b.id AND purpose='RETURN' AND role='BORROWER'),
      repeat('a',64),repeat('b',64),clock_timestamp() AT TIME ZONE 'UTC',
      (clock_timestamp() AT TIME ZONE 'UTC') + interval '1 minute'
    FROM "Booking" b JOIN "MeetupSession" s ON s."bookingId"=b.id WHERE b.id=$3`,
  [id, randomUUID(), early]);
  const previous = randomUUID();
  assert.equal((await issue(previous)).rowCount, 1);
  const { revision } = await read(early);
  assert.equal(await act(renter, early, revision, "PROPOSE", 30), "created");
  assert.equal(await act(owner, early, revision + 1, "ACCEPT"), "created");
  const oldQr = await db.meetupChallenge.findUniqueOrThrow({ where: { id: previous } });
  assert.ok(oldQr.revokedAt);
  assert.equal(oldQr.completedAt, null);
  await shiftDue(early, 1);
  await assert.rejects(issue(randomUUID()), /return appointment changed/i);

  // The direct booking writer has no application-level sweep. Its rejection
  // must still protect the renter's account until the next committed sweep.
  const unswept = await rental();
  await arrive(unswept, owner);
  await shiftDue(unswept, 24 * 60 + 1);
  assert.equal((await read(unswept)).incident, null);
  await assert.rejects(request(), restricted);
  await background();
  assert.equal((await read(unswept)).incident, "RENTER_SILENCE");
  await assert.rejects(request(), restricted);
  await held(unswept);
  const beforeNote = (await read(unswept)).revision;
  assert.equal((await app.query("SELECT manual_panel.record_attendance($1,$2,$3,'RETURN','NOTE',$4,NULL) AS result",
    [renter.token, renter.id, unswept, "GPS issue for private review"])).rows[0].result, "created");
  assert.equal(await clear(admin, unswept, beforeNote), "conflict");
  const afterNote = (await read(unswept)).revision;
  await arrive(unswept, renter);
  assert.equal(await clear(admin, unswept, afterNote), "conflict");
  await held(unswept);
}
