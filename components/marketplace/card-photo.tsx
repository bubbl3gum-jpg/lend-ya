"use client";

import { useState } from "react";
import Image from "next/image";
import { useLocale } from "@/components/i18n/locale";

export function CardPhoto({ src, alt, sizes }: { src: string; alt: string; sizes: string }) {
  const { t } = useLocale();
  const [missing, setMissing] = useState(false);
  return (
    <>
      <Image
        fill
        data-listing-cover="card"
        className="object-cover"
        hidden={missing}
        src={src}
        alt={alt}
        sizes={sizes}
        onError={() => setMissing(true)}
      />
      {missing && (
        <span className="absolute inset-0 grid place-items-center text-sm text-muted">
          {t("listing.noPhoto")}
        </span>
      )}
    </>
  );
}
