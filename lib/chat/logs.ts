import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { fail } from "./http";

async function requireActiveAdmin(tx: Prisma.TransactionClient, adminId: number) {
  // Keep the role check in force until the audit entry commits.
  const admins = await tx.$queryRaw<{ id: number }[]>`
    SELECT id FROM "User" WHERE id = ${adminId}
      AND role = 'ADMIN' AND "accountStatus" = 'ACTIVE' FOR SHARE`;
  if (!admins.length) fail(403, "ADMIN_REQUIRED", "Active administrator permission required.");
}

export async function listChatLogs(
  adminId: number, limit: number, before?: number, bookingId?: number, conversationId?: number,
) {
  return prisma.$transaction(async (tx) => {
    await requireActiveAdmin(tx, adminId);
    // A booking identifies the listing and both participants. Individual messages
    // may predate the booking or have no explicit booking reference.
    const booking = bookingId && await tx.booking.findUnique({
      where: { id: bookingId }, select: { listingId: true, ownerId: true, renterId: true },
    });
    if (bookingId && !booking) return { conversations: [], nextBefore: null };

    const rows = await tx.conversation.findMany({
      where: {
        id: { equals: conversationId, lt: before },
        ownerId: { not: adminId }, borrowerId: { not: adminId },
        ...(booking && { AND: { listingId: booking.listingId, ownerId: booking.ownerId, borrowerId: booking.renterId } }),
      },
      select: {
        id: true, listingId: true, ownerId: true, borrowerId: true, lastActivityAt: true,
        listing: { select: { title: true } },
        owner: { select: { name: true } }, borrower: { select: { name: true } },
      },
      orderBy: { id: "desc" }, take: limit + 1,
    });
    return { conversations: rows.slice(0, limit), nextBefore: rows.length > limit ? rows[limit - 1].id : null };
  });
}

export async function readChatLog(
  adminId: number, conversationId: number, purpose: unknown, limit: number, before?: number,
) {
  if (purpose !== "LATE_RETURN" && purpose !== "NON_RETURN" && purpose !== "CHAT_ABUSE") {
    fail(400, "INVALID_INPUT", "Choose a review reason before opening messages.");
  }
  return prisma.$transaction(async (tx) => {
    await requireActiveAdmin(tx, adminId);
    const allowed = await tx.$queryRaw<{ id: number }[]>`
      SELECT id FROM "Conversation" WHERE id = ${conversationId}
        AND "ownerId" <> ${adminId} AND "borrowerId" <> ${adminId} FOR SHARE`;
    if (!allowed.length) fail(404, "NOT_FOUND", "Conversation not found.");

    // Page by original send order, including held and rejected messages. Avoid
    // fetching even the lookahead row's body without a corresponding audit ID.
    const rows = await tx.chatMessage.findMany({
      where: { conversationId, sequence: { lt: before } },
      select: { id: true, sequence: true }, orderBy: { sequence: "desc" }, take: limit + 1,
    });
    const messageIds = rows.slice(0, limit).reverse().map(({ id }) => id);
    await tx.adminAuditLog.create({
      data: {
        adminId, action: "CHAT_LOG_VIEWED", targetType: "CONVERSATION", targetId: conversationId,
        reason: purpose, previousState: {}, newState: { messageIds },
      },
      select: { id: true },
    });
    const messages = await tx.chatMessage.findMany({
      where: { conversationId, id: { in: messageIds } }, orderBy: { sequence: "asc" },
      select: {
        id: true, sequence: true, senderId: true, body: true,
        status: true, bookingId: true, createdAt: true,
      },
    });
    return { messages, nextBefore: rows.length > limit ? rows[limit - 1].sequence : null };
  });
}
