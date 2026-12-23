"use client";
import { useState } from "react";
import Link from "next/link";
import { CardPhoto } from "./card-photo";
import { InstallEntry } from "./install-entry";
import Image from "next/image";
import { DiscoveryLink } from "@/components/heritage/experience";
import { useLocale } from "@/components/i18n/locale";
import { categoryLabel } from "@/lib/i18n/listings";
import { formatMoney } from "@/lib/i18n/core";
export type HomeData = {
  categories: { category: string }[];
  category?: string;
  featured: boolean;
  listings: {
    id: number;
    title: string;
    category: string;
    price: string;
    media: { url: string }[];
  }[];
};
// Sample only the corners of a public, same-origin, wide listing cover.
// No saved image, extra request or background layer. Uncertain framing
// keeps the full product alongside the copy.
function allowsBackdrop(image: HTMLImageElement) {
  const ratio = image.naturalWidth / image.naturalHeight;
  if (ratio < 1.48 || ratio > 3.2 || image.naturalWidth < 800) return false;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 6;
  const context = canvas.getContext("2d");
  if (!context) return false;
  try {
    context.drawImage(image, 0, 0, 6, 6);
    const pixels = context.getImageData(0, 0, 6, 6).data;
    return [0, 5, 30, 35].filter((corner) => {
      const i = corner * 4;
      return pixels[i + 3] < 245 ||
        Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) > 218;
    }).length < 2;
  } catch {
    return false;
  }
}

function Opening({ feature }: { feature?: HomeData["listings"][number] }) {
  const { locale, t } = useLocale();
  const photo = feature?.media[0];
  const [layout, setLayout] = useState(photo ? "contained" : "empty");
  const question = t("home.headline");
  const emphasis = locale === "en" ? question.indexOf("like to borrow?") : -1;
  return (
    <section className="market-feature" data-framing={layout}>
      <div className="market-feature-copy">
        <h1 className="page-title">
          {emphasis < 0 ? question : (
            <>{question.slice(0, emphasis)}<em>{question.slice(emphasis)}</em></>
          )}
        </h1>
        <p>{t("home.stationCopy")}</p>
        <DiscoveryLink href="#records" className="action-primary">
          {t("home.explore")} <span aria-hidden="true">→</span>
        </DiscoveryLink>
      </div>
      {feature && photo && (
        <Link href={`/listings/${feature.id}`} className="market-feature-photo" aria-label={feature.title}>
          {layout !== "empty" && (
            <Image
              fill
              priority
              sizes="100vw"
              data-listing-cover="hero"
              src={photo.url}
              alt={feature.title}
              onLoad={(event) => setLayout(allowsBackdrop(event.currentTarget) ? "wide" : "contained")}
              onError={() => setLayout("empty")}
            />
          )}
          <span>{feature.title}</span>
        </Link>
      )}
    </section>
  );
}

export function MarketplaceHomeView({
  data,
  study,
}: {
  data: HomeData;
  study: boolean;
}) {
  const { locale, t } = useLocale();
  const feature = data.listings[0];
  return (
    <main id="catalogue-content" className="frame task-stack market-home">
      {study && <p className="kicker">{t("home.study")}</p>}
      <Opening key={feature?.media[0]?.url} feature={feature} />
      <section id="records">
        <div className="title-row">
          <h2 className="section-title">
            {data.category
              ? categoryLabel(locale, data.category)
              : t(data.featured ? "home.browseListings" : "home.recent")}
          </h2>
          <nav
            id="discovery"
            className="context-tabs"
            aria-label={t("browse.category")}
          >
            <Link href={study ? "/catalogue" : "/listings"} aria-current={data.category ? undefined : "true"}>
              {t("home.allCategories")}
            </Link>
            {data.categories.map(({ category }) => (
              <DiscoveryLink
                key={category}
                current={category === data.category}
                href={`${study ? "/catalogue" : "/listings"}?category=${encodeURIComponent(category)}${study ? "#records" : "#marketplace-filters"}`}
              >
                {categoryLabel(locale, category)}
              </DiscoveryLink>
            ))}
          </nav>
          <Link href="/listings">{t("home.browseAll")}</Link>
        </div>
        <div className="market-grid">
          {data.listings.map((item) => (
            <article key={item.id}>
              <Link href={`/listings/${item.id}`}>
                <div className="listing-image">
                  {item.media[0] ? (
                    <CardPhoto
                      key={item.media[0].url}
                      sizes="(max-width: 760px) 46vw, (max-width: 1040px) 30vw, 23vw"
                      src={item.media[0].url}
                      alt={item.title}
                    />
                  ) : (
                    <span className="text-muted">{t("listing.photo")}</span>
                  )}
                </div>
                <section>
                  <p className="kicker">
                    {categoryLabel(locale, item.category)}
                  </p>
                  <h3 className="my-1 text-xl font-semibold">{item.title}</h3>
                  <p>
                    {formatMoney(locale, item.price)}{" "}
                    <small>{t("home.day")}</small>
                  </p>
                </section>
              </Link>
            </article>
          ))}
        </div>
        {!feature && <p className="surface">{t("home.noListings")}</p>}
      </section>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <Link className="text-brand underline" href="/listings/new">
          {t("home.share")}
        </Link>
        <InstallEntry />
      </div>
    </main>
  );
}
