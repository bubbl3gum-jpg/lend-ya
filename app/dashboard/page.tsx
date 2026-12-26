import { incomingHandoffs } from "@/lib/rental-attention";
import { TrustBadge } from "@/components/trust-badge";
import { memberBadges } from "@/lib/trust/member-scores";
import { reportSession, myWarnings } from "@/lib/reporting";
import { BorrowingNotices } from "@/components/theft-report";
import { damageNotices } from "@/lib/damage";
import { professorStep } from "@/lib/identity/professor-onboarding";
import { ProfessorOnboarding } from "@/components/professor-onboarding";
import { bookingGroups } from "@/lib/booking-navigation";
import { formatRentalTime } from "@/lib/booking-time";
import { CardPhoto } from "@/components/marketplace/card-photo";
import { ListingManagement } from "@/components/listing-management";
import Link from "next/link";
import { redirect } from "next/navigation";
import { memberWalletEnabled, rentalBillings } from "@/lib/wallet/service";
import { bookingPoints } from "@/lib/meetup/counter-store";
import { memberHandoffs } from "@/lib/trust/service";
import { formatCredits } from "@/lib/wallet/types";
import { readLocale } from "@/lib/i18n/server";
import { safeListingCategory } from "@/lib/listing-notice-types";
import { LocaleProvider, T } from "@/components/i18n/locale";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { ParticipantBookings } from "@/components/participant-bookings";
import { SiteHeader } from "@/components/site-header";
import { bookingWindow, newestFirst, type HistoryQuery } from "./history";
import "./rentals.css";

function formatPrice(value: string | number | { toString(): string }) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(Number(value.toString()));
}

export default async function DashboardPage({ searchParams }: { searchParams: Promise<HistoryQuery> }) {
  const currentUser = await getCurrentUser();
  const step = await professorStep(currentUser);
  if (step) return <ProfessorOnboarding step={step} />;
  if (!currentUser) {
    redirect("/login");
  }

  const query = await searchParams;
  const [{ bookings, pages }, listings, reports, locale] = await Promise.all([
    // Hold one consistent snapshot for the counts, page IDs and participant
    // rows. Release it before reading the separate billing and trust ledgers.
    prisma.$transaction(async tx => {
      const { where, pages } = await bookingWindow(tx, currentUser.id, query);
      const bookings = await tx.booking.findMany({
        where,
        orderBy: newestFirst,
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
      return { bookings, pages };
    }, { isolationLevel: "RepeatableRead" }),
    prisma.listing.findMany({
      where: { ownerId: currentUser.id, removedAt: null },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        title: true,
        status: true,
        adminRestricted: true,
        price: true,
        media: {
          where: { kind: "PHOTO" },
          orderBy: { createdAt: "asc" },
          take: 1,
          select: { url: true },
        },
      },
    }),
    prisma.listingReport.findMany({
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
        listing: { select: { id: true, title: true, removedAt: true } },
      },
    }),
    readLocale(),
  ]);
  const [showWallet, reportsUser, changes, notices] = await Promise.all([
    currentUser.role === "USER" && memberWalletEnabled(currentUser.id),
    currentUser.role === "USER" ? reportSession() : null,
    currentUser.role === "USER" && currentUser.accountStatus === "ACTIVE" ? incomingHandoffs(currentUser.id) : [],
    damageNotices(prisma, currentUser.id),
  ]);
  const bookingIds = bookings.map(booking => booking.id);
  const [badges, bills, attendance, points, warnings] = await Promise.all([
    memberBadges([currentUser.id, ...bookings.flatMap(b => [b.ownerId, b.renterId])]),
    showWallet ? rentalBillings(bookingIds) : null,
    memberHandoffs(bookingIds),
    bookingPoints(prisma,bookings.filter(b => bookingGroups[b.status] === "active").map(b=>b.id)),
    reportsUser ? myWarnings(reportsUser) : [],
  ]);
  const asOf = new Date().getTime();
  const participantBookings = bookings.map(booking => ({
    ...booking,
    counterpartyBadge: badges.get(booking.ownerId === currentUser.id ? booking.renterId : booking.ownerId),
    billing: bills?.get(booking.id),
    attendance: attendance.get(booking.id),
    asOf,
    point: points.get(booking.id),
  }));
  const recentActive = bookings.find((booking) => bookingGroups[booking.status] === "active");
  const roles = recentActive?.ownerId === currentUser.id ? (["owner", "borrower"] as const) : (["borrower", "owner"] as const);
  const pendingReports = reports.filter(report => report.status === "OPEN").length;
  const rentalGroups = (group: "active" | "history") => roles.map(role => (
    <ParticipantBookings
      key={role}
      group={group}
      pages={group === "history" ? pages : undefined}
      zh={locale === "zh-TW"}
      bookings={participantBookings}
      currentUserId={currentUser.id}
      role={role}
    />
  ));

  return (
    <main className="min-h-screen bg-canvas text-ink">
      <SiteHeader />
      <LocaleProvider initialLocale={locale}>
        <div className="frame rental-dashboard">
          <header className="rentals-intro">
            <div>
              <p className="kicker">My rentals</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <h1 className="page-title wrap-anywhere">Welcome, {currentUser.name}</h1>
                <TrustBadge tier={badges.get(currentUser.id)} zh={locale === "zh-TW"} />
              </div>
            </div>
            <div className="flex flex-wrap gap-2 text-sm">
              {reportsUser && <Link href="/reports" prefetch={false} className="action-secondary min-h-11">
                My reports{warnings.length > 0 && ` · ${warnings.length} warning${warnings.length === 1 ? "" : "s"}`}
              </Link>}
              {showWallet && (
                <Link href="/account/wallet" prefetch={false} className="action-secondary min-h-11">
                  <T id="wallet.title" />
                </Link>
              )}
              <Link href="/listings/new" className="action-primary">
                <svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" className="mr-2">
                  <path d="M3 10h14M10 3v14" fill="none" stroke="currentColor" strokeWidth="1.7" />
                </svg>
                New listing
              </Link>
            </div>
          </header>

          {changes.map(change => (
            <Link key={change.bookingId} className="block rounded-xl bg-wash p-4 font-medium text-brand underline"
              href={`/messages/${change.conversationId}#handoff-${change.bookingId}`}>
              {locale === "zh-TW" ? `訂單 #${change.bookingId} · 回覆交接時間變更申請` : `Booking #${change.bookingId} · Review handoff time request`}
            </Link>
          ))}
          {currentUser.role === "USER" && <BorrowingNotices actor={currentUser.id} />}
          {notices.map(notice=><Link key={notice.id} href={`/bookings/${notice.id}#damage-review`}
            className="mb-3 block rounded-2xl border border-line bg-wash p-4">
            <strong>Damage claim · {notice.title} · #{notice.id}</strong>
            <p>Respond by {formatRentalTime(notice.due,"en-US","second")}</p>
            <span className="underline">Review the evidence and reply</span>
          </Link>)}
          <nav className="rental-jumps" aria-label="Rental sections">
            {roles.map(role => role === "owner"
              ? <a key={role} href="#lending">Lending</a>
              : <a key={role} href="#borrowings">Borrowing</a>)}
            <a href="#listings">My listings</a>
            <a href="#history">History</a>
          </nav>

          <div className="rental-layout">
            <section className="rental-panel current-rentals" aria-labelledby="current-heading">
              <div className="rental-heading">
                <h2 id="current-heading">Active rentals</h2>
                <span className="text-sm text-muted">Taipei time</span>
              </div>
              {rentalGroups("active")}
            </section>

            <div className="rental-sidebar">
              <section id="listings" className="rental-panel owned-items" aria-labelledby="listings-heading">
                <div className="rental-heading">
                  <h2 id="listings-heading">My listings</h2>
                  <span className="rental-count">{listings.length}</span>
                </div>
                {listings.length === 0 ? (
                  <p className="rental-empty">No listings yet.</p>
                ) : (
                  <ul>
                    {listings.map(listing => (
                      <li className="owned-item" key={listing.id}>
                        <Link prefetch={false} className="owned-item-identity" href={`/listings/${listing.id}`}>
                          {listing.media[0] && (
                            <span className="owned-item-photo" aria-hidden="true">
                              <CardPhoto src={listing.media[0].url} alt="" sizes="64px" />
                            </span>
                          )}
                          <span className="min-w-0">
                            <span className="owned-item-title">{listing.title}</span>
                            <span className="owned-item-rate">
                              {showWallet ? `${formatCredits(listing.price.toString())} credits` : formatPrice(listing.price)} / day
                            </span>
                            <span className="owned-item-state" data-active={listing.status === "ACTIVE" && !listing.adminRestricted}>
                              {listing.status === "ACTIVE" ? "Active" : "Inactive"}
                              {listing.adminRestricted && <strong className="text-caution"> · Restricted by administration</strong>}
                            </span>
                          </span>
                        </Link>
                        <ListingManagement id={listing.id} title={listing.title} />
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <aside className="rental-other">
                {reports.length > 0 && (
                  <details className="rental-panel listing-reports" open={pendingReports > 0}>
                    <summary>
                      Listing reports
                      <span className={pendingReports ? "text-caution" : "text-muted"}>
                        {pendingReports ? `${pendingReports} pending` : reports.length}
                      </span>
                    </summary>
                    {reports.length === 50 && <p className="text-sm text-muted">Latest 50 reports</p>}
                    <ul>
                      {reports.map(report => (
                        <li key={report.id}>
                          <strong>{report.listing.title}</strong> · #{report.id}
                          <p>{safeListingCategory(report.reason)} · {report.status === "OPEN"
                            ? "Pending administrator review"
                            : report.status === "REVIEWED" ? "Resolved · upheld" : "Resolved · dismissed"}</p>
                          {report.listing.removedAt && <p>Listing removed by administration</p>}
                          <p className="text-muted">{formatRentalTime(report.resolvedAt ?? report.createdAt)}</p>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                <nav className="rental-account" aria-label="Account links">
                  {currentUser.role === "USER" && (
                    <Link href="/account/listing-notices" prefetch={false}>
                      {locale === "zh-TW" ? "刊登通知" : "Listing notices"}
                    </Link>
                  )}
                  <Link href="/account">Account settings</Link>
                  <Link href={`/profile/${currentUser.id}`}>My public trust profile</Link>
                  <Link href="/account/verification">Trustworthiness &amp; verification</Link>
                  <Link href="/account/activity">Activity logs</Link>
                </nav>
              </aside>
            </div>

            <section id="history" className="rental-panel rental-history" aria-labelledby="history-heading">
              <div className="rental-heading">
                <h2 id="history-heading">Rental history</h2>
                <span className="text-sm text-muted">Taipei time</span>
              </div>
              {rentalGroups("history")}
            </section>
          </div>
        </div>
      </LocaleProvider>
    </main>
  );
}
