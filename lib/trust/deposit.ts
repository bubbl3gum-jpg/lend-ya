import { Prisma } from "@prisma/client";
import { DEPOSIT_DISCOUNT_PERCENT, TRUST_BENEFIT_SCORE } from "./policy";

// Round the actual hold once, to the same two decimal places as Booking.deposit.
// The absence of a staging score preserves the listing terms, including null.
export function trustDeposit(listed: Prisma.Decimal | null, renterScore: number | null | undefined) {
  if (!listed?.gt(0) || renterScore == null || !Number.isInteger(renterScore) ||
      renterScore < TRUST_BENEFIT_SCORE || renterScore > 100) return listed;
  return listed.mul(100 - DEPOSIT_DISCOUNT_PERCENT).div(100).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}
