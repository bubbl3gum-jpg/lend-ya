import { TrustBadge } from "@/components/trust-badge";
import type { TrustTier } from "@/lib/trust/badge";
import type { BookingStatus } from "@prisma/client";
import Link from "next/link";
import { PendingBookingRow } from "@/components/booking-actions";
import { historyHref, type HistoryPages } from "@/app/dashboard/history";
import { bookingGroups } from "@/lib/booking-navigation";
import { formatRentalPeriod, formatRentalTime } from "@/lib/booking-time";
import { formatCredits, type RentalBilling } from "@/lib/wallet/types";
import { RentalCharges } from "./rental-charges";
import type { MemberHandoff } from "@/lib/trust/policy";
import { appointmentFor } from "@/lib/meetup/appointment";
import { MeetingPointCard } from "./meeting-point";
import type { MeetingPoint } from "@/lib/meetup/counter";
import { MeetupCountdown } from "./meetup-countdown";
import { HandoffBadge } from "./trust-handoff";

type Booking = {
  point?: MeetingPoint;
  asOf: number; id: number; ownerId: number; renterId: number; status: BookingStatus;
  documentationContextId: string | null;
  billing?: RentalBilling;
  attendance?: Omit<MemberHandoff, "note">[];
  startAt: Date; endAt: Date; totalPrice: { toString(): string };
  listing: { title: string }; renter: { name: string }; owner: { name: string };
  counterpartyBadge?: TrustTier;
  meetup: { events: { id: number }[] } | null;
};

function UpcomingMeetup({ booking }: { booking: Booking }) {
  const handoff = booking.attendance?.find(h => h.stage === "RETURN");
  if (booking.attendance?.some(h => h.disputeOpen)) return null;
  const appointment = appointmentFor(booking, handoff?.returnMissedBy ? handoff.reschedule : null);
  return appointment && <MeetupCountdown compact appointment={appointment} asOf={booking.asOf} />;
}

const statusLabels: Record<BookingStatus, string> = {
  PENDING: "Requested",
  CONFIRMED: "Confirmed",
  HANDOFF_PENDING: "Awaiting pickup",
  IN_USE: "In use",
  RETURN_PENDING: "Return in progress",
  INSPECTION: "Inspection",
  DISPUTED: "In dispute",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
  ADMIN_CLOSED: "Closed by admin",
};

function RentalPeriod({ startAt, endAt }: Pick<Booking, "startAt" | "endAt">) {
  const range = formatRentalPeriod(startAt, endAt);
  const zone = " (Asia/Taipei, UTC+08:00)";
  // The section labels Taipei time once. Preserve explicit offsets on historical rentals.
  if (!range.endsWith(zone) || range.includes("→")) {
    return <p className="rental-period">{formatRentalTime(startAt)} → {formatRentalTime(endAt)}</p>;
  }
  return (
    <p className="rental-period">
      {range.slice(0, -zone.length)}<span className="sr-only">{zone}</span>
    </p>
  );
}

function Charges({ bill, owner }: { bill: RentalBilling; owner: boolean }) {
  const fee = bill.state === "CANCELLED" ? "No charge" :
    `${bill.billed ? "Fee" : "Est. fee"} · ${formatCredits(bill.fee)} credits`;
  return (
    <details className="rental-fees" open={bill.state === "REQUESTED" || bill.state === "REVIEW"}>
      <summary>
        <span>{fee}</span>
        {bill.held && <span>Deposit held</span>}
        {bill.state === "PENDING_APPROVAL" && <span>Awaiting approval</span>}
        <span className="fee-link">Details</span>
      </summary>
      <RentalCharges bill={bill} owner={owner} />
    </details>
  );
}

/** Server-rendered participant history; the parent query remains authorization-scoped. */
export function ParticipantBookings({ bookings, currentUserId, role, group, zh, pages }: {
  pages?: HistoryPages;
  zh: boolean;
  bookings: Booking[];
  currentUserId: number;
  role: "borrower" | "owner";
  group: "active" | "history";
}) {
  const owner = role === "owner";
  const active = group === "active";
  const rows = bookings.filter(b =>
    (owner ? b.ownerId : b.renterId) === currentUserId && bookingGroups[b.status] === group
  );
  const id = `${role}-${group}`;
  const history = pages?.[role];
  const total = history?.total ?? rows.length;
  return (
    <section className="rental-group" id={id} aria-labelledby={`${id}-heading`}>
      <div className="rental-subhead" id={active ? (owner ? "lending" : "borrowings") : undefined}>
        <h3 id={`${id}-heading`}>
          {owner ? "Lending" : active ? "My borrowings" : "Borrowing"}
        </h3>
        {total > 0 && <span className="rental-count">{total}</span>}
        {rows.length === 0 && (
          <p className="rental-empty">{active ? "No active rentals." : "No rental history yet."}</p>
        )}
      </div>
      {rows.map(booking => {
        const pendingOwner = owner && booking.status === "PENDING";
        const title = (
          <Link prefetch={false} href={`/bookings/${booking.id}`} className="rental-title">
            {booking.listing.title}
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M6 3l5 5-5 5" stroke="currentColor" strokeWidth="1.6" fill="none" />
            </svg>
          </Link>
        );
        const details = (
          <>
            <div className="rental-meta">
              <span>
                #{booking.id}
                {owner ? <> · Borrower {pendingOwner
                  ? <Link className="text-brand underline" href={`/profile/${booking.renterId}`}>{booking.renter.name}</Link>
                  : booking.renter.name}</> : <> · Owner {booking.owner.name}</>}
                <TrustBadge tier={booking.counterpartyBadge} zh={zh} />
              </span>
              <RentalPeriod startAt={booking.startAt} endAt={booking.endAt} />
            </div>
            {active && <UpcomingMeetup booking={booking} />}
            {booking.point && <MeetingPointCard point={booking.point} zh={zh} routes={booking.status === "PENDING"} />}
            {booking.attendance?.map(handoff => (
              <div key={handoff.stage}><HandoffBadge {...handoff} /></div>
            ))}
            {booking.billing ? (
              <Charges bill={booking.billing} owner={owner} />
            ) : (
              <p className="mt-2 text-sm font-medium">
                {new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(booking.totalPrice.toString()))}
              </p>
            )}
          </>
        );
        if (pendingOwner && !booking.documentationContextId) {
          return (
            <PendingBookingRow
              key={booking.id}
              title={title}
              physicalStage={booking.status}
              bookingId={booking.id}
              currentUserId={currentUserId}
              ownerId={booking.ownerId}
              renterId={booking.renterId}
              status={booking.status}
              acceptanceDeposit={booking.billing?.state === "REQUESTED"
                ? { amount: booking.billing.deposit, held: booking.billing.held }
                : undefined}
              meetupRequired={!!booking.meetup}
              automaticMeetup={!!booking.meetup?.events.length}
            >
              {details}
            </PendingBookingRow>
          );
        }
        return (
          <article key={booking.id} aria-label={`Booking #${booking.id}: ${booking.status}`} className="rental-row">
            <div className="rental-row-heading">
              {title}
              <span className="rental-state" data-status={booking.status}>{statusLabels[booking.status]}</span>
            </div>
            {details}
            {pendingOwner && (
              <p className="mt-2 text-sm text-muted">Review the acknowledged item documentation in booking details before responding.</p>
            )}
          </article>
        );
      })}
      {pages && history && history.last > 1 && (
        <nav aria-labelledby={`${id}-heading`} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
          {history.page > 1 && (
            <Link prefetch={false} className="action-secondary min-h-11" href={historyHref(pages, role, history.page - 1)}>
              {zh ? "較新紀錄" : "Newer rentals"}
            </Link>
          )}
          <span className="text-muted">{zh ? `第 ${history.page} 頁，共 ${history.last} 頁` : `Page ${history.page} of ${history.last}`}</span>
          {history.page < history.last && (
            <Link prefetch={false} className="action-secondary min-h-11" href={historyHref(pages, role, history.page + 1)}>
              {zh ? "較舊紀錄" : "Older rentals"}
            </Link>
          )}
        </nav>
      )}
    </section>
  );
}
