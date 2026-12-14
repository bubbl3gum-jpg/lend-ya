import { formatCredits, rentalDuration, type RentalBilling } from "@/lib/wallet/types";
import { formatRentalTime } from "@/lib/booking-time";
import { Disclosure } from "./contextual-ui";

function depositStatus(bill: RentalBilling) {
  if (bill.held) return bill.state === "REVIEW" ? "Held for review" : "Held until Admin approval";
  switch (bill.state) {
    case "REQUESTED": return "Hold starts on acceptance and ends on Admin approval or cancellation";
    case "HELD": return "Check wallet activity";
    case "CANCELLED": return "No active hold";
    case "REVIEW": return "Under review";
    case "PENDING_APPROVAL": return "Check wallet activity";
    case "PAID": return "Returned to the renter";
  }
}

function feeStatus(bill: RentalBilling, owner: boolean) {
  switch (bill.state) {
    case "REQUESTED":
    case "HELD": return "Due only after completion and Admin approval";
    case "CANCELLED": return "No charge";
    case "REVIEW": return "Billing paused for review";
    case "PENDING_APPROVAL": return "Awaiting Admin approval · Unpaid";
    case "PAID": return owner ? "Received in your wallet" : "Paid to the owner";
  }
}

type Rates = Pick<RentalBilling, "days" | "dailyPrice"> &
  Partial<Pick<RentalBilling, "billed" | "extraHours" | "pickupAt" | "receivedAt" | "ownerCutoffAt">>;

export function DailyRateBreakdown({ days, dailyPrice, billed, extraHours = 0, pickupAt, receivedAt, ownerCutoffAt }: Rates) {
  return (
    <Disclosure title="Daily rate breakdown">
      <div className="space-y-2">
        {pickupAt && <p>Verified pickup: {formatRentalTime(pickupAt, "en-US", "second")}</p>}
        {receivedAt && <p>Verified return receipt: {formatRentalTime(receivedAt, "en-US", "second")}</p>}
        {pickupAt && receivedAt && <p>{rentalDuration(pickupAt, receivedAt, days, extraHours)}</p>}
        <p>
          {days > 0 && <>{days} {billed ? "billable" : "booked"} {days === 1 ? "day" : "days"} × {formatCredits(dailyPrice)} credits</>}
          {extraHours > 0 && (
            <>{days > 0 ? " + " : ""}{extraHours} {extraHours === 1 ? "hour" : "hours"} × ({formatCredits(dailyPrice)} ÷ 24) credits</>
          )}
        </p>
        {!billed && <p>The estimate uses your booked dates and times.</p>}
        <p>
          {ownerCutoffAt
            ? "Billing starts at verified pickup. Time after the scheduled return is free."
            : "Billing uses the verified pickup and return receipts."}{" "}
          Each started hour costs 1/24 of the daily rate. Inspection and Admin review time are free.
        </p>
      </div>
    </Disclosure>
  );
}

/** Booking and wallet states have independent lifecycles, including after return. */
export function RentalCharges({ bill, owner, detailed = false }: {
  bill: RentalBilling;
  owner: boolean;
  detailed?: boolean;
}) {
  return (
    <section aria-label="Rental billing" className="mt-3 space-y-2 border-t border-line pt-3 text-sm text-muted">
      {Number(bill.deposit) > 0 ? (
        <p>
          <strong className="font-medium text-ink">Deposit: {formatCredits(bill.deposit)} credits</strong>
          {" · "}{depositStatus(bill)}
        </p>
      ) : (
        <p>No deposit required</p>
      )}
      <p>
        <strong className="font-medium text-ink">
          {bill.billed ? "Rental fee" : "Estimated rental fee"}: {formatCredits(bill.fee)} credits
        </strong>
        {" · "}{feeStatus(bill, owner)}
      </p>
      {bill.ownerCutoffAt && (
        <p className="font-medium text-ink">
          Billing capped at the scheduled return · <time dateTime={bill.ownerCutoffAt}>{formatRentalTime(bill.ownerCutoffAt)}</time>
        </p>
      )}
      {detailed && bill.approvedAt && (
        <p>Approved {formatRentalTime(bill.approvedAt)}</p>
      )}
      {detailed && <DailyRateBreakdown {...bill} />}
    </section>
  );
}
