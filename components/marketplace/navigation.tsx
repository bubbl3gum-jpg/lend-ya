"use client";
import Link from "next/link";
import { useLocale } from "@/components/i18n/locale";
import { usePathname } from "next/navigation";
import { marketplaceLinks } from "@/lib/marketplace/navigation";
import { HeaderPreferences } from "@/components/heritage/experience";
import { HeritageAccountMenu } from "@/components/heritage/account-menu";
import { MessagesLink } from "@/components/chat/messages-link";

export function MarketplaceNavigation({ inboxUserId }: { inboxUserId: number | null }) {
  const pathname = usePathname();
  const { t } = useLocale();
  // Keep a single Inbox link and unread poller when the other links move into Explore.
  const menuLinks = inboxUserId === null
    ? marketplaceLinks
    : marketplaceLinks.filter((link) => link.label !== "nav.mrt");
  return (
    <>
      <div className="heritage-mobile-navigation">
        <HeritageAccountMenu
          name="Marketplace"
          triggerLabel="nav.explore"
          menuTitle="nav.marketTitle"
          navigationLabel="nav.marketplace"
          closeLabel="nav.closeMarket"
          links={menuLinks}
          actions={<a className="install-entry mt-4" href="/install">{t("install.link")}</a>}
        />
      </div>
      <nav
        className="heritage-primary-navigation"
        aria-label={t("nav.marketplace")}
      >
        {marketplaceLinks.map((link) =>
          link.label === "nav.mrt" && inboxUserId !== null ? (
            <MessagesLink key={inboxUserId} userId={inboxUserId} />
          ) : (
            <Link
              key={link.href}
              href={link.href}
              aria-current={pathname === link.href ? "page" : undefined}
            >
              {t(link.label)}
            </Link>
          ),
        )}
      </nav>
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
