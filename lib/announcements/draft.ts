import type { Prisma } from "@prisma/client";

/** Leave state, audience, version and timestamps to Postgres. The staging
 * runtime can insert only the content and the authenticated creator. */
export async function insertDraft(
  tx: Prisma.TransactionClient,
  creatorId: number,
  title: string,
  body: string,
) {
  const [draft] = await tx.$queryRaw<{ id: string; version: number }[]>`
    INSERT INTO "Announcement" (title, body, "creatorId")
    VALUES (${title.trim()}, ${body.trim()}, ${creatorId})
    RETURNING id, version`;
  return draft;
}

export async function appendAnnouncementEvent(
  tx: Prisma.TransactionClient,
  event: Omit<Prisma.AnnouncementEventUncheckedCreateInput, "id" | "createdAt">,
) {
  await tx.$executeRaw`
    INSERT INTO "AnnouncementEvent" ("announcementId","actorId",action,"previousVersion",
      "resultingVersion","requestId","requestHash")
    VALUES (${event.announcementId}::uuid, ${event.actorId}, ${event.action}, ${event.previousVersion},
      ${event.resultingVersion}, ${event.requestId}::uuid, ${event.requestHash})`;
}
