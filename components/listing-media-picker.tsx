"use client";

import { useEffect, useRef } from "react";

type ListingMediaPickerProps = {
  photos: File[];
  onPhotosChange: (files: File[]) => void;
  video: File | null;
  onVideoChange: (file: File | null) => void;
  savedPhotoCount?: number;
  hasSavedVideo?: boolean;
  requirePhoto?: boolean;
  disabled?: boolean;
};

const chooseStyle =
  "mt-1 inline-flex cursor-pointer rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-emerald-600 has-disabled:cursor-not-allowed has-disabled:opacity-60";

function FileRow({
  file,
  label,
  onRemove,
  disabled,
}: {
  file: File;
  label: string;
  onRemove: () => void;
  disabled: boolean;
}) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3 py-1 text-sm">
      <span className="min-w-0 break-all text-slate-700">{file.name}</span>
      <button
        type="button"
        disabled={disabled}
        onClick={onRemove}
        aria-label={`Remove ${label}: ${file.name}`}
        className="shrink-0 font-medium text-slate-700 underline underline-offset-2 hover:text-slate-900 disabled:opacity-60"
      >
        Remove
      </button>
    </div>
  );
}

export function ListingMediaPicker({
  photos,
  onPhotosChange,
  video,
  onVideoChange,
  savedPhotoCount = 0,
  hasSavedVideo = false,
  requirePhoto = false,
  disabled = false,
}: ListingMediaPickerProps) {
  const photoInput = useRef<HTMLInputElement>(null);
  const count = savedPhotoCount + photos.length;
  const limitError = photos.length > 0 && count > 8
    ? `You have ${count} photos. Remove photos until 8 or fewer remain.`
    : "";
  useEffect(() => {
    photoInput.current?.setCustomValidity(limitError);
  }, [limitError]);

  return (
    <div className="grid min-w-0 gap-4 md:grid-cols-2">
      <div className="min-w-0">
        <p className="text-sm font-medium text-slate-700">
          Item photos {requirePhoto && <span className="text-rose-700">Required</span>}
        </p>
        <label className={chooseStyle}>
          Choose photos
          <input
            ref={photoInput}
            type="file"
            className="sr-only"
            aria-label="Item photos"
            accept="image/jpeg,image/png,image/webp"
            multiple
            required={requirePhoto && count === 0}
            disabled={disabled}
            onChange={(event) => {
              const selected = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = "";
              if (selected.length) onPhotosChange([...photos, ...selected]);
            }}
          />
        </label>
        <p className="mt-1 text-xs text-slate-500">JPEG, PNG, or WebP. Up to 8 photos, 10 MB each.</p>
        {photos.length > 0 && (
          <ul className="mt-2 divide-y divide-slate-200" aria-label="Selected photos">
            {photos.map((file, index) => (
              <li key={`${index}-${file.name}`}>
                <FileRow
                  file={file}
                  label={`photo ${index + 1}`}
                  disabled={disabled}
                  onRemove={() => onPhotosChange(photos.filter((_, i) => i !== index))}
                />
              </li>
            ))}
          </ul>
        )}
        {limitError && <p role="alert" className="mt-1 text-sm text-rose-700">{limitError}</p>}
      </div>
      <div className="min-w-0">
        <p className="text-sm font-medium text-slate-700">
          Item video <span className="font-normal text-slate-500">Optional</span>
        </p>
        <label className={chooseStyle}>
          Choose video
          <input
            type="file"
            className="sr-only"
            aria-label="Item video"
            accept="video/mp4,video/webm"
            disabled={disabled || hasSavedVideo}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) onVideoChange(file);
            }}
          />
        </label>
        <p className="mt-1 text-xs text-slate-500">
          {hasSavedVideo ? "Remove the saved video to choose a replacement." : "MP4 or WebM, up to 30 MB."}
        </p>
        {video && (
          <FileRow file={video} label="video" disabled={disabled} onRemove={() => onVideoChange(null)} />
        )}
      </div>
    </div>
  );
}
