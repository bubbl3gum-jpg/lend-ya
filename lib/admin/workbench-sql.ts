import "server-only";
import { Prisma } from "@prisma/client";

export function bookingCheckpointRows(includeReceiptPaths = false) {
  return Prisma.sql`SELECT b.id,b."listingId",c.ambiguous,b.status,b."createdAt",b."endAt",
    c."pickupAt" IS NOT NULL AS handoff_ok, c."receivedAt" IS NOT NULL AS return_ok,
    ${includeReceiptPaths ? Prisma.sql`c."bookingId",c.enrolled,c.prepared,c.submitted,c."openCase",c.inspected,
      c."inspectionAccepted",c."pickupAt",c."receivedAt",c."pickupProvenance",c."receiptProvenance",c.issued,c.scanned,
      (c."receivedAt" IS NOT NULL AND NOT c.enrolled) AS owner_receipt,
      (c."receivedAt" IS NOT NULL AND c.enrolled) AS qr_receipt,` : Prisma.empty}
    c.submitted AS return_submitted, c."inspectionAccepted" AS inspection_ok, c."openCase" AS open_case
    FROM "Booking" b JOIN "RentalCustody" c ON c."bookingId"=b.id`;
}

// Fixed SQL only. All request values use Prisma's parameter bindings. No evidence,
// free-text case contents, contact details, credentials or actor names are selected.
type DetailScope = { bookingId: number } | { listingId: number } | { reportOnly: true };

export function queueRows(asOf: Date, scope?: DetailScope) {
  // "flags" feeds several branches and is materialized. Filter before that
  // boundary on detail pages, preserving ALL competing bookings for a listing.
  const filter = !scope ? Prisma.empty
    : "bookingId" in scope ? Prisma.sql`WHERE b.id=${scope.bookingId}`
    : "listingId" in scope ? Prisma.sql`WHERE b."listingId"=${scope.listingId}`
    : Prisma.sql`WHERE false`;
  const detailed = !!scope && "bookingId" in scope;
  return Prisma.sql`WITH flags AS (${bookingCheckpointRows(detailed)} ${filter}), custody_by_listing AS (
    SELECT "listingId", bool_or(ambiguous) AS uncertain,
      count(*) FILTER (WHERE (handoff_ok OR ambiguous) AND NOT return_ok)>1 AS competing
    FROM flags GROUP BY "listingId"
  ), entries AS (
    SELECT 'BOOKING_CASES'::text category,id,'BOOKING'::text kind,status::text,status_time AS "recordedAt","endAt",NULL::int AS "relatedId",reasons FROM (
      SELECT *,"createdAt" status_time,array_remove(ARRAY[CASE WHEN status='DISPUTED' THEN 'DISPUTED_BOOKING_STATE' END,CASE WHEN open_case THEN 'OPEN_RENTAL_CASE' END],NULL) reasons FROM flags WHERE status='DISPUTED' OR open_case
    ) booking_cases
    UNION ALL
    SELECT 'RENTAL_END_PASSED',id,'BOOKING',status::text,"createdAt","endAt",NULL::int,ARRAY['AGREED_END_PASSED_RETURN_UNCONFIRMED'] FROM flags
    WHERE status IN ('IN_USE','RETURN_PENDING','DISPUTED','ADMIN_CLOSED') AND handoff_ok AND NOT return_ok AND "endAt"<(${asOf}::timestamptz AT TIME ZONE 'UTC')
    UNION ALL
    SELECT 'CUSTODY_REVIEW',id,'BOOKING',status::text,"createdAt","endAt",NULL::int,
      array_remove(ARRAY[
        CASE WHEN NOT handoff_ok THEN 'HANDOFF_RECORD_INCOMPLETE' END,
        CASE WHEN ((status='COMPLETED' AND NOT return_ok) OR (status='INSPECTION' AND NOT return_submitted)) THEN 'RETURN_RECORD_INCOMPLETE' END,
        CASE WHEN status='COMPLETED' AND NOT inspection_ok THEN 'INSPECTION_RECORD_INCOMPLETE' END,
        CASE WHEN status='ADMIN_CLOSED' AND NOT return_ok THEN 'ADMIN_CLOSED_RETURN_UNCONFIRMED' END],NULL)
    FROM flags WHERE status IN ('IN_USE','RETURN_PENDING','INSPECTION','COMPLETED','ADMIN_CLOSED') AND
      (NOT handoff_ok OR (((status='COMPLETED' AND NOT return_ok) OR (status='INSPECTION' AND NOT return_submitted))) OR (status='COMPLETED' AND NOT inspection_ok) OR (status='ADMIN_CLOSED' AND NOT return_ok))
    UNION ALL
    SELECT 'LISTING_REVIEW',l.id,'LISTING',l.status::text,l."createdAt",NULL::timestamp,NULL::int,
      array_remove(ARRAY[CASE WHEN l."adminRestricted" THEN 'ADMIN_RESTRICTED' END,
        CASE WHEN c.uncertain THEN 'AMBIGUOUS_CUSTODY' END,
        CASE WHEN c.competing THEN 'MULTIPLE_POSSIBLE_HOLDERS' END,CASE WHEN EXISTS(SELECT 1 FROM "ListingReport" p WHERE p."listingId"=l.id AND p.status='OPEN') THEN 'OPEN_LISTING_REPORT' END],NULL)
    FROM "Listing" l LEFT JOIN custody_by_listing c ON c."listingId"=l.id
    WHERE c.uncertain OR c.competing OR l."adminRestricted" OR EXISTS(SELECT 1 FROM "ListingReport" p WHERE p."listingId"=l.id AND p.status='OPEN')
    UNION ALL
    SELECT 'OPEN_REPORTS',id,'REPORT',status::text,"createdAt",NULL::timestamp,"listingId",ARRAY['OPEN_REPORT'] FROM "ListingReport" WHERE status='OPEN'
    UNION ALL
    SELECT 'OPEN_DISPUTES',id,'DISPUTE',status::text,"createdAt",NULL::timestamp,"bookingId",ARRAY['OPEN_DISPUTE'] FROM "Dispute" WHERE status='OPEN'
  )`;
}
