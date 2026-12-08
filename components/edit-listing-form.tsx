"use client";
import Image from "next/image";
import { ListingMediaPicker } from "./listing-media-picker";
import { MRTStationSelector } from "./mrt/MRTStationSelector";
import type { DatabaseStation } from "@/lib/mrt/network";
import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  listingCategories,
  categoryDetailFields,
  type ListingCategory,
} from "@/lib/listing-options";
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
  media: { id: number; kind: "PHOTO" | "VIDEO"; url: string; mimeType: string }[];
};
export function EditListingForm({
  listing,
  stations,
}: {
  listing: Editable;
  stations: DatabaseStation[];
}) {
  const [stationIds, setStationIds] = useState(listing.stationIds);
  const [removeMediaIds, setRemoveMediaIds] = useState<number[]>([]);
  const [photos, setPhotos] = useState<File[]>([]);
  const [video, setVideo] = useState<File | null>(null);
  const savedPhotoIds = listing.media
    .filter((media) => media.kind === "PHOTO")
    .map((media) => media.id);
  const retainedMedia = listing.media.filter((media) => !removeMediaIds.includes(media.id));
  const savedPhotoCount = retainedMedia.filter((media) => media.kind === "PHOTO").length;
  const router = useRouter(),
    [category, setCategory] = useState(listing.category as ListingCategory),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const details =
    listing.categoryDetails && typeof listing.categoryDetails === "object"
      ? (listing.categoryDetails as Record<string, string>)
      : {};
  return (
    <form
      className="grid min-w-0 gap-4 rounded-xl bg-white p-6"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        const values = new FormData(e.currentTarget);
        const categoryDetails = Object.fromEntries(
          (categoryDetailFields[category] ?? []).map((f) => [
            f.key,
            values.get(`detail_${f.key}`),
          ]),
        );
        try {
          const fields = {
            title: values.get("title"),
            description: values.get("description"),
            condition: values.get("condition"),
            price: Number(values.get("price")),
            deposit: values.get("deposit") === "" ? null : Number(values.get("deposit")),
            status: values.get("status"),
            category,
            categoryDetails,
            stationIds,
          };
          if (removeMediaIds.length && fields.status === "ACTIVE" && !savedPhotoCount && !photos.length) {
            throw new Error("Keep at least one item photo on an active listing.");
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
            headers: typeof body === "string" ? { "Content-Type": "application/json" } : undefined,
            body,
          });
          if (!response.ok) {
            const result = await response.json();
            throw new Error(result.error || "Unable to save listing.");
          }
          router.push(`/listings/${listing.id}`);
          router.refresh();
        } catch (error) {
          setError(error instanceof Error ? error.message : "Unable to save.");
        } finally {
          setBusy(false);
        }
      }}
    >
      {(["title", "description", "condition", "price", "deposit"] as const).map(
        (field) => (
          <label key={field} className="grid min-w-0 gap-1 capitalize">
            {field}
            {field === "description" ? (
              <textarea
                name={field}
                defaultValue={listing[field]}
                required
                maxLength={5000}
                className="min-w-0 rounded border p-2"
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
                className="min-w-0 rounded border p-2"
              />
            )}
          </label>
        ),
      )}
      <label className="grid min-w-0 gap-1">
        Category
        <select
          value={category}
          onChange={(e) => setCategory(e.target.value as ListingCategory)}
          className="min-w-0 rounded border p-2"
        >
          {listingCategories.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      {(categoryDetailFields[category] ?? []).map((field) => (
        <label key={`${category}-${field.key}`} className="grid gap-1">
          {field.label}
          <input
            name={`detail_${field.key}`}
            defaultValue={
              category === listing.category ? (details[field.key] ?? "") : ""
            }
            maxLength={180}
            className="min-w-0 rounded border p-2"
          />
        </label>
      ))}
      {retainedMedia.length > 0 && (
        <section aria-label="Saved listing media">
          <h2 className="mb-2 font-medium">Saved photos and video</h2>
          <ul className="grid gap-3 sm:grid-cols-2">
            {retainedMedia.map((media) => {
              const label = media.kind === "PHOTO"
                ? `Photo ${savedPhotoIds.indexOf(media.id) + 1}`
                : "Video";
              return (
                <li key={media.id} className="min-w-0 rounded-lg border border-slate-200 p-2">
                  {media.kind === "PHOTO" ? (
                    <Image
                      src={media.url}
                      alt={`${listing.title} — ${label}`}
                      width={260}
                      height={150}
                      className="h-28 w-full rounded bg-slate-50 object-contain"
                    />
                  ) : (
                    <video controls preload="metadata" className="h-28 w-full rounded bg-slate-50">
                      <source src={media.url} type={media.mimeType} />
                    </video>
                  )}
                  <div className="mt-2 flex items-center justify-between gap-2 text-sm">
                    <span>{label}</span>
                    <button
                      type="button"
                      aria-label={`Remove saved ${label.toLowerCase()}`}
                      disabled={busy}
                      className="rounded px-2 py-1 text-rose-700 underline underline-offset-2 disabled:opacity-60"
                      onClick={() => setRemoveMediaIds((ids) => [...ids, media.id])}
                    >
                      Remove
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
      <MRTStationSelector
        mode="owner"
        stations={stations}
        selectedIds={stationIds}
        onChange={setStationIds}
      />
      <label>
        Status
        <select
          name="status"
          defaultValue={listing.status}
          className="ml-2 rounded border p-2"
        >
          <option>ACTIVE</option>
          <option>INACTIVE</option>
        </select>
      </label>
      {error ? (
        <p role="alert" className="text-rose-700">
          {error}
        </p>
      ) : null}
      <button disabled={busy} className="rounded bg-emerald-700 p-3 text-white">
        {busy ? "Saving…" : "Save listing"}
      </button>
    </form>
  );
}
