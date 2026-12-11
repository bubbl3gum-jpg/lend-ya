"use client";
import Link from "next/link";
import { useLocale } from "@/components/i18n/locale";
import { usePathname } from "next/navigation";
import { marketplaceLinks } from "@/lib/marketplace/navigation";
import { HeaderPreferences } from "@/components/heritage/experience";
import { HeritageAccountMenu } from "@/components/heritage/account-menu";
export function MarketplaceNavigation() {
  const pathname = usePathname();
  const { t } = useLocale();
  return (
    <>
      <nav
        className="heritage-primary-navigation"
        aria-label={t("nav.marketplace")}
      >
        {marketplaceLinks.map((link) => (
          <Link
            key={link.href}
            href={link.href}
            aria-current={pathname === link.href ? "page" : undefined}
          >
            {t(link.label)}
          </Link>
        ))}
      </nav>
      <div className="heritage-mobile-navigation">
        <HeritageAccountMenu
          name="Marketplace"
          triggerLabel="nav.explore"
          menuTitle="nav.marketTitle"
          navigationLabel="nav.marketplace"
          closeLabel="nav.closeMarket"
          links={marketplaceLinks}
        />
      </div>
    </>
  );
}
export function MarketplaceHeaderFrame({
  children,
  suspended,
}: {
  children: React.ReactNode;
  suspended: boolean;
}) {
  const { locale, t } = useLocale();
  return (
    <header
      lang={locale}
      className="catalogue-masthead"
    >
      <nav
        className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-4"
        aria-label={t("nav.site")}
      >
        <Link
          href="/"
          className="heritage-home-brand"
          aria-label={t("nav.homeName")}
        >

          <span>
            Hustlen’
          </span>
        </Link>
        {children}
        <HeaderPreferences />
      </nav>
      {suspended ? (
        <p
          role="status"
          className="border-t border-amber-200 bg-caution-surface px-6 py-3 text-sm text-caution"
        >
          {t("nav.suspended")}
        </p>
      ) : null}
    </header>
  );
}
