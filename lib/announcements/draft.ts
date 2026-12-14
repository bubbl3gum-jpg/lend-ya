import type { Prisma } from "@prisma/client";

export async function publishToMembers(
  tx: Prisma.TransactionClient,
  token: string,
  actor: number,
  id: string,
  version: number,
  days: number,
  requestId: string,
  hash: string,
) {
  const [row] = await tx.$queryRaw<{ version: number | null }[]>`
    SELECT manual_panel.publish_member_notice(
      ${token}, ${actor}::int, ${id}::uuid, ${version}::int,
      ${days}::int, ${requestId}::uuid, ${hash}) AS version`;
  return row.version;
}

export async function activeMemberPublications(
  tx: Prisma.TransactionClient,
  tokenHash: string,
) {
  return tx.$queryRaw<{
    id: string; title: string; body: string; startsAt: Date; expiresAt: Date;
  }[]>`
    SELECT a.id,a.title,a.body,a."startsAt",a."expiresAt"
    FROM manual_panel.member_publication p
    JOIN public."Announcement" a ON a.id=p.announcement_id AND a.version=p.version
    WHERE a.state='PUBLISHED' AND a."startsAt"<=statement_timestamp()
      AND a."expiresAt">statement_timestamp()
      AND EXISTS (SELECT FROM public."AuthSession" s WHERE s."tokenHash"=${tokenHash}
        AND s."expiresAt">statement_timestamp() AT TIME ZONE 'UTC')
    ORDER BY a."startsAt" DESC, a.id LIMIT 100`;
}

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
