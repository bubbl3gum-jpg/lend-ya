import "server-only";
import type { Prisma } from "@prisma/client";
import type { ListingNotice } from "./listing-notice-types";

type Tx = Prisma.TransactionClient;

export async function listingPauseUntil(db: Pick<Tx, "$queryRaw">, ownerId: number) {
  const [row] = await db.$queryRaw<{ pausedUntil: Date }[]>`
    SELECT "pausedUntil" FROM "ListingIncident"
    WHERE "ownerId" = ${ownerId} AND "violationNumber" = 3 AND "pausedUntil" > clock_timestamp()
  `;
  return row?.pausedUntil ?? null;
}

async function notify(tx: Tx, incidentId: number, reportId: number, title: string,
  kind: ListingNotice["kind"], escalated = false) {
  // A newer decision retires the previous popup. Both messages remain in history.
  await tx.listingNotice.updateMany({
    where: { incidentId, superseded: false },
    data: { superseded: true },
  });
  // Use the database clock and only the columns the staging app can insert.
  await tx.$executeRaw`INSERT INTO "ListingNotice" ("incidentId","reportId",title,kind,escalated)
    VALUES (${incidentId}, ${reportId}, ${title}, ${kind}, ${escalated})`;
}

// The caller holds the owner's row, then the listing row, until the audit and
// report decision commit. Concurrent reviews for different listings serialize too.
export async function recordListingDecision(
  tx: Tx, report: { id: number; listingId: number },
  listing: { title: string; ownerId: number; removedAt: Date | null },
  decision: "UPHOLD" | "REMOVE" | "DISMISS", escalate: boolean,
) {
  const { listingId } = report;
  const { ownerId, title } = listing;
  const incident = await tx.listingIncident.findFirstOrThrow({
    where: { listingId, ownerId, closedAt: null },
    include: { notices: { orderBy: { id: "desc" }, take: 1, select: { kind: true } } },
  });
  const pending = await tx.listingReport.findFirst({
    where: { listingId, status: "OPEN" }, select: { id: true },
  });
  const confirmed = decision !== "DISMISS";
  let { violationNumber, pausedUntil, reviewRequestedAt, reviewReportId } = incident;
  const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  if (confirmed && violationNumber === null) {
    const prior = await tx.listingIncident.aggregate({ where: { ownerId }, _max: { violationNumber: true } });
    violationNumber = (prior._max.violationNumber ?? 0) + 1;
    if (violationNumber === 3) pausedUntil = new Date(now.getTime() + 7 * 86_400_000);
  }
  const requestReview = confirmed && !reviewRequestedAt && (escalate || (violationNumber ?? 0) >= 4);
  if (requestReview) {
    reviewRequestedAt = now;
    reviewReportId = report.id;
  }
  await tx.listingIncident.update({
    where: { id: incident.id },
    data: { violationNumber, pausedUntil, reviewRequestedAt, reviewReportId, closedAt: pending ? null : now },
  });
  if (confirmed) {
    const kind = decision === "REMOVE" || listing.removedAt ? "REMOVED" : "RESTRICTED";
    if (incident.notices[0]?.kind !== kind || requestReview)
      await notify(tx, incident.id, report.id, title, kind, !!reviewRequestedAt);
  } else if (!pending && violationNumber === null) {
    await notify(tx, incident.id, report.id, title, "DISMISSED");
  }
  return {
    incidentId: incident.id, violationNumber, pausedUntil: pausedUntil?.toISOString() ?? null,
    reviewRequested: requestReview, seriousViolation: escalate,
  };
}

export async function recordListingRestoration(tx: Tx, listingId: number, title: string) {
  const last = await tx.listingNotice.findFirst({
    where: { incident: { listingId } }, orderBy: { id: "desc" },
    select: { incidentId: true, reportId: true, kind: true },
  });
  if (last?.kind === "RESTRICTED")
    await notify(tx, last.incidentId, last.reportId, title, "RESTORED");
}
