import "server-only";
import type { BookingStatus, Prisma } from "@prisma/client";
import { RentalError } from "./rental-errors";

type Reader = Pick<Prisma.TransactionClient, "$queryRaw">;
type Provenance = "LOCATION" | "REDUCED_LOCATION" | "TEST_LOCATION" | "HISTORICAL";
export type RentalCustody = {
  bookingId: number; listingId: number; status: BookingStatus; enrolled: boolean;
  prepared: boolean; submitted: boolean; openCase: boolean; inspected: boolean;
  inspectionAccepted: boolean; pickupAt: Date | null; receivedAt: Date | null;
  pickupProvenance: Provenance | null; receiptProvenance: Provenance | null;
  issued: boolean; scanned: boolean; ambiguous: boolean;
};

export async function rentalCustody(db: Reader, id: number) {
  const [row] = await db.$queryRaw<RentalCustody[]>`SELECT * FROM "RentalCustody" WHERE "bookingId"=${id}`;
  if (!row) throw new RentalError("Booking not found.", 404);
  return row;
}

/** The caller owns the acquiring booking lock in a READ COMMITTED transaction. */
export async function requirePickupAvailability(tx: Prisma.TransactionClient, listingId: number) {
  await tx.$queryRaw`SELECT id FROM "Listing" WHERE id=${listingId} FOR UPDATE`;
  // A separate statement sees the preceding lock holder’s commit. Include the prepared
  // booking itself so a partial historical acknowledgement cannot be overwritten.
  const [holds] = await tx.$queryRaw<{ custody: boolean; review: boolean }[]>`
    SELECT COALESCE(bool_or(ambiguous OR ("pickupAt" IS NOT NULL AND "receivedAt" IS NULL)), false) AS custody,
           COALESCE(bool_or("openCase" OR status IN ('INSPECTION','DISPUTED')), false) AS review
    FROM "RentalCustody" WHERE "listingId"=${listingId}`;
  if (holds.custody) throw new RentalError("Pickup unavailable: the item has outstanding or uncertain physical custody.");
  if (holds.review) throw new RentalError("Pickup unavailable while the item is under review.");
}

export function returnPhase(c: RentalCustody) {
  if (c.ambiguous || !c.pickupAt || c.receivedAt) return null;
  if (c.status === "DISPUTED" && c.openCase) return c.submitted ? "RETURN_PENDING" : "IN_USE";
  if (!c.openCase && ((c.status === "IN_USE" && !c.submitted) || (c.status === "RETURN_PENDING" && c.submitted))) return c.status;
  return null;
}

export function custodyDescription(c: RentalCustody) {
  if (c.ambiguous) return "Custody evidence requires review";
  if (c.receivedAt) {
    const source = {LOCATION:"verified meetup", REDUCED_LOCATION:"reduced location assurance", TEST_LOCATION:"test location", HISTORICAL:"historical participant confirmation"}[c.receiptProvenance!];
    return `Item received (${source}) — inspection ${c.inspected ? "recorded" : "pending"}`;
  }
  if (c.scanned) return "Return verified — physical receipt pending";
  if (c.issued) return "Return verification in progress";
  if (c.submitted) return "Return submitted — physical receipt pending";
  if (c.pickupAt) return "Item held by renter — return outstanding";
  if (c.status === "CANCELLED" && c.prepared) return "Pickup cancelled before receipt";
  return c.prepared ? "Pickup prepared — receipt pending" : "No confirmed pickup";
}
