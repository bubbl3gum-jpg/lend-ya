import { chatApi, page } from "@/lib/chat/http";
import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  return chatApi(async (user) => {
    page(request, []);
    // Match member() and history() without fetching any conversation bodies.
    const [result] = await prisma.$queryRaw<{ unreadCount: number }[]>`
      SELECT COUNT(*)::int AS "unreadCount"
      FROM "ConversationParticipant" p
      JOIN "Conversation" c ON c.id = p."conversationId"
      JOIN "ChatMessage" m ON m."conversationId" = c.id
      WHERE p."userId" = ${user.id}
        AND p."userId" IN (c."ownerId", c."borrowerId")
        AND m."senderId" <> p."userId"
        AND m.status IN ('ALLOWED', 'FLAGGED')
        AND m."deliverySequence" > p."lastReadSequence"
    `;
    return result;
  });
}
