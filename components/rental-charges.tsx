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

export function LateReturnBreakdown({ bill, detailed }: {
  bill: Pick<RentalBilling, "lateCharge" | "dailyPrice" | "deposit" | "arrival">;
  detailed: boolean;
}) {
  const late = bill.lateCharge;
  const time = (at: string) => <time dateTime={at}>{formatRentalTime(at, "en-US", "second")}</time>;
  const arrival = bill.arrival;
  if (arrival && (arrival.blocked || (detailed && arrival.baseEndAt))) {
    return (
      <div className="w-full space-y-1 border-t border-line pt-2 text-sm tabular-nums">
        {detailed && arrival.baseEndAt && <p>Base rental ended · {time(arrival.baseEndAt)}</p>}
        {arrival.incidentOpen && <p className="text-caution">Payment is paused until Admin resolves the return incident.</p>}
        {arrival.extraStartAt && arrival.extraEndAt && (
          <>
            <p className="text-caution">Payment is paused until the late rate and cap are agreed. No extra fee has been charged.</p>
            {detailed && <p>Time beyond the one-hour grace period · {time(arrival.extraStartAt)} to {time(arrival.extraEndAt)}</p>}
          </>
        )}
      </div>
    );
  }
  if (!late) return null;
  return (
    <div className="w-full space-y-1 border-t border-line pt-2 text-sm text-muted tabular-nums">
      <p className="font-medium text-ink">
        Base rental {formatCredits(late.baseFee)} + late return {formatCredits(late.fee)} credits
      </p>
      {detailed && (
        <>
          <p>Original return due · {time(late.dueAt)}</p>
          <p>Admin confirmed the missed return · {time(late.confirmedAt)}. The next 24 hours were free.</p>
          {late.hours > 0 ? (
            <>
              <p>Late period · {time(late.startsAt)} to {time(late.endsAt)}</p>
              <p>
                {late.hours} started {late.hours === 1 ? "hour" : "hours"} × ({formatCredits(bill.dailyPrice)} ÷ 24) credits.
              </p>
            </>
          ) : <p>No late hours to charge. The free period ran until {time(late.startsAt)}.</p>}
          <p>Only the late fee is capped at the agreed deposit of {formatCredits(bill.deposit)} credits.</p>
          <p>
            Late billing stops at the earliest of the agreed new return time, verified return receipt
            or 14 days after Admin confirmation.
          </p>
        </>
      )}
    </div>
  );
}

type Rates = Pick<RentalBilling, "days" | "dailyPrice"> &
  Partial<Pick<RentalBilling, "billed" | "extraHours" | "pickupAt" | "receivedAt" | "ownerCutoffAt" | "lateCharge" | "arrival">>;

export function DailyRateBreakdown({
  days, dailyPrice, billed, extraHours = 0, pickupAt, receivedAt, ownerCutoffAt, lateCharge, arrival,
}: Rates) {
  return (
    <Disclosure title="Daily rate breakdown">
      <div className="space-y-2">
        {pickupAt && <p>Verified pickup: {formatRentalTime(pickupAt, "en-US", "second")}</p>}
        {receivedAt && <p>Verified return receipt: {formatRentalTime(receivedAt, "en-US", "second")}</p>}
        {pickupAt && receivedAt && <p>{rentalDuration(pickupAt, arrival?.baseEndAt ?? receivedAt, days, extraHours, lateCharge)}</p>}
        <p>
          {days > 0 && <>{days} {billed ? "billable" : "booked"} {days === 1 ? "day" : "days"} × {formatCredits(dailyPrice)} credits</>}
          {extraHours > 0 && (
            <>{days > 0 ? " + " : ""}{extraHours} {extraHours === 1 ? "hour" : "hours"} × ({formatCredits(dailyPrice)} ÷ 24) credits</>
          )}
        </p>
        {!billed && <p>The estimate uses your booked dates and times.</p>}
        <p>
          {arrival
            ? "Base rent ends at the first verified renter arrival, physical receipt or original due time, whichever comes first."
            : lateCharge
            ? "The base rental runs from verified pickup to the original return time."
            : ownerCutoffAt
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
          {bill.arrival?.extraStartAt ? "Base rental fee" : bill.billed ? "Rental fee" : "Estimated rental fee"}: {formatCredits(bill.fee)} credits
        </strong>
        {" · "}{feeStatus(bill, owner)}
      </p>
      <LateReturnBreakdown bill={bill} detailed={detailed} />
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
