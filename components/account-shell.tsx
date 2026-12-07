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
  header,
  children,
  initialTheme,
  initialLocale,
}: {
  initialTheme: Appearance;
  initialLocale: Locale;
  header: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <HeritageSurface initialTheme={initialTheme} initialLocale={initialLocale}>
      <AccountShellContent header={header}>{children}</AccountShellContent>
    </HeritageSurface>
  );
}
function AccountShellContent({
  header,
  children,
}: {
  header: React.ReactNode;
  children: React.ReactNode;
}) {
  const { t } = useLocale();
  const pathname = usePathname();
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
            <Link href="/dashboard">
              <span aria-hidden="true">↗</span>
              {t("account.back")}
            </Link>
          </nav>
          <div id="account-content" tabIndex={-1} className="catalogue-content">
            {pathname !== "/account" && pathname !== "/account/identity" && (
              <p className="catalogue-scope-note">
                {t("account.recordsEnglish")}
              </p>
            )}
            <div
              lang={
                pathname === "/account" || pathname === "/account/identity"
                  ? undefined
                  : "en"
              }
            >
              {children}
            </div>
          </div>
        </div>
      </main>
    </>
  );
}
