"use client";
import { Opening } from "./opening";
import Link from "next/link";
import { CardPhoto } from "./card-photo";
import { InstallEntry } from "./install-entry";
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
  const covers = data.listings.filter((item) => item.media[0]?.url);
  return (
    <main id="catalogue-content" className="frame task-stack market-home">
      {study && <p className="kicker">{t("home.study")}</p>}
      <Opening key={JSON.stringify([data.category, covers.map(item => [item.id, item.media[0].url])])} covers={covers} />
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
              <Link href={`/listings/${item.id}`} prefetch={false}>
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
        {!data.listings.length && <p className="surface">{t("home.noListings")}</p>}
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
