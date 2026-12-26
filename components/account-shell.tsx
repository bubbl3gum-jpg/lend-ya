"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { HeritageSurface } from "@/components/heritage/experience";
import { useLocale } from "@/components/i18n/locale";
import type { Locale } from "@/lib/i18n/core";
import type { Appearance } from "@/lib/heritage/appearance";

const sections = [
  ["/account", "account.personal"],
  ["/account/activity", "nav.activity"],
  ["/account/verification", "account.trust"],
] as const;

export function AccountShell({
  showWallet,
  showListingNotices,
  header,
  children,
  initialTheme,
  initialLocale,
}: {
  showWallet: boolean;
  showListingNotices: boolean;
  initialTheme: Appearance;
  initialLocale: Locale;
  header: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <HeritageSurface initialTheme={initialTheme} initialLocale={initialLocale}>
      <AccountShellContent header={header} showWallet={showWallet} showListingNotices={showListingNotices}>
        {children}
      </AccountShellContent>
    </HeritageSurface>
  );
}
function AccountShellContent({
  showWallet,
  showListingNotices,
  header,
  children,
}: {
  showWallet: boolean;
  showListingNotices: boolean;
  header: React.ReactNode;
  children: React.ReactNode;
}) {
  const { locale, t } = useLocale();
  const pathname = usePathname();
  const localized = ["/account", "/account/identity", "/account/wallet", "/account/listing-notices"].includes(pathname);
  return (
    <>
      <a className="catalogue-skip" href="#account-content">
        {t("account.skip")}
      </a>
      {header}
      <main className="frame">
        <h1 className="page-title mb-8">{t("account.title")}</h1>
        <div className="catalogue-layout">
          <nav className="catalogue-index" aria-label={t("account.sections")}>
            {sections.map(([href, label]) => (
              <Link
                key={href}
                href={href}
                aria-current={pathname === href ? "page" : undefined}
              >
                {t(label)}
              </Link>
            ))}
            {showListingNotices && (
              <Link
                href="/account/listing-notices"
                prefetch={false}
                aria-current={pathname === "/account/listing-notices" ? "page" : undefined}
              >
                {locale === "zh-TW" ? "刊登通知" : "Listing notices"}
              </Link>
            )}
            {showWallet && (
              <Link
                href="/account/wallet"
                prefetch={false}
                aria-current={pathname === "/account/wallet" ? "page" : undefined}
              >
                {t("wallet.title")}
              </Link>
            )}
            <Link href="/dashboard">
              <span aria-hidden="true">↗</span>
              {t("account.back")}
            </Link>
          </nav>
          <div id="account-content" tabIndex={-1} className="catalogue-content">
            {!localized && (
              <p className="catalogue-scope-note">
                {t("account.recordsEnglish")}
              </p>
            )}
            <div lang={localized ? undefined : "en"}>{children}</div>
          </div>
        </div>
      </main>
    </>
  );
}
