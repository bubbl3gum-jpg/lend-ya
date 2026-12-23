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
import { BookingForm } from "@/components/booking-form";
import { resolveBookingPolicy } from "@/lib/booking-policy";
import { ListingReportButton } from "@/components/listing-report-button";
import { ListingStatusBadge } from "@/components/listing-status-badge";
import { SiteHeader } from "@/components/site-header";
import { getCurrentUser } from "@/lib/auth";
import { parsePathId } from "@/lib/api-validation";
import { getListingAvailability } from "@/lib/listing-status";
import { deletedIds } from "@/lib/admin/deleted-records";
import { prisma } from "@/lib/prisma";
import { memberWalletEnabled } from "@/lib/wallet/service";
import { formatCredits } from "@/lib/wallet/types";
import { getOwnerReviewSummary } from "@/lib/trust-profile";
import { memberTrustScores } from "@/lib/trust/service";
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
              "HANDOFF_PENDING",
              "IN_USE",
              "RETURN_PENDING",
              "INSPECTION",
              "DISPUTED",
            ],
          },
        },
        select: { status: true },
      },
      reports: { where: { status: "OPEN" }, select: { id: true }, take: 1 },
    },
  });

  if (
    !listing ||
    ((listing.status !== "ACTIVE" ||
      listing.adminRestricted ||
      listing.owner.accountStatus !== "ACTIVE") &&
      listing.owner.id !== currentUser?.id) ||
    (listing.adminRestricted && (await deletedIds("LISTING", [id])).has(id))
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
  const [ownerReviews, scores] = await Promise.all([
    getOwnerReviewSummary(listing.owner.id),
    memberTrustScores(renterId ? [listing.owner.id, renterId] : [listing.owner.id]),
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
      <p className="mt-5 whitespace-pre-line text-ink">
        {listing.description}
      </p>

      <dl className="mt-6 grid gap-x-8 gap-y-4 border-y border-line py-5 text-sm sm:grid-cols-2">
        <div>
          <dt className="font-medium text-ink">
            <T id="listing.condition" />
          </dt>
          <dd className="mt-1 text-muted">{listing.condition}</dd>
        </div>
        {deposit?.gt(0) ? (
          <div>
            <dt className="font-medium text-ink">
              <T id="listing.deposit" />
            </dt>
            <dd className="mt-1 text-muted">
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
            <dt className="font-medium capitalize text-ink">
              <DetailLabel value={key} />
            </dt>
            <dd className="mt-1 text-muted">{value}</dd>
          </div>
        ))}
      </dl>

      <section className="mt-6" aria-labelledby="pickup-stations-title">
        <h2
          id="pickup-stations-title"
          className="text-base font-semibold text-ink"
        >
          <T id="listing.stations" />
        </h2>
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
          {listing.supportedStations.map(({ station }) => (
            <li key={station.id}>{station.name}</li>
          ))}
        </ul>
      </section>
    </>
  );

  return (
    <HeritageSurface
      initialTheme={await readAppearance()}
      initialLocale={await readLocale()}
    >
      <DiscoveryRegion className="heritage-browse heritage-detail">
        <SiteHeader catalogue />
        <div className="frame">
          <div className="mb-6">
            <Link
              href="/listings"
              className="text-sm font-medium text-muted"
            >
              <T id="listing.back" />
            </Link>
          </div>

          <div className="mb-4 flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase text-brand">
                <CategoryLabel value={listing.category} />
              </p>
              <h1 className="page-title mt-1">{listing.title}</h1>
            </div>
            <ListingStatusBadge status={availability} />
          </div>
          <p className="mt-3 text-2xl font-semibold text-ink">
            {price(listing.price.toString())}{" "}
            <span className="text-sm font-normal text-muted">
              <T id="listing.day" />
            </span>
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-y border-line py-3">
            <div className="min-w-0">
              <p className="flex items-center gap-3">
                <span className="text-sm text-muted">
                  <T id="listing.owner" />
                </span>
                <Link
                  href={`/profile/${listing.owner.id}?role=owner`}
                  aria-describedby="listing-owner-stats"
                  className="inline-flex min-h-11 min-w-0 items-center font-semibold text-brand underline underline-offset-4 hover:text-ink"
                >
                  <bdi className="wrap-anywhere">{listing.owner.name}</bdi>
                </Link>
              </p>
              <div
                id="listing-owner-stats"
                className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted"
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
            </div>
            {!isOwner && (
              <div className="flex min-w-0 max-w-full flex-wrap items-start gap-3">
                {canChat && (
                  <div className="min-w-0">
                    <div lang="en">
                      <StartConversation listingId={listing.id} userId={currentUser.id} />
                    </div>
                    <p className="text-xs text-muted">
                      <T id="listing.chatHint" />
                    </p>
                  </div>
                )}
                <ListingReportButton listingId={listing.id} variant="detail" />
              </div>
            )}
          </div>
          {canEdit && (
            <Link className="action-primary mt-4" href={`/listings/${id}/edit`}>
              <T id="editor.edit" />
            </Link>
          )}
          {!isOwner && (
            <div className="my-4 min-[761px]:hidden">
              <a href="#rental-options" className="action-primary">
                <T id="listing.options" />
              </a>
            </div>
          )}
          <div className="context-grid mt-5">
            <article className="min-w-0">
              <ListingPhotoGallery title={listing.title} photos={photos} />
              {videos.map((video) => (
                <ListingVideoPlayer key={video.id} src={video.url} />
              ))}

              {!isOwner && listingDetails}
            </article>

            <div id="rental-options" className="context-panel">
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
                  {listingDetails}
                </>
              ) : currentUser &&
              currentUser.accountStatus === "ACTIVE" &&
              photos.length > 0 &&
              !listing.adminRestricted &&
              !isFlagged &&
              listing.status === "ACTIVE" ? (
                <div>
                  <p className="mb-3 text-sm">
                    <T id="journey.transactionEnglish" />
                  </p>
                  <div lang="en">
                    <BookingForm
                      walletBilling={walletBilling}
                      policy={resolveBookingPolicy(process.env)}
                      documentationPilot={agreementEnabled()}
                      listing={{
                        id: listing.id,
                        title: listing.title,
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
                <div className="rounded-2xl border border-line bg-surface p-6 shadow-sm">
                  <h2 className="text-xl font-semibold text-ink">
                    <T id="listing.login" />
                  </h2>
                  <p className="mt-2 text-sm text-muted">
                    <T id="listing.loginNote" />
                  </p>
                  <div className="mt-4 space-y-3">
                    <Link
                      href="/login"
                      className="block rounded-xl bg-action px-4 py-3 text-center font-medium text-white"
                    >
                      <T id="nav.login" />
                    </Link>
                    <Link
                      href="/register"
                      className="block rounded-xl border border-line px-4 py-3 text-center font-medium text-ink"
                    >
                      <T id="listing.register" />
                    </Link>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </DiscoveryRegion>
    </HeritageSurface>
  );
}
