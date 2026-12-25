import { Prisma } from "@prisma/client";
import { parseBookingInstant } from "../booking-time";
import type { HandoffPanel } from "./handoff-types";
import { fail, fields, integer } from "./http";

type Pair = { id: number; ownerId: number; borrowerId: number; listingId: number };
type Tx = Prisma.TransactionClient;

// Listing conversations may refer to several rentals. Keep all pending requests
// visible and limit only past decisions. This runs inside the chat read snapshot.
export async function handoffPanel(tx: Tx, c: Pair): Promise<HandoffPanel> {
  const bookings = await tx.$queryRaw<HandoffPanel["bookings"]>`
    SELECT booking_id AS "bookingId",stage,current_at AS "currentAt",return_at AS "returnAt"
    FROM manual_panel.handoff_slot
    WHERE "ownerId"=${c.ownerId} AND "renterId"=${c.borrowerId} AND "listingId"=${c.listingId}
    ORDER BY current_at,booking_id`;
  // Keep messaging available after the time to change an appointment has passed.
  const unavailable = await tx.$queryRaw<HandoffPanel["unavailable"]>`
    SELECT s.booking_id AS "bookingId",s.stage,due.at AS "currentAt",
      due.at <= (statement_timestamp() AT TIME ZONE 'UTC') AS overdue
    FROM manual_panel.attendance_schedule s JOIN public."Booking" b ON b.id=s.booking_id
    LEFT JOIN manual_panel.attendance_decision d ON d.booking_id=b.id AND d.stage=s.stage
    LEFT JOIN manual_panel.return_plan p ON p.booking_id=b.id AND s.stage='RETURN'
      AND d.action IN ('OWNER','RENTER') AND (p.details->>'accepted')::boolean
    CROSS JOIN LATERAL (SELECT COALESCE((p.details->>'at')::timestamptz AT TIME ZONE 'UTC',s.due_at) AS at) due
    WHERE b."ownerId"=${c.ownerId} AND b."renterId"=${c.borrowerId} AND b."listingId"=${c.listingId}
      AND b.status IN ('CONFIRMED','HANDOFF_PENDING','IN_USE')
      AND NOT EXISTS (SELECT FROM manual_panel.handoff_slot h WHERE h.booking_id=b.id)
    ORDER BY s.due_at,s.booking_id`;
  const requests = await tx.$queryRaw<HandoffPanel["requests"]>`
    WITH recent AS (
      SELECT id,booking_id AS "bookingId",stage,kind,requester_id AS "requesterId",
        current_at AS "currentAt",proposed_at AS "proposedAt",created_at AS "createdAt",
        decided_at AS "decidedAt",status,row_number() OVER (PARTITION BY status='PENDING' ORDER BY id DESC) AS n
      FROM manual_panel.handoff_history WHERE conversation_id=${c.id})
    SELECT id,"bookingId",stage,kind,"requesterId","currentAt","proposedAt","createdAt","decidedAt",status
    FROM recent WHERE status='PENDING' OR n<=12 ORDER BY id DESC`;
  return { bookings, unavailable, requests, asOf: Date.now() };
}

export async function recordHandoff(tx: Tx, token: string, actor: number, c: Pair, body: Record<string, unknown>) {
  const action = body.action;
  const propose = action === "PROPOSE";
  if (!propose && action !== "ACCEPT" && action !== "DECLINE" && action !== "WITHDRAW")
    fail(400, "INVALID_INPUT", "Choose a handoff action.");
  fields(body, propose ? ["action","bookingId","stage","kind","currentAt","proposedAt"] : ["action","requestId"]);
  const request = propose ? null : integer(body.requestId);
  const booking = propose ? integer(body.bookingId) : null;
  const current = parseBookingInstant(body.currentAt);
  const proposed = parseBookingInstant(body.proposedAt);
  if (propose && (!current || !proposed || proposed.getTime() % 60_000 !== 0 ||
      (body.stage !== "PICKUP" && body.stage !== "RETURN") ||
      (body.kind !== "EXTEND" && body.kind !== "RESCHEDULE")))
    fail(400,"INVALID_INPUT","Choose an upcoming handoff and a valid time.");
  if (body.kind === "RESCHEDULE" && actor !== c.ownerId)
    fail(403, "OWNER_REQUIRED", "Only the owner can request a reschedule.");
  const [result] = await tx.$queryRaw<{ outcome: string }[]>`
    SELECT manual_panel.request_handoff(${token}::text,${actor}::int,${c.id}::int,${action}::text,
      ${request}::int,${booking}::int,${body.stage ?? null}::text,${body.kind ?? null}::text,
      ${current}::timestamp,${proposed}::timestamp) AS outcome`;
  switch (result?.outcome) {
    case "replayed": return null;
    case "denied": fail(403,"HANDOFF_DENIED","You cannot take this action on this request.");
    case "duration": fail(422,"HANDOFF_DURATION","Pickup must be before return and within the maximum rental period.");
    case "overlap": fail(409,"HANDOFF_OVERLAP","Another rental conflicts with this time.");
    case "created": break;
    default: fail(409,"HANDOFF_CHANGED","The handoff or request changed. Refresh the conversation.");
  }
  // Use the server's persisted request for the receipt. Free text can never
  // be used as a proposal, identify a participant or authorize a response.
  const [row] = await tx.$queryRaw<{bookingId:number;stage:string;kind:string;proposedAt:Date}[]>`
    SELECT booking_id AS "bookingId",stage,kind,proposed_at AS "proposedAt"
    FROM manual_panel.handoff_history WHERE conversation_id=${c.id} AND
      ${request ? Prisma.sql`id=${request}` : Prisma.sql`booking_id=${booking} AND stage=${body.stage} AND requester_id=${actor}`}
    ORDER BY id DESC LIMIT 1`;
  if (!row) throw new Error("Missing handoff receipt.");
  const when = new Intl.DateTimeFormat("en-GB", { timeZone:"Asia/Taipei", day:"numeric", month:"short",
    year:"numeric", hour:"2-digit", minute:"2-digit", hourCycle:"h23" }).format(row.proposedAt);
  const verb = propose ? "Requested" : action === "ACCEPT" ? "Agreed to" : action === "DECLINE" ? "Declined" : "Withdrew";
  const label = row.kind === "EXTEND" ? "extension" : "reschedule";
  return { bookingId: row.bookingId, content: `${verb} ${row.stage.toLowerCase()} ${label} for ${when} (Taipei).` };
}
