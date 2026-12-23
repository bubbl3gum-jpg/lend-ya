"use client";
import { useLocale } from "@/components/i18n/locale";
import type { MessageId } from "@/lib/i18n/catalogues";
import type { ListingAvailability } from "@/lib/listing-status";

const badgeStyle: Record<
  ListingAvailability,
  { label: MessageId; className: string }
> = {
  AVAILABLE: {
    label: "listing.available",
    className: "bg-wash text-brand",
  },
  RENTED: { label: "listing.rented", className: "bg-caution-surface text-caution" },
  FLAGGED: { label: "listing.flagged", className: "bg-danger-surface text-danger" },
};

export function ListingStatusBadge({
  status,
}: {
  status: ListingAvailability;
}) {
  const { t } = useLocale();
  const badge = badgeStyle[status];
  return (
    <span
      className={`inline-flex shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ${badge.className}`}
    >
      {t(badge.label)}
    </span>
  );
}
