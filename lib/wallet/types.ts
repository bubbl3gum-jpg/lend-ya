type Grant = { id: string; kind: "GRANT"; amount: string; createdAt: string };
type Movement = Grant | {
  id: string;
  kind: "DEPOSIT_HOLD" | "DEPOSIT_RELEASE" | "RENTAL_FEE" | "OWNER_PAYOUT";
  amount: string;
  createdAt: string;
  bookingId: number;
};
type Balance = { available: string; held?: string };
export type Wallet = Balance & { entries: Movement[] };
export type AdminWallet = Balance & {
  entries: (Movement & { actorId: number | null; reason: string })[];
};
// Present only for a completed bill with a confirmed missed return by the renter.
// Amounts are decimal strings from the settled terms, including a zero late fee.
type LateCharge = {
  baseFee: string;
  fee: string;
  hours: number;
  dueAt: string;
  confirmedAt: string;
  startsAt: string;
  endsAt: string;
};
type ArrivalCharge = {
  baseEndAt: string | null;
  extraStartAt: string | null;
  extraEndAt: string | null;
  incidentOpen: boolean;
  blocked: boolean;
};
export type RentalBilling = {
  bookingId: number;
  extraHours: number;
  dailyPrice: string;
  billed: boolean;
  ownerCutoffAt: string | null;
  arrival?: ArrivalCharge | null;
  lateCharge: LateCharge | null;
  pickupAt: string | null;
  receivedAt: string | null;
  state: "REQUESTED" | "HELD" | "CANCELLED" | "REVIEW" | "PENDING_APPROVAL" | "PAID";
  deposit: string;
  fee: string;
  days: number;
  held: boolean;
  approvedAt: string | null;
};
export type RentalBill = {
  bookingId: number;
  title: string;
  ownerId: number;
  renterId: number;
  ownerName: string;
  renterName: string;
  days: number;
  dailyPrice: string;
  fee: string;
  deposit: string;
  completedAt: string;
  approvedAt: string | null;
  approvedBy: number | null;
  canPay: boolean;
  eligible: boolean;
  held: boolean;
  ownerCutoffAt: string | null;
  arrival?: ArrivalCharge | null;
  lateCharge: LateCharge | null;
  pickupAt: string;
  receivedAt: string;
  extraHours: number;
};

// Preserve the sign of sub-credit debits and never round through a float.
export function formatCredits(amount: string, locale = "en") {
  const [units, fraction = ""] = amount.replace(/^-/, "").split(".");
  const sign = amount.startsWith("-") ? "-" : "";
  return sign + new Intl.NumberFormat(locale).format(BigInt(units)) + "." + fraction.padEnd(2, "0");
}

// Show the elapsed interval down to receipt precision. A fraction of a
// second past the hour can change the fee. Billable units come from the ledger.
export function rentalDuration(
  pickupAt: string, receivedAt: string, days: number, extraHours: number, lateCharge?: LateCharge | null,
) {
  const elapsed = Date.parse(receivedAt) - Date.parse(pickupAt);
  const hours = Math.floor(elapsed / 3600000);
  const minutes = Math.floor(elapsed / 60000) % 60;
  const seconds = (elapsed % 60000) / 1000;
  const billed = days * 24 + extraHours;
  const units = `${billed} ${billed === 1 ? "hour" : "hours"}`;
  return `Elapsed ${hours}h ${minutes}m ${seconds}s · ${lateCharge ? "Base rental " + units : units + " billed"}`;
}
