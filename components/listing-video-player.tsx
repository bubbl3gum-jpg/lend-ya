"use client";

import { useCallback, useState } from "react";
import { useLocale } from "@/components/i18n/locale";

export function ListingVideoPlayer({ src }: { src: string }) {
  const { t } = useLocale();
  const [failed, setFailed] = useState(false);
  // Metadata loading may already have failed before hydration attaches handlers.
  const checkInitialError = useCallback((video: HTMLVideoElement | null) => {
    if (video?.error) setFailed(true);
  }, []);

  return (
    <>
      <video
        ref={checkInitialError}
        src={src}
        controls
        playsInline
        preload="metadata"
        aria-label={t("listing.video")}
        className="mt-4 aspect-video w-full rounded-xl bg-black"
        onError={(event) => setFailed(Boolean(event.currentTarget.error))}
        onCanPlay={() => setFailed(false)}
      />
      {failed && (
        <p role="status" className="mt-2 text-sm">
          {t("listing.videoPlaybackFailed")}{" "}
          <a href={src} download className="font-medium underline underline-offset-2">
            {t("listing.downloadVideo")}
          </a>
        </p>
      )}
    </>
  );
}
