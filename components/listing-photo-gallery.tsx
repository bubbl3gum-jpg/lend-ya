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
      <div className="flex aspect-[4/3] items-center justify-center rounded-xl bg-slate-100 text-sm text-slate-500">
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
            className={`relative cursor-zoom-in overflow-hidden bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] ${index === 0 ? "col-span-4 aspect-[4/3] rounded-xl" : "aspect-square rounded-lg"}`}
            onClick={(event) => {
              opener.current = event.currentTarget;
              setSelected(index);
              dialog.current?.showModal();
            }}
          >
            {index === 0 ? (
              <Image
                src={photo.url}
                alt={title}
                fill
                sizes="(max-width: 1024px) 100vw, 60vw"
                className="object-cover"
                priority
              />
            ) : (
              <AdditionalPhoto src={photo.url} title={title} />
            )}
          </button>
        ))}
      </div>
      <dialog
        ref={dialog}
        aria-label={`${t("listing.photo")} · ${title}`}
        className="m-auto w-[96vw] max-w-6xl rounded-xl bg-[var(--sheet)] p-3 text-[var(--ink)] backdrop:bg-black/75"
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
        onClose={() => {
          setSelected(null);
          opener.current?.focus();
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
          <div className="relative h-[76dvh]">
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
