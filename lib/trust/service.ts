import "server-only";
import { cache } from "react";
import { Prisma } from "@prisma/client";
import { requireAdminPage } from "@/lib/admin/auth";
import { currentSessionToken, getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { countReturnIncidents } from "@/lib/return-policy/admin-queue";
import { policyInstalled, sweepReturns } from "@/lib/return-policy/service";
import { stagingOrigin } from "@/lib/staging-config";
import { verifiedStagingWorkspace } from "@/lib/staging-workspace";
import { attendanceQueue, countTrustReviews, databaseNow, returnDelay, returnReviewSource } from "./ledger";
import { recoveryWindow, scoreHistory, type MemberHandoff, type TrustRow, type TrustChange, type TrustSummary } from "./policy";

export const trustEnabled = cache(async () =>
  Boolean(stagingOrigin()) && await verifiedStagingWorkspace(prisma)
);

export async function memberTrustScores(ids: number[], db: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma) {
  const scores = new Map<number, TrustSummary>();
  if (!ids.length || !stagingOrigin()) return scores;
  if (!(db === prisma ? await trustEnabled() : await verifiedStagingWorkspace(db))) return scores;
  const rows = await db.$queryRaw<{ id: number; base: number | null; changes: TrustChange[] }[]>`
    SELECT u.id, u."trustScore" AS base,
      COALESCE(jsonb_agg(jsonb_build_object('stage', e.stage, 'points', e.points)
        ORDER BY e.at, e.booking_id, e.stage, e.points)
        FILTER (WHERE e.points IS NOT NULL), '[]'::jsonb) AS changes
    FROM "User" u LEFT JOIN manual_panel.trust_event e ON e.user_id=u.id
    WHERE u.id IN (${Prisma.join(ids)}) AND u.role='USER'
      AND NOT EXISTS (SELECT FROM "StaffAccountAssociation" s WHERE s."userId"=u.id)
      AND NOT EXISTS (SELECT FROM "ChatReviewer" r WHERE r."userId"=u.id)
    GROUP BY u.id, u."trustScore"`;
  for (const row of rows) scores.set(row.id, scoreHistory(row.base, row.changes));
  return scores;
}

export const memberTrust = cache(async (id: number) =>
  (await memberTrustScores([id])).get(id) ?? null
);

type BonusResult = "EARNED" | "AWAITING_APPROVAL" | "DISPUTE" | "NO_SHOW" | "INCOMPLETE";

// Do not expose either participant's individual penalties on the other's page.
export async function bookingTrust(id: number) {
  if (!(await trustEnabled())) return null;
  const user = await getCurrentUser();
  if (user?.role !== "USER") return null;
  const [row] = await prisma.$queryRaw<{
    bonus: BonusResult | null;
    deductions: { id: number; points: number }[];
  }[]>`
    SELECT c.result AS bonus, COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', d.id, 'points', v.deduction))
      FROM "Dispute" d JOIN manual_panel.dispute_review v ON v.dispute_id=d.id
      WHERE d."bookingId"=b.id AND v.action='CONFIRM'
        AND CASE v.subject WHEN 'OWNER' THEN b."ownerId" WHEN 'RENTER' THEN b."renterId" END=${user.id}
    ),'[]'::jsonb) AS deductions
    FROM "Booking" b LEFT JOIN manual_panel.trust_completion c ON c.booking_id=b.id
    WHERE b.id=${id} AND ${user.id} IN (b."ownerId", b."renterId")`;
  return row ?? null;
}

type Dated<T, K extends keyof T> = Omit<T, K> & { [P in K]: null extends T[P] ? Date | null : Date };

// PostgreSQL JSON timestamps can contain six fractional digits. Keep full
// precision in the ledger and format only the web projection as JS instants.
function displayPlan(plan: MemberHandoff["reschedule"]) {
  return plan ? { ...plan, at: new Date(plan.at).toISOString() } : null;
}

function displayFollowUp(history: TrustRow["followUp"]) {
  if (!history) return null;
  const stamp = (at: string | null) => at && new Date(at).toISOString();
  return {
    ...history,
    contactedAt: stamp(history.contactedAt),
    investigatedAt: stamp(history.investigatedAt),
    reportedAt: stamp(history.reportedAt),
  };
}

async function handoffs(ids: number[], withEstimate = false) {
  if (!ids.length || !(await trustEnabled())) return [];
  const user = await getCurrentUser();
  if (user?.role !== "USER") return [];
  const reviewSource = await returnReviewSource(prisma);
  const appointmentSource = await policyInstalled(prisma)
    ? Prisma.sql`manual_panel.return_policy`
    : Prisma.sql`(SELECT NULL::int AS booking_id, NULL::timestamp AS due_at WHERE false)`;
  // Only the viewing participant's statement and individual outcome leave the database.
  const rows = await prisma.$queryRaw<(Dated<MemberHandoff, "asOf" | "dueAt"> & { confirmedAt: Date | null; reviewDeadline: Date | null })[]>`
    SELECT b.id AS "bookingId", h.stage, ap.booking_id IS NOT NULL AS "arrivalPolicy",
      CASE WHEN h.stage='PICKUP' THEN b."startAt" ELSE COALESCE(ap.due_at,rr.due_at,b."endAt") END AS "dueAt",
      CASE WHEN h.stage='RETURN' AND ap.booking_id IS NULL THEN COALESCE(rr.review_at,b."endAt" + ${returnDelay}) END AS "reviewDeadline",
      CASE WHEN rr.due_at <= ${databaseNow} THEN json_build_object(
        'revision',rr.revision,'agreed',rr.agreed,
        'mine',CASE WHEN b."ownerId"=${user.id} THEN rr.owner_finding ELSE rr.renter_finding END
      ) END AS "returnReview",
      statement_timestamp() AS "asOf", n.note,
      (h.stage='RETURN' AND h.active) AS "returnOutstanding",
      h.disputed AS "disputeOpen",
      CASE WHEN h.stage='RETURN' AND h.action IN ('OWNER','RENTER') THEN h.action END AS "returnMissedBy",
      plan.details AS reschedule,
      CASE WHEN h.stage='RETURN' AND h.action='RENTER' THEN h.recorded_at END AS "confirmedAt",
      ${withEstimate ? Prisma.sql`
        CASE WHEN h.stage='RETURN' AND h.action='RENTER' AND h.active AND NOT h.disputed THEN (
          SELECT json_build_object('hours',calc.hours,'fee',calc.fee::text,'capped',calc.fee=r.deposit)
          FROM manual_panel.rental_state r
          CROSS JOIN LATERAL manual_panel.late_return_charge(
            r.daily_price,r.deposit,h.recorded_at AT TIME ZONE 'UTC',statement_timestamp() AT TIME ZONE 'UTC',
            CASE WHEN (plan.details->>'accepted')::boolean THEN
              (plan.details->>'at')::timestamptz AT TIME ZONE 'UTC' END
          ) calc
          WHERE r.booking_id=b.id AND r.accepted AND r.completed_at IS NULL
        ) END AS "lateEstimate",` : Prisma.empty}
      CASE WHEN h.action IS NULL THEN NULL
           WHEN h.subject_id=${user.id} THEN
             CASE WHEN h.action='REVERSE' THEN 'REVERSED' ELSE 'MISSED' END
           ELSE 'CLEARED' END AS decision
    FROM "Booking" b
    JOIN (
      SELECT booking_id,stage,d.action,d.subject_id,d.recorded_at,s.booking_id IS NOT NULL AS active, s.open_dispute_id IS NOT NULL AS disputed
      FROM manual_panel.attendance_schedule s FULL JOIN manual_panel.attendance_decision d
        USING (booking_id,stage)
    ) h ON h.booking_id=b.id
    LEFT JOIN ${appointmentSource} ap ON ap.booking_id=b.id AND h.stage='RETURN'
    LEFT JOIN ${reviewSource} rr ON ap.booking_id IS NULL AND rr.booking_id=b.id AND h.stage='RETURN' AND h.active
      AND h.action IS NULL AND NOT h.disputed
    LEFT JOIN manual_panel.return_plan plan ON plan.booking_id=b.id AND h.stage='RETURN'
      AND h.action IN ('OWNER','RENTER')
    LEFT JOIN manual_panel.attendance_action n ON n.booking_id=b.id AND n.stage=h.stage
      AND n.action='NOTE' AND n.actor_id=${user.id}
    WHERE b.id IN (${Prisma.join(ids)}) AND ${user.id} IN (b."ownerId", b."renterId")
    ORDER BY b.id, h.stage DESC`;
  return rows.map(({ confirmedAt, reviewDeadline, ...row }) => ({
    reviewAt: reviewDeadline?.toISOString(),
    ...row, ...recoveryWindow(confirmedAt), reschedule: displayPlan(row.reschedule),
    dueAt: row.dueAt.toISOString(), asOf: row.asOf.toISOString(),
  }));
}

export async function bookingHandoffs(bookingId: number) {
  return handoffs([bookingId], true);
}

export async function memberHandoffs(ids: number[]) {
  const byBooking = new Map<number, Omit<MemberHandoff, "note">[]>();
  for (const { bookingId, stage, arrivalPolicy, dueAt, reviewAt, asOf, decision, disputeOpen, returnOutstanding,
    returnMissedBy, reschedule, graceEndsAt, returnLimitAt } of await handoffs(ids)) {
    const rows = byBooking.get(bookingId) ?? [];
    rows.push({ bookingId, stage, arrivalPolicy, dueAt, reviewAt, asOf, decision, disputeOpen, returnOutstanding,
      returnMissedBy, reschedule, graceEndsAt, returnLimitAt });
    byBooking.set(bookingId, rows);
  }
  return byBooking;
}

export async function pendingTrustCount() {
  await requireAdminPage();
  if (!(await trustEnabled())) return null;
  if (!await policyInstalled(prisma)) return countTrustReviews(prisma);
  await sweepReturns(prisma);
  const [attendance, incidents] = await Promise.all([countTrustReviews(prisma), countReturnIncidents(prisma)]);
  return { count: attendance.count + incidents.count, returns: attendance.returns + incidents.returns };
}

export async function adminTrustQueue(page = 1) {
  const admin = await requireAdminPage();
  const token = await currentSessionToken();
  if (!token || !(await trustEnabled())) throw new Error("Attendance review unavailable.");
  const size = 40;
  const offset = (page - 1) * size;
  const queueSource = await attendanceQueue(prisma);
  const rows = await prisma.$queryRaw<Dated<TrustRow & { asOf: string; reviewDeadline: string | null }, "asOf" | "reviewDeadline" | "dueAt" | "decidedAt" | "ownerCheckIn" | "renterCheckIn">[]>`
    WITH eligible AS MATERIALIZED (${queueSource}), queue AS (
      (SELECT * FROM eligible WHERE outstanding
         ORDER BY due_at, booking_id LIMIT ${size + 1} OFFSET ${offset})
      UNION ALL
      (SELECT * FROM eligible WHERE NOT outstanding AND action IS NULL
         ORDER BY due_at, booking_id LIMIT ${size + 1} OFFSET ${offset})
      UNION ALL
      (SELECT * FROM eligible WHERE NOT outstanding AND action IS NOT NULL
         ORDER BY recorded_at DESC, booking_id, stage LIMIT ${size + 1} OFFSET ${offset})
    )
    SELECT b.id AS "bookingId", q.stage, l.title, statement_timestamp() AS "asOf",
      CASE WHEN q.stage='RETURN' AND q.action IN ('RENTER','REVERSE') THEN
        manual_panel.return_follow_up_status(${token}::text,${admin.id}::int,b.id)
      END AS "followUp",
      plan.details AS reschedule, q.outstanding AS "returnOutstanding", q.open_dispute_id AS "openDisputeId",
      COALESCE(q.due_at, CASE WHEN q.stage='PICKUP' THEN b."startAt" ELSE b."endAt" END) AS "dueAt",
      q.review_at AS "reviewDeadline", q.owner_finding AS "ownerFinding", q.renter_finding AS "renterFinding",
      CASE WHEN q.revision IS NOT NULL THEN json_build_object(
        'revision', q.revision, 'mine', NULL::text, 'agreed', q.agreed
      ) END AS "returnReview",
      o.name AS owner, r.name AS renter, q.action AS decision, q.note AS reason, q.recorded_at AS "decidedAt",
      onote.note AS "ownerNote", rnote.note AS "renterNote",
      (SELECT max("createdAt") FROM "MeetupCheckIn" WHERE "bookingId"=b.id AND purpose=q.stage AND "userId"=o.id) AS "ownerCheckIn",
      (SELECT max("createdAt") FROM "MeetupCheckIn" WHERE "bookingId"=b.id AND purpose=q.stage AND "userId"=r.id) AS "renterCheckIn"
    FROM queue q JOIN "Booking" b ON b.id=q.booking_id JOIN "Listing" l ON l.id=b."listingId"
    JOIN "User" o ON o.id=b."ownerId" JOIN "User" r ON r.id=b."renterId"
    LEFT JOIN manual_panel.return_plan plan ON plan.booking_id=b.id AND q.stage='RETURN'
      AND q.action IN ('OWNER','RENTER')
    LEFT JOIN manual_panel.attendance_action onote ON onote.booking_id=b.id AND onote.stage=q.stage
      AND onote.action='NOTE' AND onote.actor_id=o.id
    LEFT JOIN manual_panel.attendance_action rnote ON rnote.booking_id=b.id AND rnote.stage=q.stage
      AND rnote.action='NOTE' AND rnote.actor_id=r.id
    ORDER BY q.outstanding DESC, CASE WHEN q.outstanding THEN q.due_at END,
      q.recorded_at DESC NULLS FIRST, q.due_at, b.id, q.stage`;
  const items = rows.map(({reviewDeadline, ...row}) => ({
    reviewAt: reviewDeadline?.toISOString(),
    ...row, asOf: row.asOf.toISOString(),
    reschedule: displayPlan(row.reschedule), followUp: displayFollowUp(row.followUp),
    ...recoveryWindow(row.stage === "RETURN" && row.decision === "RENTER" ? row.decidedAt : null),
    dueAt: row.dueAt.toISOString(), decidedAt: row.decidedAt?.toISOString() ?? null,
    ownerCheckIn: row.ownerCheckIn?.toISOString() ?? null, renterCheckIn: row.renterCheckIn?.toISOString() ?? null,
  }));
  const outstanding = items.filter(row => row.returnOutstanding);
  const pending = items.filter(row => !row.returnOutstanding && !row.decision);
  const reviewed = items.filter(row => !row.returnOutstanding && row.decision);
  return {
    outstanding: outstanding.slice(0, size), moreOutstanding: outstanding.length > size,
    pending: pending.slice(0, size), reviewed: reviewed.slice(0, size),
    morePending: pending.length > size, moreReviewed: reviewed.length > size,
  };
}
