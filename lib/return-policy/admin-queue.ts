import { Prisma } from "@prisma/client";
import { parseRequiredString } from "../api-validation";

type Database = Pick<Prisma.TransactionClient, "$queryRaw">;

export type ReturnIncident = {
  bookingId: number;
  revision: number;
  incident: "OWNER_SILENCE" | "RENTER_SILENCE" | "NEITHER" | null;
  originalDueAt: Date;
  dueAt: Date;
  renterPresent: boolean;
  ownerPresent: boolean;
  renterAt: Date | null;
  ownerAt: Date | null;
  reportedAt: Date | null;
  escalatedAt: Date | null;
  incidentDueAt?: Date | null;
  resolvedAt: Date | null;
  receivedAt: Date | null;
  ownerNote: string | null;
  renterNote: string | null;
};

// Include unresolved escalations even after receipt. Conversely, clearing an
// escalation cannot hide a physically outstanding overdue return.
const queue = Prisma.sql`
  SELECT p.booking_id, p.revision, p.incident, p.original_due_at, p.due_at,
    p.renter_present, p.owner_present, p.renter_at, p.owner_at, p.reported_at, p.escalated_at, p.resolved_at,
    c."receivedAt", p.escalated_at IS NOT NULL AND p.resolved_at IS NULL AS pending,
    c."receivedAt" IS NULL AND p.due_at <= statement_timestamp() AT TIME ZONE 'UTC' AS overdue
  FROM manual_panel.return_policy p
  JOIN "RentalCustody" c ON c."bookingId"=p.booking_id
  WHERE c."pickupAt" IS NOT NULL AND (
    (p.escalated_at IS NOT NULL AND p.resolved_at IS NULL)
    OR (c."receivedAt" IS NULL AND
      (p.reported_at IS NOT NULL OR p.due_at <= statement_timestamp() AT TIME ZONE 'UTC'))
  )`;

export async function countReturnIncidents(db: Database) {
  const [counts] = await db.$queryRaw<{ count: number; returns: number }[]>`
    SELECT count(*) FILTER (WHERE pending)::int AS count,
      count(*) FILTER (WHERE overdue)::int AS returns FROM (${queue}) q`;
  return counts;
}

export async function readReturnIncidents(db: Database, page: number) {
  const size = 40;
  const rows = await db.$queryRaw<ReturnIncident[]>`
    SELECT p.booking_id AS "bookingId", p.revision, p.incident,
      p.original_due_at AS "originalDueAt", p.due_at AS "dueAt",
      p.renter_present AS "renterPresent", p.owner_present AS "ownerPresent",
      p.renter_at AS "renterAt", p.owner_at AS "ownerAt",
      p.reported_at AS "reportedAt", p.escalated_at AS "escalatedAt", p.resolved_at AS "resolvedAt",
      frozen.due_at AS "incidentDueAt", p."receivedAt", owner_note.note AS "ownerNote", renter_note.note AS "renterNote"
    FROM (${queue}) p JOIN "Booking" b ON b.id=p.booking_id
    LEFT JOIN manual_panel.return_case frozen ON frozen.booking_id=p.booking_id AND frozen.escalated_at=p.escalated_at
    LEFT JOIN manual_panel.attendance_action owner_note ON owner_note.booking_id=b.id
      AND owner_note.stage='RETURN' AND owner_note.action='NOTE' AND owner_note.actor_id=b."ownerId"
    LEFT JOIN manual_panel.attendance_action renter_note ON renter_note.booking_id=b.id
      AND renter_note.stage='RETURN' AND renter_note.action='NOTE' AND renter_note.actor_id=b."renterId"
    ORDER BY p.pending DESC, p.escalated_at NULLS LAST, p.reported_at NULLS LAST, p.due_at, p.booking_id
    LIMIT ${size + 1} OFFSET ${(page - 1) * size}`;
  return { rows: rows.slice(0, size), more: rows.length > size };
}

export function parseIncidentReview(body: Record<string, unknown>) {
  const reason = parseRequiredString(body.reason, 500);
  const { revision } = body;
  if (body.stage !== "RETURN" || body.decision !== "CLEAR_RETURN_INCIDENT" || body.reviewed !== true ||
      typeof revision !== "number" || !Number.isInteger(revision) || revision < 0 || revision > 2147483647 ||
      !reason || reason.includes("\0") ||
      Object.keys(body).some(key => !["bookingId", "stage", "decision", "revision", "reason", "reviewed"].includes(key)))
    return null;
  return { revision, reason };
}
