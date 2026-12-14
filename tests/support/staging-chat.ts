import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { blockContact, createConversation, history, inbox, markRead, reportContact, sendMessage } from "../../lib/chat/service";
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
  assert.deepEqual(first.messages.map(m => m.body), [request.body]);
  await markRead(ownerId, id, { throughMessageId: sent.message.id });
  assert.equal((await history(ownerId, id, 10)).conversation.unreadCount, 0);
  assert.equal((await history(renterId, id, 10)).conversation.otherReadSequence, sent.message.deliverySequence);

  const block = () => blockContact(ownerId, id, { blocked: true });
  assert.equal((await block()).blocked, true);
  assert.equal((await block()).blocked, true);
  const followUp = { clientMessageId: randomUUID(), body: "Is a bag included?" };
  await assert.rejects(sendMessage(renterId, id, followUp), { code: "CONTACT_BLOCKED" });
  const report = { messageId: sent.message.id, reason: "Synthetic staging report" };
  const filed = await reportContact(ownerId, id, report);
  assert.equal(filed.replayed, false);
  assert.deepEqual(await reportContact(ownerId, id, report), { ...filed, replayed: true });
  await blockContact(ownerId, id, { blocked: false });
  await sendMessage(renterId, id, followUp);
  const delta = await history(ownerId, id, 10, first.cursor);
  assert.deepEqual(delta.messages.map(m => m.body), [followUp.body]);
  assert.deepEqual(await prisma.booking.findUniqueOrThrow({ where }), booking);
}

void exerciseChat().finally(() => prisma.$disconnect());
