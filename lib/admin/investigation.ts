import { type RentalCustody, custodyDescription } from "../rental-custody";
import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/auth";
import { AdminInputError } from "./auth";
import { adminRecordId } from "./query";
import { queueRows } from "./workbench-sql";
import type { WorkbenchCategory, Reason } from "./workbench-catalog";
export type InvestigationKind = "BOOKING" | "LISTING" | "REPORT" | "DISPUTE";
type BookingChecks = {
  description: string;
  handoff: boolean;
  submittedReturn: boolean;
  physicalReturn: boolean;
  ownerReceipt: boolean;
  qrReceipt: boolean;
  acceptedInspection: boolean;
  openDispute: boolean;
  resolvedDisputes: number;
  adminClosed: boolean;
};
export type InvestigationSummary = {
  kind: InvestigationKind;
  id: number;
  status: string;
  asOf: string;
  matches: { category: WorkbenchCategory; reasons: Reason[] }[];
  booking: BookingChecks | null;
  listing: { restricted: boolean; openReports: number } | null;
  related: { kind: "BOOKING" | "LISTING"; id: number; href: string } | null;
};
/** The record comes only from its validated detail route. Navigation is not an input. */
export async function getInvestigationSummary(
  kind: InvestigationKind,
  rawId: string,
): Promise<InvestigationSummary> {
  const user = await getCurrentUser();
  if (!user) throw new AdminInputError("Authentication required.", 401);
  if (user.role !== "ADMIN" || user.accountStatus !== "ACTIVE")
    throw new AdminInputError("Administrator permission required.", 403);
  if (!["BOOKING", "LISTING", "REPORT", "DISPUTE"].includes(kind))
    throw new AdminInputError("Unknown record kind.");
  const id = adminRecordId(rawId),
    asOf = new Date();
  return prisma.$transaction(
    async (tx) => {
      let status: string,
        bookingId: number | null = kind === "BOOKING" ? id : null,
        listingId: number | null = kind === "LISTING" ? id : null;
      let related: InvestigationSummary["related"] = null;
      if (kind === "BOOKING") {
        const record = await tx.booking.findUnique({
          where: { id },
          select: { status: true },
        });
        if (!record) throw new AdminInputError("Record not found.", 404);
        status = record.status;
      } else if (kind === "LISTING") {
        const record = await tx.listing.findUnique({
          where: { id },
          select: { status: true },
        });
        if (!record) throw new AdminInputError("Record not found.", 404);
        status = record.status;
      } else if (kind === "REPORT") {
        const record = await tx.listingReport.findUnique({
          where: { id },
          select: { status: true, listingId: true },
        });
        if (!record) throw new AdminInputError("Record not found.", 404);
        status = record.status;
        listingId = record.listingId;
        related = {
          kind: "LISTING",
          id: listingId,
          href: `/admin/listings/${listingId}`,
        };
      } else {
        const record = await tx.dispute.findUnique({
          where: { id },
          select: { status: true, bookingId: true },
        });
        if (!record) throw new AdminInputError("Record not found.", 404);
        status = record.status;
        bookingId = record.bookingId;
        related = {
          kind: "BOOKING",
          id: bookingId,
          href: `/admin/bookings/${bookingId}`,
        };
      }
      let matches: InvestigationSummary["matches"];
      let booking: BookingChecks | null = null;
      if (bookingId !== null) {
        // Use the very same custody snapshot for the queue reasons, receipt
        // paths and description. A dispute's reasons belong to its own ID.
        const rows = queueRows(asOf, { bookingId });
        const [f] = await tx.$queryRaw<(RentalCustody & {
          owner_receipt: boolean;
          qr_receipt: boolean;
          resolved: number;
          matches: InvestigationSummary["matches"];
        })[]>`${rows}
          SELECT f.*,
            (SELECT count(*)::int FROM "Dispute" d WHERE d."bookingId"=f.id AND d.status='RESOLVED') resolved,
            COALESCE((SELECT jsonb_agg(jsonb_build_object('category',category,'reasons',reasons) ORDER BY category)
              FROM entries WHERE kind=${kind} AND id=${id}), '[]'::jsonb) matches
          FROM flags f`;
        if (!f) throw new AdminInputError("Related booking unavailable.", 404);
        matches = f.matches;
        booking = {
          description: custodyDescription(f),
          handoff: f.pickupAt !== null,
          submittedReturn: f.submitted,
          physicalReturn: f.receivedAt !== null,
          ownerReceipt: f.owner_receipt,
          qrReceipt: f.qr_receipt,
          acceptedInspection: f.inspectionAccepted,
          openDispute: f.openCase,
          resolvedDisputes: f.resolved,
          adminClosed: f.status === "ADMIN_CLOSED",
        };
      } else {
        const rows = queueRows(asOf, kind === "LISTING" ? { listingId: id } : { reportOnly: true });
        matches = await tx.$queryRaw<InvestigationSummary["matches"]>`
          ${rows} SELECT category,reasons FROM entries WHERE kind=${kind} AND id=${id} ORDER BY category`;
      }
      let listing: InvestigationSummary["listing"] = null;
      if (listingId !== null) {
        const l = await tx.listing.findUnique({
          where: { id: listingId },
          select: {
            adminRestricted: true,
            _count: { select: { reports: { where: { status: "OPEN" } } } },
          },
        });
        if (!l) throw new AdminInputError("Related listing unavailable.", 404);
        listing = {
          restricted: l.adminRestricted,
          openReports: l._count.reports,
        };
      }
      return {
        kind,
        id,
        status,
        asOf: asOf.toISOString(),
        matches,
        booking,
        listing,
        related,
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
}
