"use client";

import { useLocale } from "@/components/i18n/locale";
import { browseOrder } from "@/lib/marketplace/discovery-order";
import { formatNumber } from "@/lib/i18n/core";
import { categoryLabel } from "@/lib/i18n/listings";
import { useState, useSyncExternalStore } from "react";
import { ListingCard, type ListingCardData } from "@/components/listing-card";

// Match the existing preference controls: SSR is a non-interactive preview.
const subscribeReadiness = () => () => {};
const readyClient = () => true;
const readyServer = () => false;

type Props = {
  listings: ListingCardData[];
  priorityListingIds: number[];
  categories: string[];
  stations: string[];
  initialCategory?: string;
};

export function ListingsBrowser({
  listings,
  priorityListingIds,
  categories,
  stations,
  initialCategory = "ALL",
}: Props) {
  const { locale, t } = useLocale();
  const ready = useSyncExternalStore(subscribeReadiness, readyClient, readyServer);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState(initialCategory);
  const [status, setStatus] = useState("ALL");
  const [station, setStation] = useState("ALL");
  const normalizedQuery = query.trim().toLowerCase();
  const matches = listings.filter((listing) => {
    const matchesQuery =
      !normalizedQuery ||
      [
        listing.title,
        listing.description,
        listing.category,
        categoryLabel(locale, listing.category),
      ].some((value) => value.toLowerCase().includes(normalizedQuery));
    const matchesCategory = category === "ALL" || listing.category === category;
    const matchesStatus = status === "ALL" || listing.availability === status;
    const matchesStation =
      station === "ALL" || listing.pickupStations.includes(station);
    return matchesQuery && matchesCategory && matchesStatus && matchesStation;
  });
  const filtered = browseOrder(matches, priorityListingIds, normalizedQuery);

  return (
    <div className="browse-layout">
      <fieldset disabled={!ready} aria-busy={!ready} className="min-w-0">
        <legend className="sr-only">{t("browse.filters")}</legend>
      <div
        id="marketplace-filters"
        className="context-panel grid gap-4"
      >
        <label className="text-sm font-medium text-ink">
          {t("browse.search")}
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("browse.placeholder")}
            className="mt-1 w-full rounded-lg border border-line px-3 py-2"
          />
        </label>
        <label className="text-sm font-medium text-ink">
          {t("browse.category")}
          <select
            aria-label={t("browse.category")}
            value={category}
            onChange={(event) => setCategory(event.target.value)}
            className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2"
          >
            <option value="ALL">{t("browse.allCategories")}</option>
            {categories.map((entry) => (
              <option key={entry} value={entry}>
                {categoryLabel(locale, entry)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm font-medium text-ink">
          {t("browse.status")}
          <select
            aria-label={t("browse.status")}
            value={status}
            onChange={(event) => setStatus(event.target.value)}
            className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2"
          >
            <option value="ALL">{t("browse.allStatuses")}</option>
            <option value="AVAILABLE">{t("listing.available")}</option>
            <option value="RENTED">{t("listing.rented")}</option>
            <option value="FLAGGED">{t("listing.flagged")}</option>
          </select>
        </label>
        <label className="text-sm font-medium text-ink">
          {t("browse.station")}
          <select
            aria-label={t("browse.station")}
            value={station}
            onChange={(event) => setStation(event.target.value)}
            className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2"
          >
            <option value="ALL">{t("browse.allStations")}</option>
            {stations.map((entry) => (
              <option key={entry}>{entry}</option>
            ))}
          </select>
        </label>
      </div>

      </fieldset><section>
      {!ready ? <p className="mb-4 text-sm text-muted" role="status">{t("browse.preparing")}</p> : null}
      <p className="mb-4 text-sm text-muted" aria-live="polite">
        {t(filtered.length === 1 ? "browse.countOne" : "browse.countMany", {
          count: formatNumber(locale, filtered.length),
        })}
      </p>
      {filtered.length > 0 ? (
        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
          {filtered.map((listing) => (
            <ListingCard key={listing.id} listing={listing} />
          ))}
        </div>
      ) : (
        <p className="border-t border-line py-8 text-muted">
          {t("browse.empty")}
        </p>
      )}
    </section></div>
  );
}
