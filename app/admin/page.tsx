import Link from "next/link";
import { primaryStagingService } from "@/lib/staging-config";
import { GRACE_MINUTES } from "@/lib/trust/policy";
import { stagingTimersEnabled } from "@/lib/trust/timing";
import { pendingTrustCount } from "@/lib/trust/service";
import { requireAdminPage } from "@/lib/admin/auth";
import { getAdminOverview } from "@/lib/admin/data";
import { AdminTitle, AdminPanel, adminDate } from "@/components/admin/ui";
import { DeveloperLocation } from "@/components/admin/developer-location";
import { stagingLocationOrigin, verifiedLocationWorkspace } from "@/lib/meetup/managed-location";
import { readLocationMode } from "@/lib/professor-workspace";
import { pendingBillCount } from "@/lib/wallet/service";
import { prisma } from "@/lib/prisma";

export default async function Overview() {
  await requireAdminPage();
  const [data, pending, trust] = await Promise.all([
    getAdminOverview(), pendingBillCount(), pendingTrustCount(),
  ]);
  const mode = await verifiedLocationWorkspace(prisma)
    ? await readLocationMode(prisma) : null;
  const dashboard = data.dashboard;
  const metrics = [
    [
      "Active rentals",
      dashboard.activeRentals,
      "Bookings in IN_USE: pickup confirmed; return not yet submitted.",
    ],
    [
      "Active users",
      dashboard.activeUsers,
      "Accounts with ACTIVE status, including administrators. Not online activity.",
    ],
    [
      "Open cases",
      dashboard.openCases,
      "Open listing reports and rental disputes. Chat reviews are separate.",
    ],
    [
      "Needs attention",
      dashboard.needsAttention,
      "Distinct listings and bookings with open cases; each record counted once.",
    ],
  ] as const;
  return (
    <>
      <AdminTitle
        title="Overview"
        description="Review open cases and recent activity."
      />
      {trust && (
        <section className="surface mb-6 flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0 flex-[1_1_24rem]">
            {trust.returns > 0 && (
              <p className="mb-2 inline-block rounded-xl bg-caution-surface px-3 py-2 font-semibold text-caution">
                {trust.returns} overdue {trust.returns === 1 ? "return needs" : "returns need"} follow-up
              </p>
            )}
            <h2 className="text-xl font-semibold">Trust reviews · {trust.count} attendance {trust.count === 1 ? "decision" : "decisions"} pending</h2>
            {trust.requested > 0 && (
              <p className="my-1 font-semibold text-caution">
                {trust.requested} owner {trust.requested === 1 ? "request needs" : "requests need"} an update
              </p>
            )}
            <p className="text-sm text-muted">
              {trust.returns > 0
                ? "Check who has each item. Overdue returns stay visible even after an attendance decision."
                : primaryStagingService(process.env)
                  ? `Review older pickups and overdue returns here. New pickups cancel automatically after ${GRACE_MINUTES} minutes if either arrival is unverified.`
                  : "Review overdue pickups and returns before assigning a no-show."}
            </p>
          </div>
          <Link href="/admin/trust" prefetch={false} className={trust.returns ? "action-primary" : "action-secondary"}>
            {trust.requested > 0 ? "Review owner requests" : "Review attendance"}
          </Link>
        </section>
      )}
      {mode && <DeveloperLocation timing={stagingTimersEnabled()} initial={mode} staging={!!stagingLocationOrigin()} />}
      {pending !== null && pending > 0 && (
        <section className="surface mb-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold">{pending} rental {pending === 1 ? "bill" : "bills"} awaiting approval</h2>
            <p className="text-sm text-muted">Review completed rentals to refund deposits and pay owners.</p>
          </div>
          <Link className="action-primary" href="/admin/wallet">Review rental bills</Link>
        </section>
      )}
      <section
        aria-labelledby="attention-heading"
        className="mb-8 rounded-2xl border border-amber-200 bg-caution-surface p-5 sm:p-6"
      >
        <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="attention-heading" className="text-xl font-semibold">
              Requires Attention
            </h2>
          </div>
          <span className="rounded-full border border-amber-200 bg-surface px-3 py-1 text-sm font-medium">
            {dashboard.needsAttention} affected records
          </span>
        </div>
        <p className="mb-5 max-w-3xl text-sm leading-6 text-ink">
          {dashboard.openCases
            ? "Open cases are ready for investigation through the existing review workflows."
            : "No open listing reports or rental disputes. These review queues are clear."}{" "}
          Pending booking requests remain with the owner and are not
          administrator tasks.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          {[
            [
              "Listing reports",
              dashboard.openReports,
              `${dashboard.reportedListings} distinct listings`,
              "/admin/reports?status=OPEN",
            ],
            [
              "Rental disputes",
              dashboard.openDisputes,
              `${dashboard.disputedBookings} distinct bookings`,
              "/admin/disputes?status=OPEN",
            ],
          ].map(([label, count, detail, href]) => (
            <Link
              key={label}
              href={String(href)}
              className="flex items-center justify-between gap-4 rounded-xl border border-amber-200 bg-surface p-4 hover:border-amber-400"
            >
              <div>
                <h3 className="text-sm font-semibold">{label}</h3>
                <p className="mt-1 text-xs text-muted">
                  {detail} · Review open cases →
                </p>
              </div>
              <span className="text-2xl font-semibold">{count}</span>
            </Link>
          ))}
        </div>
        <p className="mt-4 text-xs leading-5 text-muted">
          Chat moderation retains its separate reviewer authorization. Case
          messages, evidence and investigation notes are not shown here.
        </p>
      </section>
      <section
        aria-label="Platform overview metrics"
        className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
      >
        {metrics.map(([label, value, definition]) => (
          <article
            key={label}
            className="min-w-0 rounded-2xl border border-line bg-surface p-5 shadow-sm"
          >
            <h2 className="text-sm font-medium text-muted">{label}</h2>
            <p
              data-stat={label}
              className="my-3 text-4xl font-semibold tracking-tight"
            >
              {value.toLocaleString("en-US")}
            </p>
            <p className="text-xs leading-5 text-muted">{definition}</p>
          </article>
        ))}
      </section>

      <div className="mb-8">
        <AdminPanel title="Platform activity">
          <p className="mb-4 text-sm text-muted">
            Latest recorded administrative actions. Metadata only; the audit log
            preserves the full authorized record.
          </p>
          {dashboard.activity.length ? (
            <ol className="divide-y divide-slate-100">
              {dashboard.activity.map((event) => (
                <li
                  key={event.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
                >
                  <div className="min-w-0">
                    <p className="font-medium">
                      {event.action.replaceAll("_", " ")}
                    </p>
                    <p className="mt-1 text-xs text-muted">
                      {event.targetType.replaceAll("_", " ")} #{event.targetId}
                    </p>
                  </div>
                  <time
                    dateTime={event.createdAt.toISOString()}
                    className="text-xs text-muted"
                  >
                    {adminDate(event.createdAt)}
                  </time>
                </li>
              ))}
            </ol>
          ) : (
            <p className="rounded-lg bg-canvas p-4 text-sm text-muted">
              No administrative activity has been recorded yet.
            </p>
          )}
          <Link
            href="/admin/audit-logs"
            className="mt-4 inline-block text-sm font-semibold text-brand underline underline-offset-4"
          >
            View audit logs →
          </Link>
        </AdminPanel>
      </div>
      <h2 className="mb-2 text-lg font-semibold">Recent records</h2>
      <p className="mb-4 text-sm text-muted">
        Latest registrations, listings and booking requests. This is not an
        audit log.
      </p>
      <div className="grid gap-4 xl:grid-cols-3">
        <AdminPanel title="Recently registered users">
          {data.recent.users.length ? (
            <ul className="space-y-3">
              {data.recent.users.map((user) => (
                <li key={user.id}>
                  <Link
                    href={`/admin/users/${user.id}`}
                    className="text-sm font-medium text-brand"
                  >
                    {user.name}
                  </Link>
                  <p className="text-xs text-muted">
                    {adminDate(user.createdAt)}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm">No registered users.</p>
          )}
        </AdminPanel>
        <AdminPanel title="Recently created listings">
          {data.recent.listings.length ? (
            <ul className="space-y-3">
              {data.recent.listings.map((listing) => (
                <li key={listing.id}>
                  <Link
                    href={`/admin/listings/${listing.id}`}
                    className="text-sm font-medium text-brand"
                  >
                    {listing.title}
                  </Link>
                  <p className="text-xs text-muted">
                    {adminDate(listing.createdAt)}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm">No listings yet.</p>
          )}
        </AdminPanel>
        <AdminPanel title="Recent booking requests">
          {data.recent.bookings.length ? (
            <ul className="space-y-3">
              {data.recent.bookings.map((booking) => (
                <li key={booking.id}>
                  <Link
                    href={`/admin/bookings/${booking.id}`}
                    className="text-sm font-medium text-brand"
                  >
                    #{booking.id} · {booking.listing.title}
                  </Link>
                  <p className="text-xs text-muted">
                    {booking.status} · {adminDate(booking.createdAt)}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm">No bookings yet.</p>
          )}
        </AdminPanel>
      </div>
    </>
  );
}
