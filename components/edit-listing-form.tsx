"use client";
import Image from "next/image";
import { ListingMediaPicker } from "./listing-media-picker";
import { MRTStationSelector } from "./mrt/MRTStationSelector";
import type { DatabaseStation } from "@/lib/mrt/network";
import { useState } from "react";
import { useLocale } from "./i18n/locale";
import {
  categoryLabel,
  detailLabel,
  listingMediaError,
} from "@/lib/i18n/listings";
import { useRouter } from "next/navigation";
import { listingCategories, categoryDetailFields } from "@/lib/listing-options";
type Editable = {
  id: number;
  title: string;
  description: string;
  condition: string;
  price: string;
  deposit: string;
  status: string;
  category: string;
  categoryDetails: unknown;
  stationIds: number[];
  media: {
    id: number;
    kind: "PHOTO" | "VIDEO";
    url: string;
    mimeType: string;
  }[];
};
export function EditListingForm({
  listing,
  stations,
}: {
  listing: Editable;
  stations: DatabaseStation[];
}) {
  const { locale, t } = useLocale();
  const [stationIds, setStationIds] = useState(listing.stationIds);
  const [removeMediaIds, setRemoveMediaIds] = useState<number[]>([]);
  const [photos, setPhotos] = useState<File[]>([]);
  const [video, setVideo] = useState<File | null>(null);
  const savedPhotoIds = listing.media
    .filter((media) => media.kind === "PHOTO")
    .map((media) => media.id);
  const retainedMedia = listing.media.filter(
    (media) => !removeMediaIds.includes(media.id),
  );
  const savedPhotoCount = retainedMedia.filter(
    (media) => media.kind === "PHOTO",
  ).length;
  const router = useRouter(),
    [category, setCategory] = useState(listing.category),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const supportedCategory = listingCategories.find(
    (value) => value === category,
  );
  const detailFields = supportedCategory
    ? categoryDetailFields[supportedCategory]
    : [];
  const options = listingCategories.some((value) => value === listing.category)
    ? listingCategories
    : [listing.category, ...listingCategories];
  const details =
    listing.categoryDetails && typeof listing.categoryDetails === "object"
      ? (listing.categoryDetails as Record<string, string>)
      : {};
  return (
    <form
      lang={locale}
      className="task-panel grid min-w-0 gap-5"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        const values = new FormData(e.currentTarget);
        const categoryDetails = Object.fromEntries(
          detailFields.map((f) => [f.key, values.get(`detail_${f.key}`)]),
        );
        try {
          const fields = {
            title: values.get("title"),
            description: values.get("description"),
            condition: values.get("condition"),
            price: Number(values.get("price")),
            deposit:
              values.get("deposit") === ""
                ? null
                : Number(values.get("deposit")),
            status: values.get("status"),
            // Keep historical categories and their details until the owner explicitly recategorizes.
            category: supportedCategory,
            categoryDetails: supportedCategory ? categoryDetails : undefined,
            stationIds,
          };
          if (
            fields.status === "ACTIVE" &&
            !savedPhotoCount &&
            !photos.length
          ) {
            throw new Error(t("editor.keepPhoto"));
          }
          let body: string | FormData;
          if (photos.length || video) {
            body = new FormData();
            body.set("listing", JSON.stringify(fields));
            body.set("removeMediaIds", JSON.stringify(removeMediaIds));
            for (const photo of photos) body.append("photos", photo);
            if (video) body.set("video", video);
          } else {
            body = JSON.stringify({ ...fields, removeMediaIds });
          }
          const response = await fetch(`/api/listings/${listing.id}`, {
            method: "PATCH",
            headers:
              typeof body === "string"
                ? { "Content-Type": "application/json" }
                : undefined,
            body,
          });
          if (!response.ok) {
            const result = await response.json();
            throw new Error(result.error || t("editor.saveFailed"));
          }
          router.push(`/listings/${listing.id}`);
          router.refresh();
        } catch (error) {
          setError(
            error instanceof Error ? error.message : t("editor.saveFailed"),
          );
        } finally {
          setBusy(false);
        }
      }}
    >
      <fieldset className="grid gap-5 md:grid-cols-2">
        <legend className="section-title mb-4">{t("editor.details")}</legend>
        {(
          ["title", "description", "condition", "price", "deposit"] as const
        ).map((field) => (
          <label
            key={field}
            className={
              "grid min-w-0 gap-1 text-sm font-medium" +
              (field === "title" ||
              field === "description" ||
              field === "condition"
                ? " md:col-span-2"
                : "")
            }
          >
            {t(
              field === "condition" || field === "deposit"
                ? `listing.${field}`
                : `editor.${field}`,
            )}
            {field === "description" ? (
              <textarea
                name={field}
                defaultValue={listing[field]}
                required
                maxLength={5000}
                className="min-w-0 rounded-lg border border-line px-3 py-2"
              />
            ) : (
              <input
                name={field}
                defaultValue={listing[field]}
                required={field !== "deposit"}
                type={
                  field === "price" || field === "deposit" ? "number" : "text"
                }
                min={field === "price" ? "0.01" : "0"}
                step="0.01"
                maxLength={200}
                className="min-w-0 rounded-lg border border-line px-3 py-2"
              />
            )}
          </label>
        ))}
        <label className="grid min-w-0 gap-1">
          {t("browse.category")}
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="min-w-0 rounded-lg border border-line px-3 py-2"
          >
            {options.map((c) => (
              <option key={c} value={c}>
                {categoryLabel(locale, c)}
              </option>
            ))}
          </select>
        </label>
        {detailFields.map((field) => (
          <label key={`${category}-${field.key}`} className="grid gap-1">
            {locale === "en" ? field.label : detailLabel(locale, field.key)}
            <input
              name={`detail_${field.key}`}
              defaultValue={
                category === listing.category ? (details[field.key] ?? "") : ""
              }
              maxLength={180}
              className="min-w-0 rounded-lg border border-line px-3 py-2"
            />
          </label>
        ))}
      </fieldset>
      <fieldset className="grid gap-4">
        <legend className="section-title mb-4">{t("editor.media")}</legend>
        {retainedMedia.length > 0 && (
          <section aria-labelledby="saved-listing-media">
            <h2 id="saved-listing-media" className="mb-2 font-medium">
              {t("editor.savedMedia")}
            </h2>
            <ul className="grid gap-3 sm:grid-cols-2">
              {retainedMedia.map((media) => {
                const number = savedPhotoIds.indexOf(media.id) + 1;
                const label =
                  media.kind === "PHOTO"
                    ? t("editor.photoNumber", { number })
                    : t("editor.video");
                return (
                  <li
                    key={media.id}
                    className="min-w-0 rounded-lg border border-line p-2"
                  >
                    {media.kind === "PHOTO" ? (
                      <Image
                        src={media.url}
                        alt={`${listing.title} — ${label}`}
                        width={260}
                        height={150}
                        className="h-28 w-full rounded bg-wash object-contain"
                      />
                    ) : (
                      <video
                        controls
                        preload="metadata"
                        className="h-28 w-full rounded bg-wash"
                      >
                        <source src={media.url} type={media.mimeType} />
                      </video>
                    )}
                    <div className="mt-2 flex items-center justify-between gap-2 text-sm">
                      <span>{label}</span>
                      <button
                        type="button"
                        aria-label={
                          media.kind === "PHOTO"
                            ? t("editor.removeSavedPhoto", { number })
                            : t("editor.removeSavedVideo")
                        }
                        disabled={busy}
                        className="min-h-11 rounded px-2 py-1 text-danger underline underline-offset-2 disabled:opacity-60"
                        onClick={() =>
                          setRemoveMediaIds((ids) => [...ids, media.id])
                        }
                      >
                        {t("editor.remove")}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        <ListingMediaPicker
          photos={photos}
          onPhotosChange={setPhotos}
          video={video}
          onVideoChange={setVideo}
          savedPhotoCount={savedPhotoCount}
          hasSavedVideo={retainedMedia.some((media) => media.kind === "VIDEO")}
          disabled={busy}
        />
      </fieldset>
      {locale === "zh-TW" && (
        <p className="text-sm text-muted">{t("editor.stationLanguage")}</p>
      )}
      <div lang="en">
        <MRTStationSelector
          mode="owner"
          stations={stations}
          selectedIds={stationIds}
          onChange={setStationIds}
        />
      </div>
      <label>
        {t("browse.status")}
        <select
          name="status"
          defaultValue={listing.status}
          className="ml-2 rounded border p-2"
        >
          <option value="ACTIVE">{t("editor.active")}</option>
          <option value="INACTIVE">{t("editor.inactive")}</option>
        </select>
      </label>
      {error ? (
        <p role="alert" className="text-danger">
          {listingMediaError(locale, error)}
        </p>
      ) : null}
      <button disabled={busy} data-motion={busy ? "progress" : undefined} className="action-primary justify-self-start">
        {t(busy ? "form.saving" : "editor.save")}
      </button>
    </form>
  );
}
