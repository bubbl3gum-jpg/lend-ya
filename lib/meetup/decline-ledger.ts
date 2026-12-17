import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { RentalError } from "../rental-errors";

type Tx = Prisma.TransactionClient;
type Reader = Pick<Tx, "$queryRaw">;
type Bill = {
  renter: number;
  accepted: boolean;
  held: boolean;
  deposit: string;
  billed: boolean;
  released: string;
};

export async function declineCapabilities(db: Reader) {
  const [capabilities] = await db.$queryRaw<{ wallet: boolean; upgraded: boolean }[]>`
    SELECT to_regclass('manual_panel.rental_state') IS NOT NULL AS wallet,
      to_regprocedure('manual_panel.decline_pickup(text,integer,integer,text,text)') IS NOT NULL AS upgraded`;
  return capabilities;
}

// Only a posted release for this booking counts, never the advertised deposit.
// A legacy booking without rental terms has no wallet action to reverse.
export async function pickupBill(db: Reader, id: number) {
  const [row] = await db.$queryRaw<Bill[]>`
    SELECT q.renter_id AS renter, q.accepted, q.held, q.deposit::text,
      (q.completed_at IS NOT NULL OR q.approved_at IS NOT NULL) AS billed,
      COALESCE(m.amount, 0.00)::text AS released
    FROM manual_panel.rental_state q
    LEFT JOIN manual_panel.wallet_movement m ON m.booking_id=q.booking_id
      AND m.kind='DEPOSIT_RELEASE' AND m.user_id=q.renter_id
    WHERE q.booking_id=${id}::int`;
  return row;
}

// The meetup service validates arrivals or a scan against the locked booking.
// Recheck the actor, evidence and ledger here before committing either effect.
export async function recordPickupDecline(
  tx: Tx, id: number, renterId: number, reason: string | null, challengeId: string | null, token: string,
) {
  await tx.$queryRaw`SELECT id FROM "Booking" WHERE id=${id}::int FOR UPDATE`;
  const b = await tx.booking.findUnique({
    where: { id },
    include: {
      handoff: true, return: { select: { id: true } },
      meetup: { select: { events: { where: { kind: "PICKUP_DECLINED", purpose: "PICKUP" },
        select: { actorId: true, challengeId: true }, take: 2 } } },
      disputes: { where: { status: "OPEN" }, select: { id: true }, take: 1 },
    },
  });
  if (!b) throw new RentalError("Booking not found.", 404);
  if (b.renterId !== renterId || b.ownerId === renterId)
    throw new RentalError("Only the renter can decline pickup.", 403);
  const session = await tx.authSession.findUnique({
    where: { tokenHash: createHash("sha256").update(token).digest("hex") },
    select: { userId: true, expiresAt: true, user: { select: { role: true, accountStatus: true } } },
  });
  if (!session || session.userId !== renterId || session.expiresAt <= new Date() ||
      session.user.role !== "USER" || session.user.accountStatus !== "ACTIVE")
    throw new RentalError("Sign in again as the renter.", 403);

  const conflict = () => new RentalError("Pickup has changed. Refresh the booking before continuing.");
  const h = b.handoff;
  if (!b.meetup || !h || h.performedBy !== b.ownerId || !h.ownerConditionConfirmed ||
      h.confirmedBy !== null || h.confirmedAt !== null || h.conditionConfirmed || b.return || b.disputes.length)
    throw conflict();
  const [custody] = await tx.$queryRaw<{ clear: boolean }[]>`
    SELECT (enrolled AND prepared AND NOT ambiguous AND NOT "openCase"
            AND "pickupAt" IS NULL AND "receivedAt" IS NULL) AS clear
      FROM "RentalCustody" WHERE "bookingId"=${id}::int`;
  if (!custody?.clear) throw conflict();
  const { wallet, upgraded } = await declineCapabilities(tx);
  const before = wallet ? await pickupBill(tx, id) : null;
  if (before && (before.renter !== renterId || before.billed || !before.accepted)) throw conflict();

  const events = b.meetup.events;
  if (b.status === "CANCELLED" && b.cancelledBy === renterId && b.cancelledAt &&
      b.cancellationReason === reason && events.length === 1 && events[0].actorId === renterId &&
      events[0].challengeId === challengeId && (!before || (!before.held && before.released === before.deposit)))
    return { status: "CANCELLED", released: before?.released ?? "0.00", replayed: true };

  if (b.status !== "HANDOFF_PENDING" || events.length || b.cancelledAt || b.cancelledBy ||
      !await tx.bookingEvidencePhoto.findFirst({
        where: { bookingId: id, uploaderId: b.ownerId, stage: "HANDOFF_OWNER", preparationRole: "CAMERA" },
        select: { id: true },
      })) throw conflict();

  if (wallet) {
    if (!upgraded) throw new RentalError("Pickup decline is unavailable in this workspace.", 503);
    if (before && (before.released !== "0.00" || before.held !== (before.deposit !== "0.00"))) throw conflict();
    // The restricted web role cannot mint credits. The proposed DB operation
    // validates the session again and owns the event, revocation and release.
    const [row] = await tx.$queryRaw<{ result: string }[]>`
      SELECT manual_panel.decline_pickup(${token}::text, ${renterId}::int, ${id}::int,
        ${reason ?? ""}::text, ${challengeId}::text) AS result`;
    if (row?.result === "forbidden") throw new RentalError("Renter authorization required.", 403);
    if (row?.result !== "created") throw conflict();
    const after = await pickupBill(tx, id);
    if (after?.held || after?.billed || after?.released !== before?.deposit) throw conflict();
    return { status: "CANCELLED", released: after?.released ?? "0.00", replayed: false };
  }

  // The disposable, wallet-free rental workflow has never held any credits.
  await tx.meetupChallenge.updateMany({
    where: { bookingId: id, purpose: "PICKUP", completedAt: null, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  await tx.meetupEvent.create({ data: {
    bookingId: id, actorId: renterId, purpose: "PICKUP", kind: "PICKUP_DECLINED", challengeId,
  } });
  await tx.booking.update({
    where: { id },
    data: { status: "CANCELLED", cancelledBy: renterId, cancelledAt: new Date(), cancellationReason: reason },
  });
  return { status: "CANCELLED", released: "0.00", replayed: false };
}
