import type { Prisma } from "@prisma/client";
import { primaryStagingService } from "./staging-config";
import { verifiedStagingWorkspace } from "./staging-workspace";
import { RentalError } from "./rental-errors";

type DB = Pick<Prisma.TransactionClient, "$queryRaw">;

async function enabled(db: DB) {
  if (!primaryStagingService(process.env)) return false;
  if (!(await verifiedStagingWorkspace(db)))
    throw new RentalError("Unable to verify the staging workspace.", 503);
  return true;
}

// Existing returns already received and open legacy cases keep their original path.
export async function usesDamagePolicy(db: DB, id: number) {
  if (!(await enabled(db))) return false;
  const [row] = await db.$queryRaw<{ active: boolean }[]>`
    SELECT EXISTS(SELECT FROM manual_panel.rental_state s JOIN public."RentalCustody" c ON c."bookingId"=s.booking_id
      WHERE s.booking_id=${id} AND s.accepted AND c.enrolled AND
      (EXISTS (SELECT FROM manual_panel.damage_status w WHERE w.booking_id=s.booking_id)
        OR (c."receivedAt" IS NULL AND NOT c."openCase"))) AS active`;
  return row.active;
}

export type DamageStatus = {
  fast: boolean;
  expired: boolean;
  inspectBy: Date;
  photos: string[];
  replyIds: string[];
  disputeId: number | null;
  requested: string | null;
  deliveredAt: Date | null;
  respondBy: Date | null;
  reviewBy: Date | null;
  reviewable: boolean;
  overdue: boolean;
  position: string | null;
  offer: string | null;
  explanation: string | null;
  repliedAt: Date | null;
  finding: string | null;
  cost: string | null;
  award: string | null;
  conduct: string | null;
  concealed: boolean | null;
  deposit: string;
  fee: string;
  approvedAt: Date | null;
  timedOut: boolean;
};

// Call after verifying booking membership or Admin case access.
export async function damageStatus(db: DB, id: number) {
  if (!(await enabled(db))) return null;
  const [row] = await db.$queryRaw<DamageStatus[]>`
    SELECT w.fast,w.expired,w.inspect_by AS "inspectBy",w.photo_ids AS photos,w.reply_ids AS "replyIds",w.dispute_id AS "disputeId",
      w.requested::text,w.delivered_at AS "deliveredAt",w.respond_by AS "respondBy",w.review_by AS "reviewBy",
      coalesce(w.reviewable,false) AS reviewable, w.review_by<=statement_timestamp() AS overdue,
      w.position,w.offer::text,w.explanation,w.replied_at AS "repliedAt",w.finding,w.cost::text,w.award::text,
      w.conduct,w.concealed,s.deposit::text,s.fee::text,s.approved_at AS "approvedAt",s.timed_out AND w.expired AS "timedOut"
    FROM manual_panel.damage_status w JOIN manual_panel.rental_state s USING(booking_id) WHERE w.booking_id=${id}`;
  return row ?? null;
}

export async function damageNotices(db: DB, renter: number) {
  if (!(await enabled(db))) return [];
  return db.$queryRaw<{ id: number; title: string; due: Date }[]>`
    SELECT b.id,l.title,w.respond_by AS due FROM manual_panel.damage_status w
    JOIN public."Booking" b ON b.id=w.booking_id JOIN public."Listing" l ON l.id=b."listingId"
    WHERE b."renterId"=${renter} AND b.status='DISPUTED' AND w.reviewable=false
    ORDER BY w.respond_by`;
}

export async function damageQueue(db: DB) {
  if (!(await enabled(db))) return [];
  return db.$queryRaw<
    { id: number; booking: number; due: Date; overdue: boolean }[]
  >`
    SELECT dispute_id AS id,booking_id AS booking,review_by AS due,review_by<=statement_timestamp() AS overdue
      FROM manual_panel.damage_status WHERE reviewable AND finding IS NULL
      ORDER BY review_by LIMIT 10`;
}
