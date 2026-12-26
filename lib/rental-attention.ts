import "server-only";
import { prisma } from "@/lib/prisma";
import { chatAvailable } from "@/lib/chat/config";
import { primaryStagingService } from "@/lib/staging-config";
import { verifiedStagingWorkspace } from "@/lib/staging-workspace";

export async function incomingHandoffs(userId: number) {
  if (!chatAvailable(userId) || !primaryStagingService(process.env) ||
      !await verifiedStagingWorkspace(prisma)) return [];
  const rows = await prisma.$queryRaw<{ bookingId: number; conversationId: number; sender: number }[]>`
    SELECT h.booking_id AS "bookingId", c.id AS "conversationId", h.requester_id AS sender
    FROM manual_panel.handoff_history h
    JOIN "Conversation" c ON c.id=h.conversation_id
    JOIN "ConversationParticipant" p ON p."conversationId"=c.id AND p."userId"=${userId}
    JOIN "User" u ON u.id=h.requester_id AND u."accountStatus"='ACTIVE'
    WHERE h.status='PENDING' AND h.requester_id<>${userId}
      AND ${userId} IN (c."ownerId",c."borrowerId")
      AND h.requester_id IN (c."ownerId",c."borrowerId")
      AND NOT EXISTS (SELECT FROM "UserBlock" b WHERE
        (b."blockerId",b."blockedId") IN ((c."ownerId",c."borrowerId"),(c."borrowerId",c."ownerId")))
    ORDER BY h.id DESC`;
  return rows.filter(row => chatAvailable(row.sender));
}
