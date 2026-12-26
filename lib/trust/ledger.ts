import { Prisma } from "@prisma/client";
import { RETURN_REVIEW_HOURS, type Stage } from "./policy";

type Database = Pick<Prisma.TransactionClient, "$queryRaw">;

// Caller holds the Booking row lock. Both verified participants can still
// refresh their expiring QR check-ins after the attendance deadline.
export async function pickupExpired(db: Database, bookingId: number) {
  const rows = await db.$queryRaw<{ booking_id: number }[]>`
    SELECT booking_id FROM manual_panel.pickup_window WHERE booking_id=${bookingId}
      AND deadline < clock_timestamp() AT TIME ZONE 'UTC' AND NOT (owner_verified AND renter_verified)`;
  return rows.length > 0;
}

// Booking end times and attendance_queue.due_at are UTC timestamps without a zone.
// The shared staging database still allows statements after 30 minutes. Enforce
// this site's longer wait for initial decisions in the same statement as the write.
const cutoff = Prisma.sql`(statement_timestamp() AT TIME ZONE 'UTC') - make_interval(hours => ${RETURN_REVIEW_HOURS}::int)`;

export const previewReviewFilter = Prisma.sql`AND (stage='PICKUP' OR due_at <= ${cutoff})`;

export async function writeAttendance(db: Database, token: string, actor: number, id: number,
  stage: Stage, action: string, note: string, review: unknown) {
  const initialReturn = stage === "RETURN" && (action === "OWNER" || action === "RENTER" || action === "DISMISS");
  const [row] = await db.$queryRaw<{ result: string }[]>`
    SELECT CASE WHEN ${initialReturn} AND NOT EXISTS (
      SELECT FROM "Booking" WHERE id=${id}::int AND "endAt" <= ${cutoff}
    ) THEN 'waiting' ELSE manual_panel.record_attendance(
      ${token}::text,${actor}::int,${id}::int,${stage}::text,${action}::text,${note}::text,${review}::text
    ) END AS result`;
  return row;
}

export async function countTrustReviews(db: Database) {
  const [row] = await db.$queryRaw<{ count: number; returns: number }[]>`
    SELECT count(*) FILTER (WHERE action IS NULL AND open_dispute_id IS NULL
             ${previewReviewFilter})::int AS count,
           count(*) FILTER (WHERE outstanding)::int AS returns
    FROM manual_panel.attendance_queue`;
  return row;
}
