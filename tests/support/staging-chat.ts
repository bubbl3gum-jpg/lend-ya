import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { blockContact, createConversation, history, inbox, markRead, reportContact, sendMessage } from "../../lib/chat/service";
import { listChatLogs, readChatLog } from "../../lib/chat/logs";
import { queue, claim, readCase, decide } from "../../lib/chat/moderation";
import { assistance } from "../../lib/meetup/service";
import { prisma } from "../../lib/prisma";
import { stagingDatabase, stagingRole } from "../../lib/staging-workspace";

// Invoked only by staging-database.integration.test.ts for its synthetic booking.
async function exerciseChat() {
  const url = new URL(process.env.DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.username, stagingRole);
  assert.equal(url.pathname, "/" + stagingDatabase);
  const bookingId = Number(process.argv[2]);
  assert.ok(Number.isSafeInteger(bookingId) && bookingId > 0);
  const where = { id: bookingId };
  const booking = await prisma.booking.findUniqueOrThrow({ where });
  const { listingId, renterId, ownerId } = booking;
  const { id: outsider } = await prisma.user.findFirstOrThrow({ where: { role: "ADMIN" } });

  const { conversationId: id } = await createConversation(renterId, { listingId });
  const request = { clientMessageId: randomUUID(), body: "Does the tent include stakes?", bookingId };
  const sent = await sendMessage(renterId, id, request);
  assert.equal(sent.replayed, false);
  assert.deepEqual(await sendMessage(renterId, id, request), { ...sent, replayed: true });
  assert.equal((await inbox(ownerId, 10)).conversations.find(c => c.id === id)?.unreadCount, 1);
  await assert.rejects(history(outsider, id, 10), { code: "NOT_FOUND" });
  const first = await history(ownerId, id, 10);
  assert.equal(first.conversation.peerBadge, "champion");
  assert.equal((await inbox(renterId, 10)).conversations.find(c => c.id === id)?.peerBadge, "trusted");
  assert.doesNotMatch(JSON.stringify(first.conversation), /trustScore|rewarded|misses/);
  assert.deepEqual(first.messages.map(m => m.body), [request.body]);
  await markRead(ownerId, id, { throughMessageId: sent.message.id });
  assert.equal((await history(ownerId, id, 10)).conversation.unreadCount, 0);
  assert.equal((await history(renterId, id, 10)).conversation.otherReadSequence, sent.message.deliverySequence);

  const block = () => blockContact(ownerId, id, { blocked: true });
  assert.equal((await block()).blocked, true);
  assert.equal((await block()).blocked, true);
  assert.equal((await history(renterId, id, 10)).conversation.peerBadge, undefined);
  assert.equal((await inbox(ownerId, 10)).conversations.find(c => c.id === id)?.peerBadge, undefined);
  const followUp = { clientMessageId: randomUUID(), body: "Is a bag included?" };
  await assert.rejects(sendMessage(renterId, id, followUp), { code: "CONTACT_BLOCKED" });
  const report = { messageId: sent.message.id, reason: "Synthetic staging report" };
  const filed = await reportContact(ownerId, id, report);
  assert.equal(filed.replayed, false);
  assert.deepEqual(await reportContact(ownerId, id, report), { ...filed, replayed: true });
  const entry = (await queue(outsider, 20)).cases.find(item => item.id === filed.caseId);
  assert.ok(entry && !entry.assignedTo && !entry.needsOtherReviewer);
  await assert.rejects(readCase(outsider, entry.id), {code:"CASE_SCOPE_REQUIRED"});
  await claim(outsider, entry.id);
  const detail = await readCase(outsider, entry.id);
  assert.equal(detail.messages[0].body, request.body);
  await decide(outsider, entry.id, {
    action: "DISMISS", classification: "NO_VIOLATION", reason: "Synthetic staging review", expectedVersion: detail.case.version,
  });
  assert.equal((await queue(outsider, 20)).cases.length, 0);
  assert.equal((await listChatLogs(outsider, 10, undefined, bookingId)).conversations[0].id, id);
  assert.equal((await readChatLog(outsider, id, 10)).messages[0].body, request.body);
  assert.equal(await prisma.adminAuditLog.count({where:{action:"CHAT_LOG_VIEWED",targetId:id}}), 1);
  await blockContact(ownerId, id, { blocked: false });
  await sendMessage(renterId, id, followUp);
  const delta = await history(ownerId, id, 10, first.cursor);
  assert.equal(delta.conversation.peerBadge, "champion");
  assert.deepEqual(delta.messages.map(m => m.body), [followUp.body]);
  const gps = await assistance(bookingId, ownerId, { reason: "LOCATION_PROBLEM" });
  const safety = await assistance(bookingId, ownerId, { reason: "SAFETY_CONCERN" });
  assert.ok(gps.caseId && safety.caseId && gps.caseId !== safety.caseId);
  assert.equal((await assistance(bookingId, ownerId, { reason: "SAFETY_CONCERN" })).caseId, safety.caseId);
  await claim(outsider, safety.caseId);
  const help = await readCase(outsider, safety.caseId);
  assert.equal(help.case.category, "SAFETY_CONCERN");
  const close = { classification: "NO_VIOLATION", reason: "Safety advice provided", expectedVersion: help.case.version };
  await assert.rejects(decide(outsider, safety.caseId, { ...close, action: "WARN" }), { code: "INVALID_INPUT" });
  await decide(outsider, safety.caseId, { ...close, action: "DISMISS" });
  assert.deepEqual(await prisma.booking.findUniqueOrThrow({ where }), booking);
}

void exerciseChat().finally(() => prisma.$disconnect());
