import { policyInstalled } from "../return-policy/service";
import { Prisma } from "@prisma/client";
import { GRACE_MINUTES, RETURN_REVIEW_HOURS, type ReturnFinding, type Stage } from "./policy";

type Database = Pick<Prisma.TransactionClient, "$queryRaw">;

// The opt-in SQL proposal is installed separately in owned test databases.
// No bootstrap, implicit grant or client flag enables early decisions.
export async function returnReviewInstalled(db: Database) {
  const [row] = await db.$queryRaw<{ installed: boolean }[]>`
    SELECT to_regclass('manual_panel.return_review') IS NOT NULL
      AND to_regprocedure('manual_panel.confirm_return_finding(text,integer,integer,text,integer)') IS NOT NULL
      AND to_regprocedure('manual_panel.decide_return_finding(text,integer,integer,text,text,text,integer)') IS NOT NULL
      AS installed`;
  return row.installed;
}

export async function confirmReturnFinding(db: Database, token: string, actor: number, id: number,
  finding: ReturnFinding, revision: number) {
  if (!await returnReviewInstalled(db)) return { result: "unavailable" };
  const [row] = await db.$queryRaw<{ result: string }[]>`
    SELECT manual_panel.confirm_return_finding(${token}::text,${actor}::int,${id}::int,
      ${finding}::text,${revision}::int) AS result`;
  return row;
}

// The same source supplies the member and administrative projections. An
// unupgraded database can never produce an agreement or a confirmation form.
export async function returnReviewSource(db: Database) {
  if (await returnReviewInstalled(db)) return Prisma.sql`manual_panel.return_review`;
  return Prisma.sql`(SELECT NULL::int AS booking_id, NULL::timestamp AS due_at,
    NULL::int AS revision, NULL::text AS owner_finding, NULL::text AS renter_finding,
    NULL::text AS agreed, NULL::timestamp AS review_at WHERE false)`;
}

export const databaseNow = Prisma.sql`(statement_timestamp() AT TIME ZONE 'UTC')`;
export const returnDelay = Prisma.sql`make_interval(hours => ${RETURN_REVIEW_HOURS}::int)`;

// The legacy queue hides the first 30 minutes. Read the same guarded
// schedule and decisions so overdue investigations open at the appointment,
// while the deadline and a possible agreement control decision readiness.
export async function attendanceQueue(db: Database) {
  const source = await returnReviewSource(db);
  const legacy = await policyInstalled(db)
    ? Prisma.sql`AND (stage<>'RETURN' OR NOT EXISTS (SELECT FROM manual_panel.return_policy p WHERE p.booking_id=q.booking_id))`
    : Prisma.empty;
  return Prisma.sql`
    SELECT *, (stage='RETURN' AND due_at <= ${databaseNow}) IS TRUE AS outstanding
    FROM (
      SELECT COALESCE(s.booking_id,d.booking_id) AS booking_id, stage, COALESCE(rr.due_at, s.due_at) AS due_at,
        COALESCE(rr.review_at, s.due_at + CASE WHEN stage='RETURN' THEN ${returnDelay}
          ELSE make_interval(mins => ${GRACE_MINUTES}::int) END) AS review_at,
        s.reviewable, s.open_dispute_id, d.action, d.note, d.recorded_at,
        rr.revision, rr.owner_finding, rr.renter_finding, rr.agreed
      FROM (manual_panel.attendance_schedule s FULL JOIN manual_panel.attendance_decision d
        USING (booking_id,stage))
      LEFT JOIN ${source} rr ON s.stage='RETURN' AND rr.booking_id=s.booking_id AND d.action IS NULL
    ) q
    WHERE (action IS NOT NULL OR (stage='PICKUP' AND reviewable)
      OR (stage='RETURN' AND due_at <= ${databaseNow})) ${legacy}`;
}

export async function writeAttendance(db: Database, token: string, actor: number, id: number,
  stage: Stage, action: string, note: string, review: unknown, revision?: number) {
  const initialReturn = stage === "RETURN" && (action === "OWNER" || action === "RENTER" || action === "DISMISS");
  if (initialReturn && await policyInstalled(db)) {
    const [active] = await db.$queryRaw<{booking_id:number}[]>`
      SELECT booking_id FROM manual_panel.return_policy WHERE booking_id=${id}`;
    if (active) return { result: "unavailable" };
  }
  // Only the locked function can independently validate both votes, the
  // current revision, reviewer, statements and custody at decision time.
  if (initialReturn && revision !== undefined) {
    if (!await returnReviewInstalled(db)) return { result: "unavailable" };
    const [row] = await db.$queryRaw<{ result: string }[]>`
      SELECT manual_panel.decide_return_finding(${token}::text,${actor}::int,${id}::int,
        ${action}::text,${note}::text,${review}::text,${revision}::int) AS result`;
    return row;
  }
  // The original SQL function allows a decision at the statement boundary.
  // Keep the 24-hour guard in the write statement even for older clients.
  const [row] = await db.$queryRaw<{ result: string }[]>`
    SELECT CASE WHEN ${initialReturn} AND NOT EXISTS (
      SELECT FROM "Booking" WHERE id=${id}::int AND "endAt" + ${returnDelay} <= ${databaseNow} FOR UPDATE
    ) THEN 'waiting' ELSE manual_panel.record_attendance(
      ${token}::text,${actor}::int,${id}::int,${stage}::text,${action}::text,${note}::text,${review}::text
    ) END AS result`;
  return row;
}

export async function countTrustReviews(db: Database) {
  const eligible = await attendanceQueue(db);
  const [row] = await db.$queryRaw<{ count: number; returns: number }[]>`
    SELECT count(*) FILTER (WHERE action IS NULL AND open_dispute_id IS NULL
             AND (review_at <= ${databaseNow} OR agreed IS NOT NULL))::int AS count,
           count(*) FILTER (WHERE outstanding)::int AS returns
    FROM (${eligible}) q`;
  return row;
}
