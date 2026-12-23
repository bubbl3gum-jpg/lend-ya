"use client";

import Image from "next/image";
import { useRef, useState } from "react";
import { AdditionalPhoto } from "@/components/i18n/discovery";
import { useLocale } from "@/components/i18n/locale";

export function ListingPhotoGallery({
  title,
  photos,
}: {
  title: string;
  photos: { id: number; url: string }[];
}) {
  const { t } = useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const enlarged = selected === null ? undefined : photos[selected];

  if (!photos.length) {
    return (
      <div className="listing-cover flex items-center justify-center bg-wash text-sm text-muted">
        {t("listing.noPhoto")}
      </div>
    );
  }

  return (
    <>
      <div className="grid grid-cols-4 gap-3">
        {photos.map((photo, index) => (
          <button
            key={photo.id}
            type="button"
            aria-haspopup="dialog"
            aria-label={t("listing.viewPhoto", {
              number: index + 1,
              total: photos.length,
              title,
            })}
            className={`relative cursor-zoom-in overflow-hidden bg-wash focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] ${index === 0 ? "listing-cover col-span-4" : "aspect-square rounded-xl"}`}
            onClick={(event) => {
              opener.current = event.currentTarget;
              setSelected(index);
              dialog.current?.showModal();
            }}
          >
            {index === 0 ? (
              <Image
                data-listing-cover="detail"
                src={photo.url}
                alt={title}
                fill
                sizes="(max-width: 760px) 100vw, 56vw"
                className="object-contain"
                priority
              />
            ) : (
              <AdditionalPhoto src={photo.url} title={title} />
            )}
            {index === 0 && (
              <span className="listing-expand" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                  <path d="M1 6V1h5m4 0h5v5m0 4v5h-5m-4 0H1v-5" stroke="currentColor" />
                </svg>
              </span>
            )}
          </button>
        ))}
      </div>
      <dialog
        ref={dialog}
        aria-label={`${t("listing.photo")} · ${title}`}
        className="m-auto w-[96vw] max-w-6xl rounded-xl bg-surface p-3 text-ink backdrop:bg-black/75"
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
        onClose={event => {
          const viewer = event.currentTarget;
          if (viewer.open) return;
          opener.current?.focus({ preventScroll: true });
          // Keep only this public image in place during the native close fade.
          // Never clear a new selection if the viewer is reopened immediately.
          const exit = viewer.getAnimations?.().find(animation =>
            "transitionProperty" in animation && animation.transitionProperty === "opacity"
          );
          if (!exit) setSelected(null);
          else {
            const release = () => {
              if (dialog.current === viewer && !viewer.open) setSelected(null);
            };
            void exit.finished.then(release, release);
          }
        }}
      >
        <div className="flex justify-end pb-2">
          <button
            type="button"
            className="catalogue-button"
            onClick={() => dialog.current?.close()}
          >
            {t("listing.closePhoto")}
          </button>
        </div>
        {enlarged && (
          <div key={enlarged.id} data-motion="replace" className="relative h-[76dvh] max-h-[calc(100dvh-7rem)]">
            <Image
              src={enlarged.url}
              alt={title}
              fill
              sizes="96vw"
              className="object-contain"
            />
          </div>
        )}
      </dialog>
    </>
  );
}
