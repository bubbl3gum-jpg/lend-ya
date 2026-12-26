"use client";

import { useLocale } from "@/components/i18n/locale";
import type { TrustTier } from "@/lib/trust/badge";
import { TRUST_BENEFIT_SCORE } from "@/lib/trust/policy";

export function TrustBadge({
  tier,
  zh,
}: {
  tier?: TrustTier | null;
  zh?: boolean;
}) {
  const { locale } = useLocale();
  if (!tier) return null;
  const chinese = zh ?? locale === "zh-TW";
  const champion = tier === "champion";
  const range = champion ? "100" : TRUST_BENEFIT_SCORE + "–99";
  const label = champion
    ? chinese
      ? "信任之星"
      : "Trust Champion"
    : chinese
      ? "值得信賴"
      : "Trusted";
  return (
    <span
      className="trust-badge"
      data-tier={tier}
      lang={chinese ? "zh-TW" : "en"}
      title={chinese ? "信任分數 " + range + " 分" : "Trust score " + range}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 20 20"
        fill="currentColor"
        aria-hidden="true"
      >
        {champion ? (
          <path d="M2.8 14 1 5.3l5.4 3.1L10 2l3.6 6.4L19 5.3 17.2 14zM3 15.6h14v2H3z" />
        ) : (
          <path
            fillRule="evenodd"
            d="M10 1 18 4v5c0 4.9-4 8.2-8 10-4-1.8-8-5.1-8-10V4zM8.4 13.8 15 7.2 13.6 5.8l-5.2 5.2-2.1-2.1-1.4 1.4z"
          />
        )}
      </svg>
      {label}
    </span>
  );
}
