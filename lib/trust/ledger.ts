import { Prisma } from "@prisma/client";
import type { Stage } from "./policy";

type Database = Pick<Prisma.TransactionClient, "$queryRaw">;
type RunQuery = <T>(query: Prisma.PrismaPromise<T>) => Promise<T>;

// The database gates the first decision after locking the booking and validating
// the session. The trusted service binds timing to the same transaction.
export async function writeAttendance(db: Database, token: string, actor: number, id: number,
  stage: Stage, action: string, note: string, review: unknown, run: RunQuery = query => query) {
  const [row] = await run(db.$queryRaw<{ result: string }[]>`
    SELECT manual_panel.record_attendance(
      ${token}::text,${actor}::int,${id}::int,${stage}::text,${action}::text,${note}::text,${review}::text
    ) AS result`);
  return row;
}

// The dashboard count and queue prioritize requests with no later reply.
export function caseQueue(token: string, adminId: number, bookingId?: number) {
  return Prisma.sql`WITH cases AS MATERIALIZED (
    SELECT q.*, CASE WHEN q.outstanding AND q.action='RENTER'
      THEN manual_panel.return_case_status(${token}::text,${adminId}::int,q.booking_id)
      END AS "returnCase"
    FROM manual_panel.attendance_queue q
    ${bookingId === undefined ? Prisma.empty : Prisma.sql`WHERE q.booking_id=${bookingId}::int`}
  ), eligible AS MATERIALIZED (
    SELECT *, (("returnCase"->>'requestedAt')::timestamptz >=
      COALESCE(("returnCase"#>>'{update,at}')::timestamptz,'-infinity'::timestamptz)) IS TRUE AS requested
    FROM cases
  )`;
}

export function countTrustReviews(db: Database, token: string, adminId: number) {
  return db.$queryRaw<{ count: number; returns: number; requested: number }[]>`
    ${caseQueue(token, adminId)}
    SELECT count(*) FILTER (WHERE decision_ready)::int AS count,
           count(*) FILTER (WHERE outstanding)::int AS returns,
           count(*) FILTER (WHERE requested)::int AS requested
    FROM eligible`;
}
