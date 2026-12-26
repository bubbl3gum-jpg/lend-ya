import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { Client } from "pg";
import type { HandoffKind, HandoffStage } from "../../lib/chat/handoff-types";
import { contactEnabled, inboxPage } from "../../lib/chat/inbox";
import { activateNewBooking } from "../../lib/meetup/enrollment";
import { readWallet, recordGrant } from "../../lib/wallet/ledger";
import { historicalMeetupProof } from "./historical-meetup-proof";
import { withPreparationPhoto } from "./preparation-photo";

type Actor = { id: number; token: string };

// Both connections use the restricted app role in the disposable staging cluster.
export async function exerciseHandoffRequests(db: PrismaClient, app: Client) {
  const now = Math.floor(Date.now() / 60_000) * 60_000;
  const at = (hours: number) => new Date(now + 3_600_000 * hours);
  const session = async (id: number, expiresAt = at(1)): Promise<Actor> => {
    const token = randomUUID();
    await db.authSession.create({ data: { userId: id, expiresAt,
      tokenHash: createHash("sha256").update(token).digest("hex"),
    } });
    return { id, token };
  };
  const member = async (name: string) => session((await db.user.create({ data: {
    name, email: name + "@example.test", passwordHash: randomUUID(),
  } })).id);
  const owner = await member("handoff-owner"), renter = await member("handoff-renter");
  const outsider = await member("handoff-outsider");
  const expired = await session(renter.id, at(-1));
  const admin = await session((await db.user.findFirstOrThrow({ where: { role: "ADMIN" } })).id);
  const ownerId = owner.id, renterId = renter.id;
  assert.equal((await recordGrant(db, admin.token, admin.id, {
    userId: renterId, amount: "200.00", reason: "Handoff fixture", requestId: randomUUID(),
  }))?.outcome, "created");
  const { id: meetingStationId } = await db.mrtStation.findFirstOrThrow({ where: { operational: true } });
  const fixture = async (title: string) => {
    const { id: listingId } = await db.listing.create({ data: {
      ownerId, title, description: "Synthetic handoff fixture", category: "Camping",
      price: "12.00", deposit: "25.00", condition: "Good", status: "ACTIVE",
      supportedStations: { create: [{ stationId: meetingStationId }] },
      media: { create: [{ kind: "PHOTO", url: "/fixture.jpg", mimeType: "image/jpeg" }] },
    } });
    const { id: thread } = await db.conversation.create({ data: {
      listingId, ownerId, borrowerId: renterId, participants: { create: [{ userId: ownerId }, { userId: renterId }] },
    } });
    const book = (start: number, end: number) => db.$transaction(async tx => {
      const booking = await tx.booking.create({ data: {
        listingId, ownerId, renterId, meetingStationId, startAt: at(start), endAt: at(end),
        status: "PENDING", dailyPrice: "12.00", totalPrice: "12.00", deposit: "25.00",
      } });
      await activateNewBooking(tx, booking);
      await tx.booking.update({ where: { id: booking.id }, data: { status: "CONFIRMED" } });
      return booking.id;
    });
    return { thread, book };
  };
  const upcoming = await fixture("Upcoming pickup"), active = await fixture("Upcoming return");
  const pickup = await upcoming.book(4, 10);
  const bookingId = await active.book(-2, 5);
  // A real enrolled in-use fixture, with synthetic pickup evidence and receipt.
  const image = withPreparationPhoto({}).get("cameraPhoto");
  assert.ok(image instanceof Blob);
  const data = new Uint8Array(await image.arrayBuffer());
  const evidence = (uploaderId: number, stage: string) =>
    db.bookingEvidencePhoto.create({ data: { bookingId, uploaderId, stage, mimeType: "image/png", data,
      preparationRole: stage === "HANDOFF_OWNER" ? "CAMERA" : null,
    } });
  await evidence(ownerId, "HANDOFF_OWNER");
  await db.handoff.create({ data: {
    bookingId, timestamp: at(-2), performedBy: ownerId, ownerConditionConfirmed: true,
  } });
  await db.booking.update({ where: { id: bookingId }, data: { status: "HANDOFF_PENDING" } });
  await historicalMeetupProof(app, bookingId, ownerId, renterId, "PICKUP", new Date(at(-1).toISOString().slice(0, -1)));
  await evidence(renterId, "HANDOFF_BORROWER");
  await db.handoff.update({ where: { bookingId }, data: {
    confirmedBy: renterId, conditionConfirmed: true, confirmedAt: at(-1),
  } });
  await db.booking.update({ where: { id: bookingId }, data: { status: "IN_USE" } });

  const propose = async (actor: Actor, id: number, stage: HandoffStage, kind: HandoffKind,
    current: number, proposed: number, thread = id === pickup ? upcoming.thread : active.thread) =>
    (await db.$queryRaw<{ result: string }[]>`
      SELECT manual_panel.request_handoff(${actor.token},${actor.id}::int,${thread}::int,'PROPOSE',NULL,
        ${id}::int,${stage},${kind},${at(current)}::timestamp,${at(proposed)}::timestamp) AS result`)[0].result;
  const answer = async (actor: Actor, thread: number, request: number, action = "ACCEPT") =>
    (await db.$queryRaw<{ result: string }[]>`
      SELECT manual_panel.request_handoff(${actor.token},${actor.id}::int,${thread}::int,${action},${request}::int,
        NULL,NULL,NULL,NULL,NULL) AS result`)[0].result;
  const latest = async (id: number) => (await db.$queryRaw<{
    id: number; requester_id: number; stage: string; kind: string; status: string;
  }[]>`SELECT id, requester_id, stage, kind, status FROM manual_panel.handoff_history
       WHERE booking_id=${id} ORDER BY id DESC LIMIT 1`)[0];
  const dates = (id: number) => db.booking.findUniqueOrThrow({ where: { id },
    select: { startAt: true, endAt: true, status: true } });
  const wallet = () => Promise.all([readWallet(db, renterId, false), readWallet(db, ownerId, false)]);
  const held = await wallet();
  assert.equal(held[0].held, "50.00");
  const custody = () => db.$queryRaw`SELECT * FROM "RentalCustody" WHERE "bookingId"=${bookingId}`;
  const receipt = await custody();
  for (const column of ["startAt", "endAt"]) {
    await assert.rejects(app.query(`UPDATE "Booking" SET "${column}"="${column}"+interval '1 minute' WHERE id=$1`, [pickup]),
      { code: "42501" });
  }
  await assert.rejects(app.query("INSERT INTO manual_panel.handoff_answer DEFAULT VALUES"), { code: "42501" });
  await assert.rejects(app.query("DELETE FROM manual_panel.handoff_request"), { code: "42501" });

  for (const actor of [outsider, admin, expired, { id: renterId, token: owner.token }]) {
    assert.equal(await propose(actor, pickup, "PICKUP", "EXTEND", 4, 5), "denied");
  }
  assert.equal(await propose(owner, pickup, "PICKUP", "EXTEND", 4, 5, active.thread), "denied");
  assert.equal(await propose(owner, pickup, "RETURN", "EXTEND", 10, 11), "expired");
  assert.equal(await propose(owner, bookingId, "PICKUP", "EXTEND", -2, 1), "expired");
  assert.equal(await propose(renter, pickup, "PICKUP", "RESCHEDULE", 4, 3), "denied");
  assert.equal(await propose(renter, pickup, "PICKUP", "EXTEND", 4, 3), "expired");
  assert.equal(await propose(owner, pickup, "PICKUP", "RESCHEDULE", 4, -1), "expired");
  assert.equal(await propose(owner, pickup, "PICKUP", "EXTEND", 4, 10), "duration");
  assert.equal(await latest(pickup), undefined);

  const move = () => propose(owner, pickup, "PICKUP", "RESCHEDULE", 4, 3);
  assert.equal(await move(), "created");
  assert.equal(await move(), "replayed");
  const first = await latest(pickup);
  assert.deepEqual(first, { id: first.id, requester_id: ownerId, stage: "PICKUP", kind: "RESCHEDULE", status: "PENDING" });
  assert.equal(await propose(renter, pickup, "PICKUP", "EXTEND", 4, 5), "conflict");
  assert.equal(await answer(owner, upcoming.thread, first.id), "denied");
  assert.equal(await answer(renter, upcoming.thread, first.id, "WITHDRAW"), "denied");
  assert.equal(await answer(expired, upcoming.thread, first.id), "denied");
  assert.equal(await answer(renter, active.thread, first.id), "denied");
  assert.deepEqual(await dates(pickup), { startAt: at(4), endAt: at(10), status: "CONFIRMED" });
  // The chat writer supplies the receipt from persisted terms. Failure to deliver
  // it in the same transaction must roll back both the decision and the new time.
  const { handoffPanel, recordHandoff } = await import("../../lib/chat/handoffs");
  const { moderateText } = await import("../../lib/chat/policy");
  const pair = await db.conversation.findUniqueOrThrow({ where: { id: upcoming.thread } });
  assert.equal((await handoffPanel(db, pair)).unavailable.length, 0);
  const version = async () => (await db.meetupSession.findUniqueOrThrow({ where: { bookingId: pickup } })).bookingVersion;
  const original = await version();
  const acceptBody = { action: "ACCEPT", requestId: first.id };
  await assert.rejects(db.$transaction(tx => recordHandoff(tx, renter.token, renterId, pair,
    { ...acceptBody, proposedAt: at(7).toISOString() })), { code: "INVALID_INPUT" });
  await assert.rejects(db.$transaction(async tx => {
    const message = await recordHandoff(tx, renter.token, renterId, pair, acceptBody);
    assert.equal(message?.bookingId, pickup);
    assert.equal(moderateText(message!.content).outcome, "ALLOWED");
    const panel = await handoffPanel(tx, pair);
    assert.equal(panel.requests[0].status, "ACCEPTED");
    assert.equal(new Date(panel.bookings[0].currentAt).getTime(), +at(3));
    throw new Error("Simulated chat delivery failure");
  }), /Simulated chat delivery failure/);
  assert.equal((await latest(pickup)).status, "PENDING");
  assert.equal(await version(), original);
  assert.deepEqual(await dates(pickup), { startAt: at(4), endAt: at(10), status: "CONFIRMED" });

  const accept = () => answer(renter, upcoming.thread, first.id);
  assert.deepEqual((await Promise.all([accept(), accept()])).sort(), ["created", "replayed"]);
  assert.equal((await latest(pickup)).status, "ACCEPTED");
  assert.equal(await version(), original + 1);
  assert.equal(await answer(renter, upcoming.thread, first.id, "DECLINE"), "conflict");
  assert.equal(await move(), "expired");
  assert.deepEqual(await dates(pickup), { startAt: at(3), endAt: at(10), status: "CONFIRMED" });

  assert.equal(await propose(renter, pickup, "PICKUP", "EXTEND", 3, 6), "created");
  const second = await latest(pickup);
  assert.equal(second.requester_id, renterId);
  assert.equal(await answer(owner, upcoming.thread, second.id), "created");
  assert.deepEqual(await dates(pickup), { startAt: at(6), endAt: at(10), status: "CONFIRMED" });

  assert.equal(await propose(renter, bookingId, "RETURN", "RESCHEDULE", 5, 6), "denied");
  assert.equal(await propose(owner, bookingId, "RETURN", "EXTEND", 5, 6), "created");
  const third = await latest(bookingId);
  assert.equal(await answer(renter, active.thread, third.id, "DECLINE"), "created");
  assert.equal((await latest(bookingId)).status, "DECLINED");
  assert.equal(await propose(renter, bookingId, "RETURN", "EXTEND", 5, 7), "created");
  const fourth = await latest(bookingId);
  assert.equal(await answer(renter, active.thread, fourth.id, "WITHDRAW"), "created");
  assert.equal((await latest(bookingId)).status, "WITHDRAWN");
  assert.deepEqual(await dates(bookingId), { startAt: at(-2), endAt: at(5), status: "IN_USE" });

  assert.equal(await propose(owner, bookingId, "RETURN", "EXTEND", 5, 6), "created");
  const fifth = await latest(bookingId);
  const block = { blockerId: ownerId, blockedId: renterId };
  await db.userBlock.create({ data: block });
  assert.equal(await answer(renter, active.thread, fifth.id), "denied");
  await db.userBlock.delete({ where: { blockerId_blockedId: block } });
  assert.equal(await answer(renter, active.thread, fifth.id), "created");
  assert.equal(await propose(renter, bookingId, "RETURN", "EXTEND", 6, 7), "created");
  assert.equal(await answer(owner, active.thread, (await latest(bookingId)).id), "created");
  assert.deepEqual(await dates(bookingId), { startAt: at(-2), endAt: at(7), status: "IN_USE" });
  assert.deepEqual(await wallet(), held);
  assert.deepEqual(await custody(), receipt);

  // A second booking accepted in the meantime must be rechecked under the listing lock.
  assert.equal(await propose(owner, pickup, "PICKUP", "RESCHEDULE", 6, 2), "created");
  const pending = await latest(pickup);
  await upcoming.book(1, 3);
  assert.equal(await answer(renter, upcoming.thread, pending.id), "overlap");
  assert.equal(await answer(owner, upcoming.thread, pending.id, "WITHDRAW"), "created");
  assert.equal(await propose(owner, pickup, "PICKUP", "RESCHEDULE", 6, 2), "overlap");
  assert.deepEqual(await dates(pickup), { startAt: at(6), endAt: at(10), status: "CONFIRMED" });

  // Preparation keeps both the owner's evidence and an option to arrange a
  // later pickup. A pending approval from before preparation cannot carry over.
  assert.equal(await propose(renter, pickup, "PICKUP", "EXTEND", 6, 7), "created");
  const beforePhoto = await latest(pickup);
  const photo = await db.bookingEvidencePhoto.create({ data: {
    bookingId: pickup, uploaderId: ownerId, stage: "HANDOFF_OWNER", mimeType: "image/png", data, preparationRole: "CAMERA",
  } });
  const preparation = await db.handoff.create({ data: {
    bookingId: pickup, timestamp: at(0), performedBy: ownerId, ownerConditionConfirmed: true,
  } });
  await db.booking.update({ where: { id: pickup }, data: { status: "HANDOFF_PENDING" } });
  assert.equal(await answer(owner, upcoming.thread, beforePhoto.id), "expired");
  assert.equal(await propose(renter, pickup, "PICKUP", "EXTEND", 6, 8), "created");
  assert.equal(await answer(owner, upcoming.thread, (await latest(pickup)).id), "created");
  assert.deepEqual(await dates(pickup), { startAt: at(8), endAt: at(10), status: "HANDOFF_PENDING" });
  assert.deepEqual(await db.handoff.findUnique({ where: { bookingId: pickup } }), preparation);
  assert.deepEqual(await db.bookingEvidencePhoto.findUnique({ where: { id: photo.id } }), photo);

  // A verified arrival after the request closes the slot, even once its GPS token expires.
  assert.equal(await propose(owner, bookingId, "RETURN", "RESCHEDULE", 7, 4), "created");
  const last = await latest(bookingId);
  await db.meetupCheckIn.create({ data: { bookingId, userId: renterId, purpose: "RETURN", role: "BORROWER",
    outcome: "VERIFIED", reason: "LOCATION", policyVersion: "fixture", requestKey: randomUUID(),
    requestHash: "a".repeat(64), createdAt: at(-0.1), expiresAt: at(-0.05) } });
  assert.equal((await latest(bookingId)).status, "EXPIRED");
  const activePair = await db.conversation.findUniqueOrThrow({ where: { id: active.thread } });
  const checkedIn = await handoffPanel(db, activePair);
  assert.equal(checkedIn.bookings.length, 0);
  assert.equal(checkedIn.unavailable[0].bookingId, bookingId);
  assert.equal(checkedIn.unavailable[0].overdue, false);
  assert.equal(await answer(renter, active.thread, last.id), "expired");
  assert.deepEqual(await dates(bookingId), { startAt: at(-2), endAt: at(7), status: "IN_USE" });

  const overdue = await fixture("Overdue pickup");
  const lateBooking = await overdue.book(-1, 2);
  const latePair = await db.conversation.findUniqueOrThrow({ where: { id: overdue.thread } });
  const latePanel = await handoffPanel(db, latePair);
  assert.equal(latePanel.bookings.length, 0);
  assert.equal(latePanel.unavailable.length, 1);
  assert.equal(latePanel.unavailable[0].bookingId, lateBooking);
  assert.equal(latePanel.unavailable[0].overdue, true);
  assert.equal(await propose(owner, lateBooking, "PICKUP", "RESCHEDULE", -1, 1, overdue.thread), "expired");

  // The inbox query runs as the restricted application login. Tied activity
  // times must paginate by id, including threads with no visible messages.
  const previousChat = process.env.CHAT_ENABLED;
  process.env.CHAT_ENABLED = "true";
  try {
    await db.conversation.updateMany({
      where: { ownerId, borrowerId: renterId }, data: { lastActivityAt: at(0) },
    });
    const first = await inboxPage(db, ownerId, 1);
    assert.equal(first.nextBefore, `${at(0).toISOString()}_${overdue.thread}`);
    assert.equal(first.conversations[0].latestMessage, null);
    const secondPage = await inboxPage(db, ownerId, 2, { lastActivityAt: at(0), id: overdue.thread });
    assert.deepEqual(secondPage.conversations.map(c => c.id), [active.thread, upcoming.thread]);
    assert.equal(secondPage.nextBefore, null);
    assert.equal(secondPage.conversations[0].contactRestricted, false);
    assert.deepEqual((await inboxPage(db, outsider.id, 20)).conversations, []);
    assert.equal(contactEnabled({ ownerId, borrowerId: renterId, owner: { accountStatus: "SUSPENDED" },
      borrower: { accountStatus: "ACTIVE" } }), false);

    const sent = (sequence: number, status: "FLAGGED" | "HELD" | "REJECTED") =>
      db.chatMessage.create({ data: {
        conversationId: active.thread, senderId: renterId, clientMessageId: randomUUID(),
        requestHash: "a".repeat(64), contentHash: "b".repeat(64), normalizedHash: "c".repeat(64),
        body: "Synthetic message " + sequence, sequence, updatedSequence: sequence,
        deliverySequence: status === "FLAGGED" ? sequence : null, status, categories: [],
        ruleCodes: status === "REJECTED" ? ["LINK_BLOCKED"] : [], policyVersion: "fixture",
      } });
    const delivered = await sent(1, "FLAGGED");
    await sent(2, "HELD");
    const rejected = await sent(3, "REJECTED");
    await db.conversation.update({ where: { id: active.thread }, data: { version: 3 } });
    const preview = async (viewer: number) =>
      (await inboxPage(db, viewer, 20)).conversations.find(c => c.id === active.thread)!;
    const recipient = await preview(ownerId);
    assert.equal(recipient.latestMessage?.id, delivered.id);
    assert.equal(recipient.unreadCount, 1);
    const sender = await preview(renterId);
    assert.equal(sender.latestMessage?.id, rejected.id);
    assert.equal(sender.latestMessage?.linkBlocked, true);
    assert.equal(sender.unreadCount, 0);
    await db.conversationParticipant.update({
      where: { conversationId_userId: { conversationId: active.thread, userId: ownerId } },
      data: { lastReadSequence: 1 },
    });
    assert.equal((await preview(ownerId)).unreadCount, 0);
    assert.equal((await preview(renterId)).otherReadSequence, 1);
    await db.userBlock.create({ data: block });
    assert.equal((await preview(ownerId)).blockedByMe, true);
    assert.equal((await preview(renterId)).blockedByMe, false);
    assert.equal((await preview(renterId)).contactRestricted, true);
    await db.userBlock.delete({ where: { blockerId_blockedId: block } });
  } finally {
    if (previousChat === undefined) delete process.env.CHAT_ENABLED;
    else process.env.CHAT_ENABLED = previousChat;
  }
}
