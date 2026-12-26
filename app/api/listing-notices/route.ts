import { parsePathId } from "@/lib/api-validation";
import { apiError } from "@/lib/api-response";
import { listingPauseUntil } from "@/lib/listing-moderation";
import { ownerNoticeResponse } from "@/lib/listing-notice-reader";
import { safeListingCategory, type ListingNotice } from "@/lib/listing-notice-types";
import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  return ownerNoticeResponse(request, async (ownerId) => {
    const query = new URL(request.url).searchParams;
    const unread = query.get("unread") === "1";
    const before = parsePathId(query.get("before") ?? "");
    if ((query.has("before") && (!before || unread)) || (query.has("unread") && !unread))
      return apiError("Invalid notice filter.", 400);

    const [rows, pausedUntil] = await Promise.all([
      prisma.listingNotice.findMany({
        where: {
          incident: { ownerId },
          ...(unread && { acknowledgedAt: null, superseded: false }),
          ...(before && { id: { lt: before } }),
        },
        orderBy: { id: "desc" }, take: unread ? 1 : 21,
        select: {
          id: true, title: true, kind: true, createdAt: true, acknowledgedAt: true, superseded: true, escalated: true,
          report: { select: { reason: true } },
          incident: { select: {
            listingId: true, violationNumber: true, pausedUntil: true, closedAt: true,
            listing: { select: { removedAt: true, adminRestricted: true } },
          } },
        },
      }),
      unread ? null : listingPauseUntil(prisma, ownerId),
    ]);
    const notices: ListingNotice[] = rows.slice(0, 20).map(row => {
      const { incident, kind } = row;
      const confirmed = kind === "RESTRICTED" || kind === "REMOVED";
      return {
        id: row.id, kind: kind as ListingNotice["kind"], title: row.title,
        category: safeListingCategory(row.report.reason),
        listingId: incident.listingId, escalated: row.escalated, superseded: row.superseded,
        createdAt: row.createdAt.toISOString(), acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
        violationNumber: confirmed ? incident.violationNumber : null,
        pausedUntil: confirmed ? incident.pausedUntil?.toISOString() ?? null : null,
        removed: !!incident.listing.removedAt, restricted: incident.listing.adminRestricted,
        pending: !incident.closedAt,
      };
    });
    return Response.json({ notices, nextCursor: rows.length > 20 ? notices[19].id : null, pausedUntil });
  });
}
