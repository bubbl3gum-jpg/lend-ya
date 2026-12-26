import "server-only";
import { trustEnabled } from "./member-scores";
export { trustEnabled, memberTrustScores, memberTrust } from "./member-scores";
import { Prisma } from "@prisma/client";
import { requireAdminPage } from "@/lib/admin/auth";
import { currentSessionToken, getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { primaryStagingService } from "@/lib/staging-config";
import { handoffQuery } from "./timing";
import { previewReviewFilter } from "./ledger";
import { RETURN_REVIEW_HOURS, TEST_RETURN_MINUTES, recoveryWindow, type MemberHandoff, type ReturnCase, type TrustRow } from "./policy";

// Preview requires a full day for a decision. Primary uses the DB's audited timing.
function decisionMinutes(row: Pick<TrustRow, "stage" | "reviewMinutes">) {
  return row.stage === "RETURN" && !primaryStagingService(process.env)
    ? RETURN_REVIEW_HOURS * 60 : row.reviewMinutes;
}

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

// Deliberately project only case timestamps and the message code. The private
// investigation record and report reference belong to the Admin query only.
function displayReturnCase(value: ReturnCase | null | undefined): ReturnCase | null {
  if (!value) return null;
  const iso = (date: string | null) => date ? new Date(date).toISOString() : null;
  return {
    confirmedAt: new Date(value.confirmedAt).toISOString(),
    requestedAt: iso(value.requestedAt),
    contactedAt: iso(value.contactedAt),
    investigatedAt: iso(value.investigatedAt),
    reportedAt: iso(value.reportedAt),
    update: value.update ? { code: value.update.code, at: new Date(value.update.at).toISOString() } : null,
    canRequest: value.canRequest,
  };
}

async function handoffs(ids: number[], withEstimate = false) {
  if (!ids.length || !(await trustEnabled())) return [];
  const user = await getCurrentUser();
  if (user?.role !== "USER") return [];
  const token = withEstimate ? await currentSessionToken() : null;
  const automatic = primaryStagingService(process.env);
  // Only the viewing participant's statement and individual outcome leave the database.
  const rows = await handoffQuery(prisma.$queryRaw<(Dated<MemberHandoff, "asOf" | "dueAt"> & { confirmedAt: Date | null })[]>`
    SELECT b.id AS "bookingId", h.stage, manual_panel.handoff_minutes(h.stage) AS "reviewMinutes",
      h.fast AS "fastRecovery", h.pickup AS "autoPickup",
      CASE WHEN h.stage='PICKUP' THEN b."startAt" ELSE b."endAt" END AS "dueAt",
      statement_timestamp() AS "asOf", n.note,
      (h.stage='RETURN' AND h.active) AS "returnOutstanding",
      h.disputed AS "disputeOpen",
      CASE WHEN h.stage='RETURN' AND h.action IN ('OWNER','RENTER') THEN h.action END AS "returnMissedBy",
      plan.details AS reschedule,
      CASE WHEN h.stage='RETURN' AND h.action='RENTER' THEN h.recorded_at END AS "confirmedAt",
      ${token ? Prisma.sql`
        CASE WHEN b."ownerId"=${user.id} AND h.stage='RETURN' AND h.action='RENTER'
          THEN manual_panel.return_case_status(${token}::text,${user.id}::int,b.id)
        END AS "returnCase",` : Prisma.empty}
      ${withEstimate ? Prisma.sql`
        CASE WHEN h.stage='RETURN' AND h.action='RENTER' AND h.active AND NOT h.disputed THEN (
          SELECT json_build_object('hours',calc.hours,'fee',calc.fee::text,'capped',calc.fee=r.deposit)
          FROM manual_panel.rental_state r
          CROSS JOIN LATERAL manual_panel.late_return_charge(
            r.daily_price,r.deposit,h.recorded_at AT TIME ZONE 'UTC',statement_timestamp() AT TIME ZONE 'UTC',
            CASE WHEN (plan.details->>'accepted')::boolean THEN
              (plan.details->>'at')::timestamptz AT TIME ZONE 'UTC' END, h.fast
          ) calc
          WHERE r.booking_id=b.id AND r.accepted AND r.completed_at IS NULL
        ) END AS "lateEstimate",` : Prisma.empty}
      CASE WHEN h.action IS NULL THEN NULL
           WHEN h.subject_id=${user.id} THEN
             CASE WHEN h.action='REVERSE' THEN 'REVERSED' ELSE 'MISSED' END
           ELSE 'CLEARED' END AS decision
    FROM "Booking" b
    JOIN (
      SELECT booking_id,stage,d.action,d.subject_id,
        EXISTS (SELECT FROM manual_panel.attendance_action a WHERE a.booking_id=d.booking_id
          AND a.stage='RETURN' AND a.action='RENTER' AND a.developer_timing AND d.stage='RETURN'
          AND d.action='RENTER') AS fast,
        d.recorded_at,s.booking_id IS NOT NULL AS active, s.open_dispute_id IS NOT NULL AS disputed,
        ${automatic ? Prisma.sql`(SELECT jsonb_build_object('cancelled',false,'points',0,
          'ownerVerified',w.owner_verified,'renterVerified',w.renter_verified)
          FROM manual_panel.pickup_window w WHERE w.booking_id=s.booking_id AND s.stage='PICKUP')`
          : Prisma.sql`NULL::jsonb`} AS pickup
      -- Restrict both inputs before the full join. Filtering either side
      -- afterwards would drop historical decisions or undecided meetups.
      FROM (SELECT * FROM manual_panel.attendance_schedule
            WHERE booking_id IN (${Prisma.join(ids)})) s
      FULL JOIN (SELECT * FROM manual_panel.attendance_decision
                 WHERE booking_id IN (${Prisma.join(ids)})) d USING (booking_id,stage)
      ${automatic ? Prisma.sql`
        UNION ALL
        SELECT booking_id,'PICKUP','AUTO',
          CASE WHEN owner_id=${user.id} AND owner_points>0 THEN owner_id
               WHEN renter_id=${user.id} AND renter_points>0 THEN renter_id END,
          false, recorded_at AT TIME ZONE 'UTC', false, false,
          jsonb_build_object('cancelled',true,'ownerVerified',owner_points=0,'renterVerified',renter_points=0,
            'points',CASE WHEN owner_id=${user.id} THEN owner_points ELSE renter_points END)
        FROM manual_panel.pickup_result WHERE booking_id IN (${Prisma.join(ids)})
      ` : Prisma.empty}
    ) h ON h.booking_id=b.id
    LEFT JOIN manual_panel.return_plan plan ON plan.booking_id=b.id AND h.stage='RETURN'
      AND h.action IN ('OWNER','RENTER')
    LEFT JOIN manual_panel.attendance_action n ON n.booking_id=b.id AND n.stage=h.stage
      AND n.action='NOTE' AND n.actor_id=${user.id}
    WHERE b.id IN (${Prisma.join(ids)}) AND ${user.id} IN (b."ownerId", b."renterId")
    ORDER BY b.id, h.stage DESC`);
  return rows.map(({ confirmedAt, ...row }) => ({
    ...row, reviewMinutes: decisionMinutes(row), returnCase: displayReturnCase(row.returnCase),
    ...recoveryWindow(confirmedAt, row.fastRecovery), reschedule: displayPlan(row.reschedule),
    dueAt: row.dueAt.toISOString(), asOf: row.asOf.toISOString(),
  }));
}

export async function bookingHandoffs(bookingId: number) {
  return handoffs([bookingId], true);
}

export async function memberHandoffs(ids: number[]) {
  const byBooking = new Map<number, Omit<MemberHandoff, "note">[]>();
  for (const { bookingId, stage, dueAt, asOf, decision, disputeOpen, returnOutstanding,
    returnMissedBy, reschedule, graceEndsAt, returnLimitAt, reviewMinutes, fastRecovery, autoPickup } of await handoffs(ids)) {
    const rows = byBooking.get(bookingId) ?? [];
    rows.push({ bookingId, stage, dueAt, asOf, decision, disputeOpen, returnOutstanding,
      returnMissedBy, reschedule, graceEndsAt, returnLimitAt, reviewMinutes, fastRecovery, autoPickup });
    byBooking.set(bookingId, rows);
  }
  return byBooking;
}

export async function fastHandoffsActive() {
  if (!(await trustEnabled())) return false;
  const [timing] = await handoffQuery(prisma.$queryRaw<{ minutes: number }[]>`
    SELECT manual_panel.handoff_minutes('RETURN') AS minutes`);
  return timing.minutes === TEST_RETURN_MINUTES;
}

// The dashboard count and queue prioritize requests with no later reply.
function caseQueue(token: string, adminId: number, bookingId?: number) {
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

export async function pendingTrustCount() {
  const admin = await requireAdminPage();
  if (!(await trustEnabled())) return null;
  const token = await currentSessionToken();
  if (!token) return null;
  const [row] = await handoffQuery(prisma.$queryRaw<{ count: number; returns: number; requested: number }[]>`
    ${caseQueue(token, admin.id)}
    SELECT count(*) FILTER (WHERE action IS NULL AND open_dispute_id IS NULL
             ${primaryStagingService(process.env) ? Prisma.empty : previewReviewFilter})::int AS count,
           count(*) FILTER (WHERE outstanding)::int AS returns,
           count(*) FILTER (WHERE requested)::int AS requested
    FROM eligible`);
  return row;
}

export async function adminReturnCase(bookingId: number) {
  if (!(await trustEnabled())) return null;
  // Most bookings have never had a renter no-show decision. Only the
  // authenticated queue can return a case, and it rechecks current eligibility.
  await requireAdminPage();
  const [decision] = await prisma.$queryRaw<{ present: boolean }[]>`
    SELECT EXISTS (SELECT FROM manual_panel.attendance_decision
      WHERE booking_id=${bookingId} AND stage='RETURN' AND action='RENTER') AS present`;
  if (!decision.present) return null;
  const { outstanding } = await adminTrustQueue(1, bookingId);
  return outstanding.find(row => row.decision === "RENTER") ?? null;
}

export async function adminTrustQueue(page = 1, bookingId?: number) {
  const admin = await requireAdminPage();
  const token = await currentSessionToken();
  if (!token || !(await trustEnabled())) throw new Error("Attendance review unavailable.");
  const size = 40;
  const offset = (page - 1) * size;
  const rows = await handoffQuery(prisma.$queryRaw<Dated<TrustRow & { asOf: string }, "asOf" | "dueAt" | "decidedAt" | "ownerCheckIn" | "renterCheckIn">[]>`
    ${caseQueue(token, admin.id, bookingId)}, queue AS (
      (SELECT * FROM eligible WHERE outstanding
         ORDER BY requested DESC, due_at, booking_id LIMIT ${size + 1} OFFSET ${offset})
      UNION ALL
      (SELECT * FROM eligible WHERE NOT outstanding AND action IS NULL
         ORDER BY due_at, booking_id LIMIT ${size + 1} OFFSET ${offset})
      UNION ALL
      (SELECT * FROM eligible WHERE NOT outstanding AND action IS NOT NULL
         ORDER BY recorded_at DESC, booking_id, stage LIMIT ${size + 1} OFFSET ${offset})
    )
    SELECT b.id AS "bookingId", q.stage, l.title, statement_timestamp() AS "asOf",
      manual_panel.handoff_minutes(q.stage) AS "reviewMinutes",
      -- Only a triage hint for the Admin. No message text, read receipts or
      -- private statement is used to identify a missing return participant.
      CASE WHEN q.outstanding AND q.action IS NULL AND q.open_dispute_id IS NULL
            AND manual_panel.handoff_minutes(q.stage)=${TEST_RETURN_MINUTES} THEN (
        SELECT CASE WHEN count(*)=2 THEN 'BOTH' ELSE min(side) END
        FROM (VALUES (b."ownerId",'OWNER'), (b."renterId",'RENTER')) person(id,side)
        WHERE NOT EXISTS (SELECT FROM "MeetupCheckIn" a
          WHERE a."bookingId"=b.id AND a.purpose='RETURN' AND a."userId"=person.id
            AND a.outcome='VERIFIED' AND a."expiresAt">=q.due_at)
        AND NOT EXISTS (SELECT FROM "ChatMessage" m
          JOIN "Conversation" c ON c.id=m."conversationId"
          LEFT JOIN "ChatOutboxEvent" e ON e.kind='MESSAGE_VISIBLE'
            AND e."dedupKey"='message:' || m.id || ':visible'
          WHERE m."bookingId"=b.id AND m."senderId"=person.id
            AND c."listingId"=b."listingId" AND c."ownerId"=b."ownerId" AND c."borrowerId"=b."renterId"
            AND m.status IN ('ALLOWED','FLAGGED') AND m."deliverySequence" IS NOT NULL
            AND greatest(e."createdAt",m."createdAt") + make_interval(mins => ${TEST_RETURN_MINUTES}::int)
              > statement_timestamp() AT TIME ZONE 'UTC')
      ) END AS "checkOn",
      EXISTS (SELECT FROM manual_panel.attendance_action a WHERE a.booking_id=b.id
        AND a.stage='RETURN' AND a.action='RENTER' AND a.developer_timing AND q.stage='RETURN'
        AND q.action='RENTER') AS "fastRecovery",
      CASE WHEN q.stage='RETURN' AND q.action IN ('RENTER','REVERSE') THEN
        manual_panel.return_follow_up_status(${token}::text,${admin.id}::int,b.id)
      END AS "followUp", q."returnCase",
      plan.details AS reschedule, q.outstanding AS "returnOutstanding", q.open_dispute_id AS "openDisputeId",
      CASE WHEN q.stage='PICKUP' THEN b."startAt" ELSE b."endAt" END AS "dueAt",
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
    ORDER BY q.outstanding DESC, q.requested DESC, CASE WHEN q.outstanding THEN q.due_at END,
      q.recorded_at DESC NULLS FIRST, q.due_at, b.id, q.stage`);
  const items = rows.map(row => ({
    ...row, reviewMinutes: decisionMinutes(row), asOf: row.asOf.toISOString(),
    returnCase: displayReturnCase(row.returnCase),
    reschedule: displayPlan(row.reschedule), followUp: displayFollowUp(row.followUp),
    ...recoveryWindow(row.stage === "RETURN" && row.decision === "RENTER" ? row.decidedAt : null, row.fastRecovery),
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
