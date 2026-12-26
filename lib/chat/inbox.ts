import { Prisma } from "@prisma/client";
import { chatAvailable } from "./config";

export type ContactPair = {
  ownerId: number;
  borrowerId: number;
  owner: { accountStatus: string };
  borrower: { accountStatus: string };
};
export function contactEnabled(c: ContactPair) {
  return c.owner.accountStatus === "ACTIVE" && c.borrower.accountStatus === "ACTIVE" &&
    chatAvailable(c.ownerId) && chatAvailable(c.borrowerId);
}

export function messageDto(m: { id: number; sequence: number; updatedSequence: number; deliverySequence: number | null; senderId: number; body: string; status: string; ruleCodes: string[]; bookingId: number | null; createdAt: Date }) {
  return { id: m.id, sequence: m.sequence, updatedSequence: m.updatedSequence, deliverySequence: m.deliverySequence, senderId: m.senderId, body: m.body, status: m.status, linkBlocked: m.status === "REJECTED" && m.ruleCodes.includes("LINK_BLOCKED"), bookingId: m.bookingId, createdAt: m.createdAt.toISOString() };
}

type InboxRow = {
  conversationId: number;
  lastActivityAt: Date;
  listingId: number;
  title: string;
  ownerId: number;
  ownerName: string;
  ownerStatus: string;
  borrowerId: number;
  borrowerName: string;
  borrowerStatus: string;
  lastReadSequence: number;
  otherReadSequence: number;
  blockedByMe: boolean;
  blockedByPeer: boolean;
  unreadCount: number;
} & (Parameters<typeof messageDto>[0] | { id: null });

/**
 * One snapshot for the entire inbox. Scope to both account membership and
 * participant records before looking up previews. Match readHistory visibility:
 * only the sender can see a held/rejected message, never count it as unread.
 */
export async function inboxPage(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  userId: number,
  limit: number,
  boundary?: { lastActivityAt: Date; id: number },
) {
  const rows = await db.$queryRaw<InboxRow[]>`
    WITH page AS (
      SELECT c.id AS "conversationId", c."listingId", c."lastActivityAt", c."ownerId", c."borrowerId",
             own."lastReadSequence", peer."lastReadSequence" AS "otherReadSequence", peer."userId" AS "peerId"
      FROM "Conversation" c
      JOIN "ConversationParticipant" own ON own."conversationId" = c.id AND own."userId" = ${userId}
      JOIN "ConversationParticipant" peer ON peer."conversationId" = c.id
        AND peer."userId" = CASE WHEN own."userId" = c."ownerId" THEN c."borrowerId" ELSE c."ownerId" END
      WHERE own."userId" IN (c."ownerId", c."borrowerId")
        ${boundary ? Prisma.sql`AND (c."lastActivityAt", c.id) < (${boundary.lastActivityAt}::timestamp, ${boundary.id})` : Prisma.empty}
      ORDER BY c."lastActivityAt" DESC, c.id DESC
      LIMIT ${limit + 1}
    )
    SELECT p.*, l.title, o.name AS "ownerName", o."accountStatus"::text AS "ownerStatus",
      b.name AS "borrowerName", b."accountStatus"::text AS "borrowerStatus",
      EXISTS (SELECT FROM "UserBlock" WHERE "blockerId" = ${userId} AND "blockedId" = p."peerId") AS "blockedByMe",
      EXISTS (SELECT FROM "UserBlock" WHERE "blockerId" = p."peerId" AND "blockedId" = ${userId}) AS "blockedByPeer",
      (SELECT count(*)::int FROM "ChatMessage" m
       WHERE m."conversationId" = p."conversationId" AND m."senderId" <> ${userId}
         AND m.status IN ('ALLOWED', 'FLAGGED') AND m."deliverySequence" > p."lastReadSequence") AS "unreadCount",
      latest.*
    FROM page p
    JOIN "Listing" l ON l.id = p."listingId"
    JOIN "User" o ON o.id = p."ownerId"
    JOIN "User" b ON b.id = p."borrowerId"
    LEFT JOIN LATERAL (
      SELECT m.id, m.sequence, m."updatedSequence", m."deliverySequence", m."senderId", m.body,
             m.status::text, m."ruleCodes", m."bookingId", m."createdAt"
      FROM "ChatMessage" m WHERE m."conversationId" = p."conversationId"
        AND (m.status IN ('ALLOWED', 'FLAGGED') OR m."senderId" = ${userId})
      ORDER BY m.sequence DESC LIMIT 1
    ) latest ON true
    ORDER BY p."lastActivityAt" DESC, p."conversationId" DESC`;

  const conversations = rows.slice(0, limit).map(row => ({
    id: row.conversationId,
    lastActivityAt: row.lastActivityAt.toISOString(),
    listing: { id: row.listingId, title: row.title },
    owner: { id: row.ownerId, name: row.ownerName },
    borrower: { id: row.borrowerId, name: row.borrowerName },
    lastReadSequence: row.lastReadSequence,
    otherReadSequence: row.otherReadSequence,
    unreadCount: row.unreadCount,
    blockedByMe: row.blockedByMe,
    contactRestricted: row.blockedByMe || row.blockedByPeer || !contactEnabled({
      ownerId: row.ownerId, borrowerId: row.borrowerId,
      owner: { accountStatus: row.ownerStatus }, borrower: { accountStatus: row.borrowerStatus },
    }),
    latestMessage: row.id === null ? null : messageDto(row),
  }));
  const last = conversations.at(-1);
  return { conversations, nextBefore: rows.length > limit && last ? `${last.lastActivityAt}_${last.id}` : null };
}
