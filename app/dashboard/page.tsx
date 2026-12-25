import { professorStep } from "@/lib/identity/professor-onboarding";
import { ProfessorOnboarding } from "@/components/professor-onboarding";
import { bookingGroups } from "@/lib/booking-navigation";
import { formatRentalTime } from "@/lib/booking-time";
import { ListingManagement } from "@/components/listing-management";
import Link from "next/link";
import { redirect } from "next/navigation";
import { memberWalletEnabled, rentalBillings } from "@/lib/wallet/service";
import { bookingPoints } from "@/lib/meetup/counter-store";
import { memberHandoffs } from "@/lib/trust/service";
import { formatCredits } from "@/lib/wallet/types";
import { readLocale } from "@/lib/i18n/server";
import { LocaleProvider, T } from "@/components/i18n/locale";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { ParticipantBookings } from "@/components/participant-bookings";
import { SiteHeader } from "@/components/site-header";

function formatPrice(value: string | number | { toString(): string }) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(Number(value.toString()));
}

export default async function DashboardPage() {
  const currentUser = await getCurrentUser();
  const step = await professorStep(currentUser);
  if (step) return <ProfessorOnboarding step={step} />;
  if (!currentUser) {
    redirect("/login");
  }

  const listings = await prisma.listing.findMany({
    where: { ownerId: currentUser.id },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      title: true,
      status: true,
      adminRestricted: true,
      price: true,
    },
  });

  const bookings = await prisma.booking.findMany({
    where: { OR: [{ ownerId: currentUser.id }, { renterId: currentUser.id }] },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      ownerId: true,
      renterId: true,
      status: true,
      documentationContextId: true,
      meetup: {select:{bookingId:true,events:{where:{kind:"NEW_BOOKING_VERIFICATION"},select:{id:true},take:1}}},
      startAt: true,
      endAt: true,
      totalPrice: true,
      listing: { select: { title: true } },
      owner: { select: { name: true } },
      renter: { select: { name: true } },
    },
  });

  const reports = await prisma.listingReport.findMany({
    where: {
      OR: [
        { reporterId: currentUser.id },
        { listing: { ownerId: currentUser.id } },
      ],
    },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true,
      reason: true,
      status: true,
      createdAt: true,
      resolvedAt: true,
      listing: { select: { id: true, title: true } },
    },
  });
  const showWallet = currentUser.role === "USER" && (await memberWalletEnabled(currentUser.id));
  const bookingIds = bookings.map(booking => booking.id);
  const [bills, attendance, points] = await Promise.all([
    showWallet ? rentalBillings(bookingIds) : null,
    memberHandoffs(bookingIds),
    bookingPoints(prisma,bookings.filter(b => bookingGroups[b.status] === "active").map(b=>b.id)),
  ]);
  const asOf = new Date().getTime();
  const locale = await readLocale();
  const participantBookings = bookings.map(booking => ({
    ...booking,
    billing: bills?.get(booking.id),
    attendance: attendance.get(booking.id),
    asOf,
    point: points.get(booking.id),
  }));
  const recentActive = bookings.find((booking) => bookingGroups[booking.status] === "active");
  const roles = recentActive?.ownerId === currentUser.id ? (["owner", "borrower"] as const) : (["borrower", "owner"] as const);
  return (
    <main className="min-h-screen bg-canvas text-ink">
      <SiteHeader />
      <div className="frame rental-dashboard">
        {reports.length ? (
          <section className="mb-6 rounded-xl border bg-surface p-5">
            <h2 className="font-semibold">Listing reports · latest 50</h2>
            <ul className="mt-3 space-y-2 text-sm">
              {reports.map((report) => (
                <li key={report.id}>
                  #{report.id} · {report.listing.title} · {report.reason} ·{" "}
                  {report.status === "OPEN"
                    ? "Pending administrator review"
                    : report.status === "REVIEWED"
                      ? "Resolved · upheld"
                      : "Resolved · dismissed"}{" "}
                  · {formatRentalTime(report.resolvedAt ?? report.createdAt)}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium uppercase tracking-[0.2em] text-brand">
              Dashboard
            </p>
            <h1 className="page-title mt-2">
              Welcome, {currentUser.name}
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            {showWallet && (
              <Link
                href="/account/wallet"
                prefetch={false}
                className="action-secondary min-h-11 font-medium"
              >
                <LocaleProvider initialLocale={await readLocale()}>
                  <T id="wallet.title" />
                </LocaleProvider>
              </Link>
            )}
            <Link
              href="/listings/new"
              className="rounded-xl bg-action px-4 py-3 text-sm font-medium text-white"
            >
              New listing
            </Link>
          </div>
        </div>

        <nav className="context-tabs mb-5" aria-label="Rental sections"><a href="#borrowings">Borrowing</a><a href="#lending">Lending</a><a href="#owner-history">Lending history</a><a href="#borrower-history">Borrowing history</a><a href="#listings">My listings</a></nav>
        <div className="context-grid"><div className="task-stack">
          <LocaleProvider initialLocale={locale}>
            {roles.map(role => <ParticipantBookings zh={locale==="zh-TW"} key={role} bookings={participantBookings} currentUserId={currentUser.id} role={role} />)}
          </LocaleProvider>
        </div>
          <aside className="task-stack">          <section
            id="listings"
            className="rounded-3xl border border-line bg-surface p-6 shadow-sm"
          >
            <h2 className="text-xl font-semibold text-ink">
              My listings
            </h2>
            <div className="mt-4 space-y-3">
              {listings.length === 0 ? (
                <p className="text-sm text-muted">No listings yet.</p>
              ) : (
                listings.map((listing) => (
                  <div
                    key={listing.id}
                    className="flex items-center justify-between rounded-2xl border border-line p-3"
                  >
                    <div>
                      <Link
                        href={`/listings/${listing.id}`}
                        className="font-medium text-ink underline"
                      >
                        {listing.title}
                      </Link>
                      <ListingManagement
                        id={listing.id}
                        title={listing.title}
                      />
                      <p className="text-sm text-muted">
                        {listing.status}
                        {listing.adminRestricted
                          ? " · Restricted by administration"
                          : ""}
                      </p>
                    </div>
                    <span className="text-sm font-medium text-ink">
                      {showWallet ? `${formatCredits(listing.price.toString())} credits` : formatPrice(listing.price)}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>        <div className="mb-6 flex flex-wrap gap-4 rounded-2xl bg-wash p-5">
          <Link href="/account">Account settings</Link>
          <Link href={`/profile/${currentUser.id}`}>
            My public trust profile
          </Link>
          <Link href="/account/verification">
            Trustworthiness &amp; verification
          </Link>
          <Link href="/account/activity">Activity logs</Link>
        </div>
</aside>

        </div>
      </div>
    </main>
  );
}
