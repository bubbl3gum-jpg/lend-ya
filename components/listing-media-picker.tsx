"use client";

import { useEffect, useRef } from "react";
import { useLocale } from "./i18n/locale";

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
  "action-secondary mt-2 min-h-11 cursor-pointer text-sm font-medium hover:bg-wash focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-action has-disabled:cursor-not-allowed has-disabled:opacity-60";

function FileRow({
  file,
  removeLabel,
  onRemove,
  disabled,
}: {
  file: File;
  removeLabel: string;
  onRemove: () => void;
  disabled: boolean;
}) {
  const { t } = useLocale();
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3 py-1 text-sm">
      <span className="min-w-0 break-all text-ink">{file.name}</span>
      <button
        type="button"
        disabled={disabled}
        onClick={onRemove}
        aria-label={removeLabel}
        className="min-h-11 shrink-0 font-medium text-ink underline underline-offset-2 hover:text-action disabled:opacity-60"
      >
        {t("editor.remove")}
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
  const { t } = useLocale();
  const photoInput = useRef<HTMLInputElement>(null);
  const count = savedPhotoCount + photos.length;
  const limitError =
    photos.length > 0 && count > 8 ? t("editor.photoLimit", { count }) : "";
  useEffect(() => {
    photoInput.current?.setCustomValidity(limitError);
  }, [limitError]);

  return (
    <div className="grid min-w-0 gap-4 md:grid-cols-2">
      <div className="min-w-0">
        <p className="text-sm font-medium text-ink">
          {t("editor.photos")}{" "}
          {requirePhoto && (
            <span className="text-danger">{t("editor.required")}</span>
          )}
        </p>
        <label className={chooseStyle}>
          {t("editor.choosePhotos")}
          <input
            ref={photoInput}
            type="file"
            className="sr-only"
            aria-label={t("editor.photos")}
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
        <p className="mt-1 text-xs text-muted">{t("editor.photoHelp")}</p>
        {photos.length > 0 && (
          <ul
            className="mt-2 divide-y divide-line"
            aria-label={t("editor.selectedPhotos")}
          >
            {photos.map((file, index) => (
              <li key={`${index}-${file.name}`}>
                <FileRow
                  file={file}
                  removeLabel={t("editor.removeSelectedPhoto", {
                    number: index + 1,
                    name: file.name,
                  })}
                  disabled={disabled}
                  onRemove={() =>
                    onPhotosChange(photos.filter((_, i) => i !== index))
                  }
                />
              </li>
            ))}
          </ul>
        )}
        {limitError && (
          <p role="alert" className="mt-1 text-sm text-danger">
            {limitError}
          </p>
        )}
      </div>
      <div className="min-w-0">
        <p className="text-sm font-medium text-ink">
          {t("listing.video")}{" "}
          <span className="font-normal text-muted">{t("editor.optional")}</span>
        </p>
        <label className={chooseStyle}>
          {t("editor.chooseVideo")}
          <input
            type="file"
            className="sr-only"
            aria-label={t("listing.video")}
            accept="video/mp4,video/webm"
            disabled={disabled || hasSavedVideo}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) onVideoChange(file);
            }}
          />
        </label>
        <p className="mt-1 text-xs text-muted">
          {t(hasSavedVideo ? "editor.replaceVideo" : "editor.videoHelp")}
        </p>
        {video && (
          <FileRow
            file={video}
            removeLabel={t("editor.removeSelectedVideo", { name: video.name })}
            disabled={disabled}
            onRemove={() => onVideoChange(null)}
          />
        )}
      </div>
    </div>
  );
}
