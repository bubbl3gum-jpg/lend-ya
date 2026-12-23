"use client";

import { useState } from "react";
import { useLocale } from "./i18n/locale";
import {
  categoryLabel,
  detailLabel,
  listingMediaError,
} from "@/lib/i18n/listings";
import { useRouter } from "next/navigation";
import {
  categoryDetailFields,
  listingCategories,
  type ListingCategory,
} from "@/lib/listing-options";

import { ListingMediaPicker } from "./listing-media-picker";
import { MRTStationSelector } from "./mrt/MRTStationSelector";
import type { DatabaseStation as Station } from "@/lib/mrt/network";

type CreateListingFormProps = {
  stations: Station[];
};

export function CreateListingForm({ stations }: CreateListingFormProps) {
  const router = useRouter();
  const { locale, t } = useLocale();
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<ListingCategory>(
    listingCategories[0],
  );
  const [description, setDescription] = useState("");
  const [condition, setCondition] = useState("");
  const [price, setPrice] = useState("150.00");
  const [deposit, setDeposit] = useState("500.00");
  const [selectedStations, setSelectedStations] = useState<number[]>([]);
  const [categoryDetails, setCategoryDetails] = useState<
    Record<string, string>
  >({});
  const [photos, setPhotos] = useState<File[]>([]);
  const [video, setVideo] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setLoading(true);

    try {
      if (photos.length === 0) {
        throw new Error(t("editor.photoNeeded"));
      }
      if (selectedStations.length === 0) {
        throw new Error(t("editor.stationNeeded"));
      }

      const payload = new FormData();
      payload.set("title", title);
      payload.set("description", description);
      payload.set("category", category);
      payload.set("condition", condition);
      payload.set("price", price);
      payload.set("deposit", deposit);
      payload.set("stationIds", JSON.stringify(selectedStations));
      for (const field of categoryDetailFields[category]) {
        payload.set(`detail_${field.key}`, categoryDetails[field.key] ?? "");
      }
      photos.forEach((photo) => payload.append("photos", photo));
      if (video) payload.set("video", video);

      const response = await fetch("/api/listings", {
        method: "POST",
        body: payload,
      });

      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.error || t("editor.createFailed"));
      }

      router.push(`/listings/${result.listing.id}`);
      router.refresh();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : t("editor.createFailed");
      setError(message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      lang={locale}
      className="task-panel grid gap-6"
    >
      <fieldset className="grid gap-5 md:grid-cols-2">
        <legend className="section-title mb-4">{t("editor.details")}</legend>
        <label className="block text-sm font-medium text-ink md:col-span-2">
          {t("editor.title")}
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            className="mt-1 w-full rounded-xl border border-line px-3 py-2 focus:border-action"
            required
          />
        </label>

        <label className="block text-sm font-medium text-ink">
          {t("browse.category")}
          <select
            value={category}
            onChange={(event) => {
              setCategory(event.target.value as ListingCategory);
              setCategoryDetails({});
            }}
            className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 focus:border-action"
          >
            {listingCategories.map((entry) => (
              <option key={entry} value={entry}>
                {categoryLabel(locale, entry)}
              </option>
            ))}
          </select>
        </label>

        <label className="block text-sm font-medium text-ink md:col-span-2">
          {t("listing.condition")}
          <input
            value={condition}
            onChange={(event) => setCondition(event.target.value)}
            className="mt-1 w-full rounded-lg border border-line px-3 py-2 focus:border-action"
            required
          />
        </label>

        <div className="md:col-span-2 text-sm">
          <label
            htmlFor="listing-description"
            className="block font-medium text-ink"
          >
            {t("editor.description")}
          </label>
          <textarea
            id="listing-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            rows={5}
            aria-describedby="listing-description-help"
            className="mt-1 w-full rounded-lg border border-line px-3 py-2 focus:border-action"
            required
          />
          <span
            id="listing-description-help"
            className="mt-1 block text-xs font-normal text-muted"
          >
            {t("editor.descriptionHint")}
          </span>
        </div>
      </fieldset>

      <fieldset className="grid gap-5 md:grid-cols-2">
        <legend className="section-title mb-4">{t("editor.terms")}</legend>
        <label className="block text-sm font-medium text-ink">
          {t("editor.price")}
          <input
            type="number"
            min="0.01"
            step="0.01"
            value={price}
            onChange={(event) => setPrice(event.target.value)}
            className="mt-1 w-full rounded-lg border border-line px-3 py-2 focus:border-action"
            required
          />
        </label>

        <label className="block text-sm font-medium text-ink">
          {t("listing.deposit")}
          <input
            type="number"
            min="0"
            step="0.01"
            value={deposit}
            onChange={(event) => setDeposit(event.target.value)}
            className="mt-1 w-full rounded-lg border border-line px-3 py-2 focus:border-action"
          />
        </label>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        {categoryDetailFields[category].map((field) => (
          <label key={field.key} className="block text-sm font-medium text-ink">
            {locale === "en" ? field.label : detailLabel(locale, field.key)}
            <input
              value={categoryDetails[field.key] ?? ""}
              onChange={(event) =>
                setCategoryDetails((current) => ({
                  ...current,
                  [field.key]: event.target.value,
                }))
              }
              maxLength={180}
              placeholder={locale === "en" ? field.placeholder : undefined}
              className="mt-1 w-full rounded-lg border border-line px-3 py-2"
            />
          </label>
        ))}
      </div>

      <fieldset className="grid gap-4">
        <legend className="section-title mb-4">{t("editor.media")}</legend>
        <ListingMediaPicker
          photos={photos}
          onPhotosChange={setPhotos}
          video={video}
          onVideoChange={setVideo}
          requirePhoto
          disabled={loading}
        />
      </fieldset>

      {locale === "zh-TW" && (
        <p className="text-sm text-muted">{t("editor.stationLanguage")}</p>
      )}
      <div lang="en">
        <MRTStationSelector
          mode="owner"
          stations={stations}
          selectedIds={selectedStations}
          onChange={setSelectedStations}
        />
      </div>

      {error ? (
        <p role="alert" className="text-sm text-danger">
          {listingMediaError(locale, error)}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={loading} data-motion={loading ? "progress" : undefined} className="action-primary">
          {t(loading ? "editor.publishing" : "editor.publish")}
        </button>
        <button
          type="button"
          disabled={loading}
          onClick={() => router.replace("/listings")}
          className="action-secondary"
        >
          {t("editor.cancel")}
        </button>
      </div>
    </form>
  );
}
