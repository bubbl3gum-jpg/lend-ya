import type { BookingStatus } from "@prisma/client";
import Link from "next/link";
import { BookingActions } from "@/components/booking-actions";
import { bookingGroups } from "@/lib/booking-navigation";
import { formatRentalTime } from "@/lib/booking-time";
import type { RentalBilling } from "@/lib/wallet/types";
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
  listing: { title: string }; renter: { name: string };
  meetup: { events: { id: number }[] } | null;
};

function UpcomingMeetup({ booking }: { booking: Booking }) {
  const handoff = booking.attendance?.find(h => h.stage === "RETURN");
  if (booking.attendance?.some(h => h.disputeOpen)) return null;
  const appointment = appointmentFor(booking, handoff?.returnMissedBy ? handoff.reschedule : null);
  return appointment && <MeetupCountdown compact appointment={appointment} asOf={booking.asOf} />;
}

/** Server-rendered participant history; the parent query remains authorization-scoped. */
export function ParticipantBookings({ bookings, currentUserId, role, zh }: {
  zh: boolean;
  bookings: Booking[]; currentUserId: number; role: "borrower" | "owner";
}) {
  const owned = bookings.filter(b => (role === "owner" ? b.ownerId : b.renterId) === currentUserId);
  return (
    <section id={role === "borrower" ? "borrowings" : "lending"} aria-labelledby={`${role}-bookings`} className="rounded-3xl border border-line bg-surface p-6 shadow-sm min-w-0">
      <h2 id={`${role}-bookings`} className="text-xl font-semibold text-ink">
        {role === "owner" ? "Bookings as owner" : "My borrowings"}
      </h2>
      {(["active", "history"] as const).map(group => {
        const rows = owned.filter(b => bookingGroups[b.status] === group);
        return (
          <section key={group} id={`${role}-${group}`} aria-labelledby={`${role}-${group}-heading`} className="mt-6 border-t border-line pt-4">
            <h3 id={`${role}-${group}-heading`} className="font-semibold">
              {group === "active" ? "Active rentals" : "Rental history"} ({rows.length})
            </h3>
            <p className="mt-1 text-sm text-muted">
              {group === "active" ? "Pending requests, upcoming bookings, custody, returns, and disputes." : "Completed, cancelled, and administrator-closed rentals."}
            </p>
            {rows.length === 0 ? (
              <p className="mt-3 text-sm text-muted">{group === "active" ? "No active rentals." : "No rental history yet."}</p>
            ) : (
              <div className="mt-3 space-y-3">
                {rows.map(booking => (
                  <article key={booking.id} aria-label={`Booking #${booking.id}: ${booking.status}`} className="rounded-2xl border border-line p-3 break-words">
                    <Link href={`/bookings/${booking.id}`} className="font-medium text-ink underline">
                      {booking.listing.title} · {booking.status}
                    </Link>
                    <p className="mt-1 text-sm text-muted">
                      {role === "owner" && booking.status === "PENDING" ? (
                        <>Owner · Borrower: <Link className="text-brand underline" href={`/profile/${booking.renterId}`}>{booking.renter.name}</Link></>
                      ) : role === "owner" ? `Owner · Borrower: ${booking.renter.name}` : "Borrower"} · Booking #{booking.id}
                    </p>
                    <p className="text-sm text-muted">{formatRentalTime(booking.startAt)} → {formatRentalTime(booking.endAt)}</p>
                    {group === "active" && <UpcomingMeetup booking={booking} />}
                    {booking.point && <MeetingPointCard point={booking.point} zh={zh} routes={booking.status==="PENDING"}/>}
                    {booking.attendance?.map(handoff => (
                      <div key={handoff.stage}>
                        <HandoffBadge {...handoff} />
                      </div>
                    ))}
                    {booking.billing ? (
                      <RentalCharges bill={booking.billing} owner={role === "owner"} />
                    ) : (
                      <p className="text-sm font-medium text-ink">
                        {new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(booking.totalPrice.toString()))}
                      </p>
                    )}
                    {role === "owner" && booking.status === "PENDING" && !booking.documentationContextId ? (
                      <div className="mt-3">
                        <BookingActions physicalStage={booking.status} bookingId={booking.id} currentUserId={currentUserId} ownerId={booking.ownerId} renterId={booking.renterId} status={booking.status}
                          acceptanceDeposit={booking.billing?.state === "REQUESTED"
                            ? { amount: booking.billing.deposit, held: booking.billing.held }
                            : undefined}
                          meetupRequired={!!booking.meetup} automaticMeetup={!!booking.meetup?.events.length} />
                      </div>
                    ) : null}
                    {role === "owner" && booking.status === "PENDING" && booking.documentationContextId ? (
                      <p className="mt-2 text-sm text-muted">Review the acknowledged item documentation in booking details before responding.</p>
                    ) : null}
                  </article>
                ))}
              </div>
            )}
          </section>
        );
      })}
    </section>
  );
}
