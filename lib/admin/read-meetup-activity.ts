import type { Prisma } from "@prisma/client";
import {
  type Activity,
  checkActivity,
  party,
  recordedActivity,
  summarizeStage,
} from "./meetup-activity";

type Extra = {
  stage: string;
  actor: number;
  kind: string;
  at_time: Date;
  appointment: Date | null;
};

// Called within one repeatable-read snapshot. Explicit selects keep credentials,
// raw references, reasons, messages and private media out of the activity log.
export async function readMeetupActivity(
  tx: Prisma.TransactionClient,
  bookingId: number,
  adminId: number,
  stagingToken?: string,
) {
  // Read the booking and validate the reviewer together. Keep the remaining
  // reads sequential on this transaction's single database connection.
  const [b] = await tx.$queryRaw<
    {
      startAt: Date;
      endAt: Date;
      ownerId: number;
      renterId: number;
      owner: string;
      renter: string;
      stationName: string;
      code: string;
      enrolled: boolean;
      performedBy: number | null;
      preparedAt: Date | null;
      confirmedBy: number | null;
      pickupAt: Date | null;
      initiatedBy: number | null;
      submittedAt: Date | null;
      inspectedBy: number | null;
      inspectedAt: Date | null;
    }[]
  >`
    SELECT b."startAt",b."endAt",b."ownerId",b."renterId",
      o.name AS owner,r.name AS renter,s.name AS "stationName",s.code,
      m."bookingId" IS NOT NULL AS enrolled,
      h."performedBy",h.timestamp AS "preparedAt",h."confirmedBy",h."confirmedAt" AS "pickupAt",
      t."initiatedBy",t.timestamp AS "submittedAt",t."inspectedBy",t."inspectedAt"
    FROM "Booking" b
    JOIN "User" a ON a.id=${adminId}::int AND a.role='ADMIN' AND a."accountStatus"='ACTIVE'
      AND a.id NOT IN (b."ownerId",b."renterId")
    JOIN "User" o ON o.id=b."ownerId"
    JOIN "User" r ON r.id=b."renterId"
    JOIN "MrtStation" s ON s.id=b."meetingStationId"
    LEFT JOIN "Handoff" h ON h."bookingId"=b.id
    LEFT JOIN "Return" t ON t."bookingId"=b.id
    LEFT JOIN "MeetupSession" m ON m."bookingId"=b.id
    WHERE b.id=${bookingId}::int`;
  if (!b) return null;
  const checks = await tx.meetupCheckIn.findMany({
    where: { bookingId },
    orderBy: { id: "asc" },
    select: {
      userId: true,
      purpose: true,
      role: true,
      outcome: true,
      reason: true,
      policyVersion: true,
      createdAt: true,
      expiresAt: true,
    },
  });
  const events = await tx.meetupEvent.findMany({
    where: { bookingId, NOT: { kind: { startsWith: "CHECKIN" } } },
    orderBy: { id: "asc" },
    select: { purpose: true, actorId: true, kind: true, createdAt: true },
  });
  const items: Activity[] = [];
  for (const check of checks) {
    const row = checkActivity(b, check);
    if (row) items.push(row);
  }
  for (const event of events) {
    const row = recordedActivity(
      b,
      event.purpose,
      event.actorId,
      event.kind,
      event.createdAt,
    );
    if (row) items.push(row);
  }
  if (stagingToken) {
    const extras = await tx.$queryRaw<
      Extra[]
    >`SELECT * FROM manual_panel.meetup_activity(${stagingToken},${adminId}::int,${bookingId}::int)`;
    for (const event of extras) {
      const row = recordedActivity(
        b,
        event.stage,
        event.actor,
        event.kind,
        event.at_time,
        event.appointment,
      );
      if (row) items.push(row);
    }
  }
  const participants = { ownerId: b.ownerId, renterId: b.renterId };
  function document(
    stage: Activity["stage"],
    at: Date | null | undefined,
    id: number | null | undefined,
    label: string,
  ) {
    const actor = id && party(participants, id);
    if (at && actor) items.push({ actor, stage, at, label });
  }
  document(
    "PICKUP",
    b.preparedAt,
    b.performedBy,
    "Pickup condition record submitted",
  );
  document("PICKUP", b.pickupAt, b.confirmedBy, "Pickup condition confirmed");
  document(
    "RETURN",
    b.submittedAt,
    b.initiatedBy,
    "Return condition record submitted",
  );
  document(
    "RETURN",
    b.inspectedAt,
    b.inspectedBy,
    "Return inspection recorded",
  );
  const photos = await tx.bookingEvidencePhoto.groupBy({
    by: ["stage", "uploaderId", "createdAt"],
    where: { bookingId },
    _count: { _all: true },
  });
  for (const photo of photos) {
    const n = photo._count._all;
    document(
      photo.stage.startsWith("HANDOFF") ? "PICKUP" : "RETURN",
      photo.createdAt,
      photo.uploaderId,
      n + (n === 1 ? " photo" : " photos") + " submitted",
    );
  }
  return {
    names: { Owner: b.owner, Renter: b.renter },
    station: { name: b.stationName, code: b.code },
    enrolled: b.enrolled,
    stages: [
      summarizeStage("PICKUP", b.startAt, items),
      summarizeStage("RETURN", b.endAt, items),
    ],
  };
}
