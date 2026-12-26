import Link from "next/link";
import { getCurrentUser } from "@/lib/auth";
import { theftReports, type TheftReport } from "@/lib/theft-reports";
import { formatRentalTime } from "@/lib/booking-time";
import { TheftAction } from "./theft-action";

const labels = {
  OPEN: "Awaiting Admin review",
  REVIEW: "Under review",
  PAUSED: "New borrowing paused",
  DISMISSED: "Dismissed",
  RESOLVED: "Resolved",
};
const actions: Record<string, string> = {
  REPORT: "Report submitted",
  UPDATE: "Owner update",
  RESPOND: "Renter response",
  REVIEW: "Review opened",
  PAUSE: "New borrowing paused",
  LIFT: "Pause lifted",
  DISMISS: "Dismissed",
  RESOLVE: "Resolved",
};
const pauseText =
  "You can still return items, message the owner and complete existing rentals. New requests and acceptance of pending requests are paused until Admin lifts this hold, closes the case or receipt is confirmed. Other holds may still apply.";
const panel =
  "mb-4 grid min-w-0 gap-3 rounded-2xl border border-line bg-wash p-4";

function Case({
  item,
  view,
}: {
  item: TheftReport;
  view: "admin" | "owner" | "renter";
}) {
  const { state, booking, events, received, outstanding, revision } = item;
  const closed = state === "RESOLVED" || state === "DISMISSED";
  const admin = view === "admin";
  const choices: Record<string, string> = {};
  if (admin) {
    if (state === "OPEN") choices.REVIEW = "Open investigation";
    if (state === "REVIEW" && outstanding)
      choices.PAUSE = "Pause new borrowing";
    if (state === "PAUSED") choices.LIFT = "Lift borrowing pause";
    choices.DISMISS = "Dismiss report";
    if (state !== "OPEN") choices.RESOLVE = "Resolve and close";
  } else if (view === "owner") choices.UPDATE = "Send update";
  else choices.RESPOND = "Send response";
  return (
    <article className={panel}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">
          Suspected theft ·{" "}
          {admin ? (
            <Link className="underline" href={`/admin/bookings/${booking}`}>
              Booking #{booking}
            </Link>
          ) : (
            `Booking #${booking}`
          )}
        </h3>
        <strong>{labels[state]}</strong>
      </header>
      {received && (
        <p>Receipt confirmed. This report no longer restricts borrowing.</p>
      )}
      {admin ? (
        <p className="text-sm">
          Check the booking and both participants’ statements. A report alone
          does not establish theft. Closing the case clears any borrowing pause
          for this booking.
        </p>
      ) : (
        <p className="text-sm">
          {view === "renter" && state === "PAUSED"
            ? pauseText
            : "This report is separate from return, billing and damage claims. It does not establish fault."}
        </p>
      )}
      {events.length > 0 && (
        <details className="disclosure" open={admin && !closed}>
          <summary>
            {admin ? "Evidence and decisions" : "Your submissions"} (
            {events.length})
          </summary>
          <ol>
            {events.map((e, i) => (
              <li
                key={i}
                className="border-t border-line py-3 text-sm [overflow-wrap:anywhere]"
              >
                <strong>
                  {actions[e.action]} {admin && `· User #${e.actor}`}
                </strong>
                <p className="text-muted">{formatRentalTime(e.at)}</p>
                <p className="whitespace-pre-wrap">{e.note}</p>
                {e.contact && (
                  <p className="whitespace-pre-wrap">
                    <strong>Contact attempts · </strong>
                    {e.contact}
                  </p>
                )}
              </li>
            ))}
          </ol>
        </details>
      )}
      {!closed && (
        <TheftAction
          key={revision}
          booking={booking}
          revision={revision}
          choices={choices}
        />
      )}
    </article>
  );
}

export async function BookingReport({
  actor,
  booking,
  owner,
  eligible,
}: {
  actor: number;
  booking: number;
  owner: boolean;
  eligible: boolean;
}) {
  const reports = await theftReports(actor, booking);
  if (!reports) return null;
  if (reports[0])
    return (
      <section id="theft-report">
        <Case item={reports[0]} view={owner ? "owner" : "renter"} />
      </section>
    );
  if (!owner || !eligible) return null;
  return (
    <details className="disclosure my-3" id="theft-report">
      <summary>Report suspected theft</summary>
      <TheftAction
        booking={booking}
        revision={0}
        choices={{ REPORT: "Submit report to Admin" }}
      />
    </details>
  );
}

export async function BorrowingNotices({ actor }: { actor: number }) {
  const reports = await theftReports(actor);
  return reports?.map((item) => (
    <Link
      className={panel}
      key={item.booking}
      href={`/bookings/${item.booking}#theft-report`}
    >
      <strong>
        Booking #{item.booking} · {labels[item.state]}
      </strong>
      <span>
        {item.state === "PAUSED"
          ? pauseText
          : "Admin is reviewing a reported concern with this rental. You can submit your response."}
      </span>
      <span className="underline">View case and respond</span>
    </Link>
  ));
}

export async function IncidentQueue({ booking }: { booking?: number }) {
  const user = await getCurrentUser();
  if (user?.role !== "ADMIN") return null;
  const reports = await theftReports(user.id, booking);
  if (!reports || (!reports.length && booking)) return null;
  if (booking && reports[0]) return <Case item={reports[0]} view="admin" />;
  const row = (item: TheftReport) => (
    <Link
      key={item.booking}
      prefetch={false}
      className={panel}
      href={`/admin/bookings/${item.booking}`}
    >
      <strong>
        Booking #{item.booking} · {labels[item.state]}
      </strong>
      {item.latest && (
        <span>
          {actions[item.latest.action]} · {formatRentalTime(item.latest.at)}
        </span>
      )}
      <span className="underline">Review evidence and actions</span>
    </Link>
  );
  const active = reports.filter(
    (r) => r.state !== "DISMISSED" && r.state !== "RESOLVED",
  );
  const closed = reports.filter((r) => !active.includes(r));
  return (
    <section className="mb-6 grid gap-2">
      <h2 className="font-semibold">
        Suspected theft reports · {active.length} open
      </h2>
      <p className="text-sm">
        For messages and meetup help requests, visit{" "}
        <Link className="underline" href="/admin/chat">
          Chat moderation
        </Link>
        . Reviewer access is required.
      </p>
      {active.map(row)}
      {closed.length > 0 && (
        <details className="disclosure">
          <summary>Closed reports ({closed.length})</summary>
          {closed.map(row)}
        </details>
      )}
    </section>
  );
}
