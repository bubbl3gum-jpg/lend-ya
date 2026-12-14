"use client";
import Link from "next/link";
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
    <main id="catalogue-content" className="frame task-stack">
      {study && <p className="kicker">{t("home.study")}</p>}
      <section className="market-feature">
        <div className="market-feature-copy">
          <h1 className="page-title">{t("home.headline")}</h1>
          <p className="max-w-sm text-muted">{t("home.stationCopy")}</p>
          <DiscoveryLink href="#records" className="action-primary">
            {t("home.explore")} <span aria-hidden="true">→</span>
          </DiscoveryLink>
        </div>
        {feature?.media[0] && (
          <Link
            href={`/listings/${feature.id}`}
            className="market-feature-photo"
          >
            <Image
              fill
              priority
              sizes="(max-width:760px) 95vw, 45vw"
              src={feature.media[0].url}
              alt={feature.title}
            />
            <span className="absolute bottom-4 left-4 rounded-full bg-surface px-4 py-2 text-sm">
              {feature.title}
            </span>
          </Link>
        )}
      </section>
      <nav
        id="discovery"
        className="context-tabs"
        aria-label={t("browse.category")}
      >
        <Link href={study ? "/catalogue" : "/listings"}>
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
      <section id="records">
        <div className="title-row">
          <h2 className="section-title">
            {data.category
              ? categoryLabel(locale, data.category)
              : t(data.featured ? "home.browseListings" : "home.recent")}
          </h2>
          <Link href="/listings">{t("home.browseAll")}</Link>
        </div>
        <div className="market-grid">
          {data.listings.map((item) => (
            <article key={item.id}>
              <Link href={`/listings/${item.id}`}>
                <div className="listing-image">
                  {item.media[0] ? (
                    <Image
                      fill
                      sizes="(max-width:760px) 92vw, 26vw"
                      src={item.media[0].url}
                      alt={item.title}
                    />
                  ) : (
                    <span className="text-muted">No listing photo</span>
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
        <a className="install-entry" href="/install">
          <Image src="/icons/hustlen-180.png" alt="" width={32} height={32} className="rounded-lg" />
          {t("install.link")}
        </a>
      </div>
    </main>
  );
}
