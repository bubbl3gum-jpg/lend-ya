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
  return c.prepared ? "Pickup prepared — receipt pending" : "No confirmed pickup";
}
