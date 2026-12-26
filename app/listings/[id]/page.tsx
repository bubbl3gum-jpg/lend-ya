import { memberTrustDisplay } from "@/lib/trust/member-scores";
import { TrustBadge } from "@/components/trust-badge";
import { professorStep } from "@/lib/identity/professor-onboarding";
import { ProfessorOnboarding } from "@/components/professor-onboarding";
import { agreementEnabled } from "@/lib/rental-documentation/service";
import { T } from "@/components/i18n/locale";
import {
  DiscoveryRegion,
  Money,
  CategoryLabel,
  DetailLabel,
} from "@/components/i18n/discovery";
import { HeritageSurface } from "@/components/heritage/experience";
import { readAppearance } from "@/lib/heritage/appearance";
import { readLocale } from "@/lib/i18n/server";
import { StartConversation } from "@/components/chat/participant";
import { chatAvailable } from "@/lib/chat/config";
import { stationSelect } from "@/lib/mrt/network";
import { ListingPhotoGallery } from "@/components/listing-photo-gallery";
import { ListingVideoPlayer } from "@/components/listing-video-player";
import Link from "next/link";
import { notFound } from "next/navigation";
import { counterChoices } from "@/lib/meetup/counter-store";
import { BookingForm } from "@/components/booking-form";
import { bookingCalendar } from "@/lib/booking-calendar";
import { resolveBookingPolicy } from "@/lib/booking-policy";
import { ListingReportButton } from "@/components/listing-report-button";
import { ListingStatusBadge } from "@/components/listing-status-badge";
import { SiteHeader } from "@/components/site-header";
import { getCurrentUser } from "@/lib/auth";
import { parsePathId } from "@/lib/api-validation";
import { getListingAvailability } from "@/lib/listing-status";
import { prisma } from "@/lib/prisma";
import { memberWalletEnabled } from "@/lib/wallet/service";
import { formatCredits } from "@/lib/wallet/types";
import { getOwnerReviewSummary } from "@/lib/trust-profile";
import { trustDeposit } from "@/lib/trust/deposit";
import { DEPOSIT_DISCOUNT_PERCENT } from "@/lib/trust/policy";

export default async function ListingDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const currentUser = await getCurrentUser();
  const step = await professorStep(currentUser);
  if (step) return <ProfessorOnboarding step={step} />;
  const { id: rawId } = await params;
  const id = parsePathId(rawId);
  if (id === null) notFound();

  const listing = await prisma.listing.findUnique({
    where: { id },
    select: {
      id: true,
      title: true,
      description: true,
      category: true,
      categoryDetails: true,
      price: true,
      deposit: true,
      condition: true,
      status: true,
      adminRestricted: true,
      owner: {
        select: { id: true, name: true, accountStatus: true, trustScore: true },
      },
      supportedStations: {
        select: { station: { select: stationSelect } },
      },
      media: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, url: true, mimeType: true, kind: true },
      },
      bookings: {
        where: {
          status: {
            in: [
              "CONFIRMED",
              "HANDOFF_PENDING",
              "IN_USE",
              "RETURN_PENDING",
              "INSPECTION",
              "DISPUTED",
            ],
          },
        },
        select: { status: true, startAt: true, endAt: true },
      },
      reports: { where: { status: "OPEN" }, select: { id: true }, take: 1 },
    },
  });

  if (
    !listing ||
    ((listing.status !== "ACTIVE" ||
      listing.adminRestricted ||
      listing.owner.accountStatus !== "ACTIVE") &&
      listing.owner.id !== currentUser?.id)
  ) {
    notFound();
  }
  const availability = getListingAvailability({
    bookings: listing.bookings,
    openReports: listing.reports,
  });
  const photos = listing.media.filter((media) => media.kind === "PHOTO");
  const videos = listing.media.filter((media) => media.kind === "VIDEO");
  const categoryDetails =
    listing.categoryDetails &&
    typeof listing.categoryDetails === "object" &&
    !Array.isArray(listing.categoryDetails)
      ? Object.entries(listing.categoryDetails).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        )
      : [];
  const isFlagged = availability === "FLAGGED";
  const isOwner = currentUser?.id === listing.owner.id;
  const walletBilling = currentUser?.role === "USER" &&
    await memberWalletEnabled(currentUser.id) && await memberWalletEnabled(listing.owner.id);
  const price = (value: string) => walletBilling
    ? <T id="wallet.amount" values={{ amount: formatCredits(value) }} />
    : <Money value={value} />;
  const renterId = walletBilling && !isOwner && currentUser?.accountStatus === "ACTIVE" && listing.deposit?.gt(0)
    ? currentUser.id : null;
  const [ownerReviews, { scores, badges }] = await Promise.all([
    getOwnerReviewSummary(listing.owner.id),
    memberTrustDisplay(renterId ? [listing.owner.id, renterId] : [listing.owner.id]),
  ]);
  const ownerScore = scores.get(listing.owner.id)?.score ?? listing.owner.trustScore;
  const deposit = trustDeposit(listing.deposit, renterId ? scores.get(renterId)?.score : null);
  const canChat =
    !isOwner &&
    currentUser?.accountStatus === "ACTIVE" &&
    chatAvailable(currentUser.id) &&
    chatAvailable(listing.owner.id);
  const canEdit =
    isOwner && currentUser.accountStatus === "ACTIVE" && !listing.adminRestricted;

  const listingDetails = (
    <>
      <p className="listing-description whitespace-pre-line">
        {listing.description}
      </p>
      <div className="listing-specs">
        <dl>
          <div>
            <dt><T id="listing.condition" /></dt>
            <dd>{listing.condition}</dd>
          </div>
          {deposit?.gt(0) ? (
            <div>
              <dt><T id="listing.deposit" /></dt>
              <dd>
                {price(deposit.toString())}
                {listing.deposit && deposit.lt(listing.deposit) && (
                  <span className="ml-2 font-medium text-brand">
                    <T id="listing.trustDeposit" values={{ percent: DEPOSIT_DISCOUNT_PERCENT }} />
                  </span>
                )}
              </dd>
            </div>
          ) : null}
          {categoryDetails.map(([key, value]) => (
            <div key={key}>
              <dt className="capitalize"><DetailLabel value={key} /></dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <section aria-labelledby="pickup-stations-title">
          <h2 id="pickup-stations-title"><T id="listing.stations" /></h2>
          <ul>
            {listing.supportedStations.map(({ station }) => (
              <li key={station.id}>{station.name}</li>
            ))}
          </ul>
        </section>
      </div>
    </>
  );

  return (
    <HeritageSurface
      initialTheme={await readAppearance()}
      initialLocale={await readLocale()}
    >
      <DiscoveryRegion className="heritage-browse heritage-detail">
        <SiteHeader catalogue />
        <div className="frame listing-layout">
          <div className="listing-return">
            <Link href="/listings"><T id="listing.back" /></Link>
          </div>
          <div className="listing-headline">
            <div className="listing-meta">
              <p className="kicker"><CategoryLabel value={listing.category} /></p>
              <ListingStatusBadge status={availability} />
            </div>
            <h1 className="page-title">{listing.title}</h1>
          </div>
          <p className="listing-price">
            {price(listing.price.toString())}{" "}
            <span className="text-sm font-normal text-muted">
              <T id="listing.day" />
            </span>
          </p>
          <div className="listing-contact">
            <div className="listing-owner">
              <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-sm text-muted">
                  <T id="listing.owner" />
                </span>
                <Link
                  href={`/profile/${listing.owner.id}?role=owner`}
                  aria-describedby="listing-owner-stats"
                  className="inline-flex min-h-11 min-w-0 items-center font-semibold underline underline-offset-4 hover:text-brand"
                >
                  <bdi className="wrap-anywhere">{listing.owner.name}</bdi>
                </Link>
                <TrustBadge tier={badges.get(listing.owner.id)} />
              </p>
              {!isOwner && (
                <ListingReportButton listingId={listing.id} variant="detail" />
              )}
            </div>
            <div
              id="listing-owner-stats"
              className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted"
            >
              <span>
                {ownerScore === null ? (
                  <T id="listing.scorePending" />
                ) : (
                  <T id="listing.trustScore" values={{ score: ownerScore }} />
                )}
              </span>
              <span>
                {ownerReviews.rating === null ? (
                  <T id="listing.noReviews" />
                ) : (
                  <T
                    id="listing.ownerReviews"
                    values={{ count: ownerReviews.count, rating: ownerReviews.rating.toFixed(1) }}
                  />
                )}
              </span>
            </div>
            {canChat && (
              <div className="listing-chat">
                <div lang="en">
                  <StartConversation listingId={listing.id} userId={currentUser.id} />
                </div>
                <p className="text-xs text-muted"><T id="listing.chatHint" /></p>
              </div>
            )}
            {canEdit && (
              <Link className="action-primary mt-4" href={`/listings/${id}/edit`}>
                <T id="editor.edit" />
              </Link>
            )}
            {!isOwner && (
              <div className="mt-4 min-[761px]:hidden">
                <a href="#rental-options" className="action-primary w-full gap-3">
                  <T id="listing.options" />
                  <svg width="14" height="8" viewBox="0 0 14 8" fill="none" aria-hidden="true">
                    <path d="m1 1 6 6 6-6" stroke="currentColor" strokeWidth="1.5" />
                  </svg>
                </a>
              </div>
            )}
          </div>
          <article className="listing-media">
            <ListingPhotoGallery title={listing.title} photos={photos} />
            {videos.map((video) => (
              <ListingVideoPlayer key={video.id} src={video.url} />
            ))}

            {listingDetails}
          </article>

          <div id="rental-options" className="listing-options">
            {isOwner ? (
              <>
                {!canEdit && (
                  <p role="alert" className="rounded-xl bg-caution-surface p-4">
                    <T id="editor.editRestricted" />
                  </p>
                )}
                {isFlagged && (
                  <p className="rounded-xl bg-danger-surface p-4 text-danger">
                    <T id="listing.paused" />
                  </p>
                )}
              </>
            ) : currentUser &&
            currentUser.accountStatus === "ACTIVE" &&
            photos.length > 0 &&
            !listing.adminRestricted &&
            !isFlagged &&
            listing.status === "ACTIVE" ? (
              <div>
                <p className="mb-3 text-sm text-muted">
                  <T id="journey.transactionEnglish" />
                </p>
                <div lang="en">
                  <BookingForm
                    key={listing.id}
                    counters={await counterChoices(prisma, listing.supportedStations.map(s=>s.station.id))}
                    calendar={bookingCalendar(listing.bookings, new Date())}
                    rented={availability === "RENTED"}
                    walletBilling={walletBilling}
                    policy={resolveBookingPolicy(process.env)}
                    documentationPilot={agreementEnabled()}
                    listing={{
                      id: listing.id,
                      title: listing.title,
                      dailyPrice: listing.price.toString(),
                      supportedStations: listing.supportedStations,
                    }}
                  />
                </div>
              </div>
            ) : isFlagged ? (
              <div className="rounded-xl border border-rose-200 bg-danger-surface p-5 text-sm text-danger">
                <T id="listing.paused" />
              </div>
            ) : currentUser ? (
              <div className="rounded-xl border border-line bg-surface p-5 text-sm text-muted">
                <T id="listing.restricted" />
              </div>
            ) : (
              <div className="listing-login">
                <h2><T id="listing.login" /></h2>
                <p><T id="listing.loginNote" /></p>
                <div>
                  <Link href="/login" className="action-primary"><T id="nav.login" /></Link>
                  <Link href="/register" className="action-secondary"><T id="listing.register" /></Link>
                </div>
              </div>
            )}
          </div>
        </div>
      </DiscoveryRegion>
    </HeritageSurface>
  );
}
