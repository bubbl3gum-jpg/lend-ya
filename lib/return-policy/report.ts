import type { Prisma } from "@prisma/client";
import { chatAvailable } from "../chat/config";
import { listingCategories } from "../listing-options";

type Incident = {
  ownerId: number;
  renterId: number;
  renterName: string | null;
  listingId: number;
  category: string;
  meetingStationId: number;
  startAt: Date;
  dailyPrice: string | null;
  deposit: string | null;
  pickupAt: Date;
  pickupProvenance: string;
  original_due_at: Date;
  due_at: Date;
  renter_at: Date | null;
  owner_at: Date | null;
  escalated_at: Date;
  resolved_at: Date | null;
};

const labels = new Map([
  ["PROPOSE", "proposed a return time"],
  ["ACCEPT", "accepted a return time"],
  ["DECLINE", "declined a return time"],
  ["RESPOND", "responded in the return workflow"],
  ["REPORT", "reported a missed meeting"],
]);
type Contact = { actor_id: number; kind: string; at: Date; appointment: Date | null };
const provenance = new Map([
  ["LOCATION", "location verified"],
  ["REDUCED_LOCATION", "reduced location assurance"],
  ["TEST_LOCATION", "test location"],
  ["HISTORICAL", "historical participant confirmation"],
]);
const timestamp = (at: Date | null) => at?.toISOString() ?? "none recorded";
const photoId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Run in a single repeatable-read snapshot after checking the proposal is installed.
// The public profile name is the only display text allowed into this report.
// Omit contact-like names, embedded newlines and markup. Never read ID fields.
export async function readReturnIncident(db: Prisma.TransactionClient, bookingId: number, viewerId: number) {
  const [r] = await db.$queryRaw<Incident[]>`
    SELECT b."ownerId", b."renterId", CASE WHEN u."accountStatus"='ACTIVE' THEN u.name END AS "renterName",
           b."listingId", l.category, b."meetingStationId",
           b."startAt", b."dailyPrice"::text AS "dailyPrice", b.deposit::text,
           c."pickupAt", c."pickupProvenance", p.original_due_at, p.due_at,
           p.renter_at, p.owner_at, p.escalated_at, p.resolved_at
    FROM manual_panel.return_case p
    JOIN "Booking" b ON b.id = p.booking_id
    JOIN "User" u ON u.id = b."renterId"
    JOIN "Listing" l ON l.id = b."listingId" AND l."ownerId" = b."ownerId"
    JOIN "RentalCustody" c ON c."bookingId" = b.id
    WHERE b.id = ${bookingId} AND b."ownerId" = ${viewerId} AND b."renterId" <> b."ownerId"
      AND p.incident = 'RENTER_SILENCE' AND p.escalated_at IS NOT NULL
      AND c."pickupAt" <= p.escalated_at ORDER BY p.escalated_at DESC LIMIT 1`;
  if (!r || r.ownerId !== viewerId) return null;

  const photos = await db.bookingEvidencePhoto.findMany({
    where: { bookingId, createdAt: { lte: r.escalated_at }, OR: [
      { uploaderId: r.ownerId, stage: "HANDOFF_OWNER" },
      { uploaderId: r.renterId, stage: "HANDOFF_BORROWER" },
    ] },
    select: { id: true, createdAt: true, stage: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const actions = await db.$queryRaw<Contact[]>`
    SELECT actor_id, kind, at, appointment FROM manual_panel.return_action
    WHERE booking_id = ${bookingId} AND actor_id IN (${r.ownerId}, ${r.renterId})
      AND kind IN ('PROPOSE','ACCEPT','DECLINE','RESPOND','REPORT')
      AND at BETWEEN ${r.pickupAt} AND ${r.escalated_at}
    ORDER BY at DESC, id DESC LIMIT 40`;
  const messages = chatAvailable(viewerId) ? await db.chatMessage.findMany({
    where: {
      bookingId, senderId: { in: [r.ownerId, r.renterId] },
      createdAt: { gte: r.pickupAt, lte: r.escalated_at },
      status: { in: ["ALLOWED", "FLAGGED"] }, deliverySequence: { not: null },
      conversation: {
        listingId: r.listingId, ownerId: r.ownerId, borrowerId: r.renterId,
        participants: { some: { userId: viewerId } },
      },
    },
    select: { senderId: true, createdAt: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 40,
  }) : [];

  const name = r.renterName?.normalize("NFC").trim();
  const displayName = name && /^[\p{L}\p{M}][\p{L}\p{M} ’'·-]{0,69}$/u.test(name) ? name : null;
  const category = listingCategories.find(value => value === r.category);
  const actor = (id: number) => id === r.ownerId ? "Owner" : "Renter";
  const evidence = photos.filter(p => photoId.test(p.id)).map(p =>
    `${timestamp(p.createdAt)}  ${p.stage === "HANDOFF_OWNER" ? "Owner" : "Renter"} photo #${p.id}  /api/bookings/${bookingId}/evidence/${p.id}`);
  const contacts = actions.filter(a => labels.has(a.kind)).map(a =>
    `${timestamp(a.at)}  ${actor(a.actor_id)} ${labels.get(a.kind)}${a.appointment ? " for " + timestamp(a.appointment) : ""}`);
  const chat = messages.map(m => `${timestamp(m.createdAt)}  ${actor(m.senderId)} message`);
  const history = [...contacts, ...chat].sort().reverse();

  return [
    "Hustlen’ | Private return incident report",
    `Reference RET-${bookingId}-${r.escalated_at.getTime()}  ·  Booking #${bookingId}`,
    "An unanswered return was escalated for review. This does not establish fault or theft.",
    "All times are in UTC. This is a summary of platform records.",
    "",
    `Renter account #${r.renterId}`,
    ...(displayName ? [`Public profile name  ${displayName}`] : []),
    `Equipment listing #${r.listingId}${category ? " · " + category : ""}`,
    `Meeting station #${r.meetingStationId}`,
    `Agreed daily rate (credits)  ${r.dailyPrice ?? "unrecorded"}`,
    `Agreement deposit (credits)  ${r.deposit ?? "unrecorded"}`,
    `Scheduled pickup  ${timestamp(r.startAt)}`,
    `Confirmed pickup  ${timestamp(r.pickupAt)} (${provenance.get(r.pickupProvenance) ?? "assurance unknown"})`,
    `Original return  ${timestamp(r.original_due_at)}`,
    `Agreed return at escalation  ${timestamp(r.due_at)}`,
    `First eligible owner arrival  ${timestamp(r.owner_at)}`,
    `First eligible renter arrival  ${timestamp(r.renter_at)}`,
    `Escalation  ${timestamp(r.escalated_at)}`,
    `Review resolution  ${timestamp(r.resolved_at)}`,
    "",
    "Private pickup photo references · view originals in your signed-in booking",
    ...(evidence.length ? evidence : ["No pickup references available."]),
    "",
    "Contact history from pickup through escalation · latest 40 entries per channel",
    "Only booking-linked events are listed. Message timestamps do not establish receipt or a reply.",
    ...(history.length ? history : ["No contact records available."]),
    "",
    "Hustlen’ customer service · /customer-service",
    "Keep this report private. You may independently decide whether to contact police.",
    "Authorities can request protected account and evidence records through the platform.",
    "",
  ].join("\n");
}
