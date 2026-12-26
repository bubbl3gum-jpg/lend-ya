"use client";
import { TrustBadge } from "@/components/trust-badge";
import type { TrustTier } from "@/lib/trust/badge";
import { useLocale } from "@/components/i18n/locale";
import { formatMoney } from "@/lib/i18n/core";
import { categoryLabel } from "@/lib/i18n/listings";
import { DiscoveryPending } from "@/components/i18n/discovery";
import { CardPhoto } from "./marketplace/card-photo";
import Link from "next/link";
import { ListingReportButton } from "@/components/listing-report-button";
import { ListingStatusBadge } from "@/components/listing-status-badge";
import type { ListingAvailability } from "@/lib/listing-status";

export type ListingCardData = {
  id: number;
  title: string;
  owner: { id: number; name: string; badge?: TrustTier };
  description: string;
  category: string;
  condition: string;
  price: string;
  availability: ListingAvailability;
  pickupStations: string[];
  photoUrl: string | null;
};

export function ListingCard({
  listing,
  compact = false,
  onOpen,
}: {
  listing: ListingCardData;
  compact?: boolean;
  onOpen?: () => void;
}) {
  const { locale, t } = useLocale();
  return (
    <article className="discovery-card overflow-hidden rounded-xl border border-line bg-surface shadow-sm transition hover:border-line">
      <Link
        href={`/listings/${listing.id}`}
        prefetch={false}
        onNavigate={onOpen}
        className="block focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
      >
        <DiscoveryPending />
        <div
          className={`relative overflow-hidden bg-wash ${compact ? "aspect-[16/9]" : "aspect-[4/3]"}`}
        >
          {listing.photoUrl ? (
            <CardPhoto
              key={listing.photoUrl}
              src={listing.photoUrl}
              alt={listing.title}
              sizes={
                compact
                  ? "(max-width: 768px) 100vw, 40vw"
                  : "(max-width: 768px) 100vw, 33vw"
              }
            />
          ) : (
            <div className="flex h-full items-center justify-center bg-wash text-sm font-medium text-muted">
              {t("listing.photo")}
            </div>
          )}
        </div>
        <div className="p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase text-brand">
                {categoryLabel(locale, listing.category)}
              </p>
              <h2 className="mt-1 line-clamp-2 text-lg font-semibold text-ink">
                {listing.title}
              </h2>
            </div>
            <ListingStatusBadge status={listing.availability} />
          </div>
          <p className="mt-2 line-clamp-2 text-sm text-muted">
            {listing.description}
          </p>
          <div className="mt-3 flex items-baseline gap-1">
            <span className="text-lg font-semibold text-ink">
              {formatMoney(locale, listing.price)}
            </span>
            <span className="text-sm text-muted">{t("listing.day")}</span>
          </div>
          {!compact ? (
            <p className="mt-2 text-xs text-muted">{listing.condition}</p>
          ) : null}
          {listing.pickupStations.length > 0 ? (
            <p className="mt-2 line-clamp-1 text-xs text-muted">
              {t("listing.pickup", {
                stations: listing.pickupStations.join(", "),
              })}
            </p>
          ) : null}
        </div>
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-x-4 px-4 pb-3 text-sm">
        <span className="min-w-0 text-muted">
          {t("listing.owner")}{" "}
          <Link
            className="font-medium text-brand underline hover:text-ink"
            href={`/profile/${listing.owner.id}?role=owner`}
            prefetch={false}
          >
            <bdi className="wrap-anywhere">{listing.owner.name}</bdi>
          </Link>
          <TrustBadge tier={listing.owner.badge} />
        </span>
        <ListingReportButton listingId={listing.id} />
      </div>
    </article>
  );
}
