"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { formatCredits, rentalDuration, type RentalBill } from "@/lib/wallet/types";
import { LateReturnBreakdown } from "../rental-charges";
import { AdminRecordLink, adminDate } from "./ui";

type Approval =
  | { stage: "review" | "pending" | "retry"; bookingId: number }
  | { stage: "error"; bookingId: number; message: string }
  | { stage: "paid"; bookingId: number; replayed: boolean };

function BillBreakdown({ bill }: { bill: RentalBill }) {
  const rate = formatCredits(bill.dailyPrice);
  return (
    <div className="mt-3 flex flex-wrap gap-x-8 gap-y-2 text-sm text-muted tabular-nums">
      <div>
        <p>Verified pickup · <time dateTime={bill.pickupAt}>{adminDate(bill.pickupAt)}</time></p>
        <p>Verified return · <time dateTime={bill.receivedAt}>{adminDate(bill.receivedAt)}</time></p>
        {bill.ownerCutoffAt && (
          <p className="font-medium text-ink">
            Billing capped at the scheduled return · <time dateTime={bill.ownerCutoffAt}>{adminDate(bill.ownerCutoffAt)}</time>
          </p>
        )}
        <p>{rentalDuration(bill.pickupAt, bill.receivedAt, bill.days, bill.extraHours, bill.lateCharge)}</p>
      </div>
      <div>
        {bill.days > 0 && (
          <p>{bill.days} billable {bill.days === 1 ? "day" : "days"} × {rate} credits</p>
        )}
        {bill.extraHours > 0 && (
          <p>{bill.days > 0 ? "+ " : ""}{bill.extraHours} {bill.extraHours === 1 ? "hour" : "hours"} × ({rate} ÷ 24) credits</p>
        )}
        <p>
          {bill.timedOut && <strong className="block">Inspection period ended without an owner decision</strong>}
          {Number(bill.damage)>0 ? `Deposit · ${bill.deposit} credits · Damage ${bill.damage} · Refund ${bill.refund} · Owner total ${bill.ownerTotal}` :
          !/[1-9]/.test(bill.deposit) ? "No deposit" :
            `${bill.held ? "Deposit held" : "Deposit refunded"} · ${formatCredits(bill.deposit)} credits`}
        </p>
      </div>
      <LateReturnBreakdown bill={bill} detailed />
    </div>
  );
}

export function RentalBills({ bills }: { bills: RentalBill[] }) {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const refresh = () => startTransition(() => router.refresh());
  const [approval, setApproval] = useState<Approval | null>(null);
  const sending = useRef(false);
  const busy = approval?.stage === "pending";
  const pending = bills.filter(bill => !bill.approvedAt &&
    !(approval?.stage === "paid" && approval.bookingId === bill.bookingId));
  const paid = bills.filter(bill => bill.approvedAt);
  const locked = busy || refreshing || (approval?.stage === "retry" &&
    pending.some(bill => bill.bookingId === approval.bookingId && bill.eligible && bill.canPay));

  async function approve(bookingId: number) {
    if (sending.current || approval?.bookingId !== bookingId ||
        (approval.stage !== "review" && approval.stage !== "retry")) return;
    sending.current = true;
    setApproval({ stage: "pending", bookingId });
    try {
      const response = await fetch("/api/admin/wallet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approveRental", bookingId }),
        signal: AbortSignal.timeout(30000),
      });
      const result = await response.json();
      if (response.status >= 400 && response.status < 500 && typeof result?.error === "string") {
        setApproval({ stage: "error", bookingId, message: result.error });
      } else if (response.ok && result?.bookingId === bookingId &&
          typeof result.fee === "string" && typeof result.replayed === "boolean") {
        setApproval({ stage: "paid", bookingId, replayed: result.replayed });
      } else {
        throw new Error("Unconfirmed rental approval");
      }
      refresh();
    } catch {
      // The transfer may have committed. Retry only the same booking.
      setApproval({ stage: "retry", bookingId });
    } finally {
      sending.current = false;
    }
  }

  return (
    <section className="surface mb-6 [overflow-wrap:anywhere]" aria-labelledby="rental-bills">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="section-title" id="rental-bills">Rental bills</h2>
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <a href="#members" className="py-2 text-brand underline">Find a member</a>
          <button type="button" className="action-secondary" disabled={locked} onClick={refresh}>
            {refreshing ? "Refreshing…" : "Refresh bills"}
          </button>
        </div>
      </div>
      {approval?.stage === "paid" && (
        <p role="status" data-motion={approval.replayed ? "notice" : "confirm"} className="mt-3 rounded-xl bg-wash p-3 font-medium">
          {approval.replayed ? "Bill already paid. No extra charge." : "Bill paid."} Booking #{approval.bookingId}
        </p>
      )}
      {approval?.stage === "error" && (
        <p role="alert" className="mt-3 text-danger">Booking #{approval.bookingId} · {approval.message}</p>
      )}
      {pending.length ? (
        <>
          <p className="mt-2 text-sm text-muted">
            {pending.length} awaiting approval · {pending.some(bill => bill.lateCharge)
              ? "Totals include any late return charges."
              : pending.some(bill => bill.ownerCutoffAt)
                ? "Capped bills exclude time after the scheduled return."
                : "Billing ends at verified return."} Each started hour costs 1/24 of the daily rate.
          </p>
          <ol className="mt-4 divide-y divide-line border-t border-line">
            {pending.map(bill => {
              const { bookingId } = bill;
              const reviewing = approval?.bookingId === bookingId && approval.stage !== "error";
              const retry = approval?.stage === "retry";
              return (
                <li key={bookingId} className="py-5">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="min-w-0 flex-[2_1_17rem]">
                      <h3 className="font-semibold">{bill.title}</h3>
                      <p className="mt-1 text-sm text-muted">
                        <AdminRecordLink kind="bookings" id={bookingId}>Booking #{bookingId}</AdminRecordLink>
                        {" · "}Bill recorded <time dateTime={bill.completedAt}>{adminDate(bill.completedAt)}</time>
                      </p>
                      <p className="mt-2 text-sm">Renter {bill.renterName} · Owner {bill.ownerName}</p>
                    </div>
                    <strong className="text-lg tabular-nums">{formatCredits(bill.fee)} credits</strong>
                    {!bill.eligible ? (
                      <div className="max-w-xs text-sm">
                        <p className="font-medium text-caution">Approval unavailable</p>
                        <p>Both participants need an eligible wallet. Check their account status before approval.</p>
                      </div>
                    ) : !bill.canPay ? (
                      <div className="text-sm">
                        <p className="font-medium text-caution">Insufficient credits</p>
                        <Link href={`/admin/wallet?userId=${bill.renterId}`} prefetch={false} className="text-brand underline">
                          Open renter wallet
                        </Link>
                      </div>
                    ) : !reviewing && (
                      <button
                        type="button"
                        className="action-primary"
                        disabled={locked}
                        onClick={() => setApproval({ stage: "review", bookingId })}
                      >
                        Review bill
                      </button>
                    )}
                  </div>
                  <BillBreakdown bill={bill} />
                  {reviewing && bill.eligible && bill.canPay && (
                    <div className="mt-4 rounded-xl bg-wash p-4">
                      <p aria-live="polite" data-motion="replace">
                        Transfer <strong>{formatCredits(bill.fee)} credits</strong> from {bill.renterName} (#{bill.renterId})
                        {" "}to {bill.ownerName} (#{bill.ownerId})?
                      </p>
                      {bill.held && (
                        <p className="mt-1 text-sm text-muted">
                          Approval releases {formatCredits(bill.refund ?? bill.deposit)} credits to the renter’s wallet.
                          {Number(bill.damage)>0 && ` The owner also receives ${bill.damage} credits for damage, for a total of ${bill.ownerTotal}.`}
                        </p>
                      )}
                      {retry && (
                        <p role="alert" className="mt-3 text-caution">
                          We couldn’t confirm the payment. Retry this approval safely without charging twice.
                        </p>
                      )}
                      <div className="mt-4 flex flex-wrap gap-3">
                        {!retry && (
                          <button type="button" className="action-secondary" disabled={busy} onClick={() => setApproval(null)}>
                            Cancel
                          </button>
                        )}
                        <button
                          type="button"
                          className="action-primary"
                          data-motion={busy ? "progress" : undefined}
                          disabled={busy || refreshing}
                          onKeyDown={event => {
                            if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
                          }}
                          onClick={event => {
                            if (event.detail <= 1) void approve(bookingId);
                          }}
                        >
                          {busy ? "Approving…" : retry ? "Retry approval" : "Approve and charge"}
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      ) : (
        <p className="mt-2 text-sm text-muted">No completed rentals are awaiting approval.</p>
      )}
      {paid.length > 0 && (
        <details className="disclosure mt-4">
          <summary>Recently paid bills</summary>
          <ul className="divide-y divide-line text-sm">
            {paid.map(bill => (
              <li key={bill.bookingId} className="py-3">
                <div className="flex flex-wrap justify-between gap-2">
                  <div>
                    <AdminRecordLink kind="bookings" id={bill.bookingId}>Booking #{bill.bookingId}</AdminRecordLink>
                    {" · "}{bill.title}
                  </div>
                  <strong className="tabular-nums">{formatCredits(bill.fee)} credits</strong>
                </div>
                <p>{bill.renterName} paid {bill.ownerName}</p>
                <p className="text-muted">Approved by Admin #{bill.approvedBy} · {adminDate(bill.approvedAt)}</p>
                <BillBreakdown bill={bill} />
              </li>
            ))}
          </ul>
          <Link href="/admin/audit-logs?action=SIMULATED_RENTAL_APPROVED" prefetch={false} className="text-sm text-brand underline">
            View all rental approvals in Audit Logs
          </Link>
        </details>
      )}
    </section>
  );
}
