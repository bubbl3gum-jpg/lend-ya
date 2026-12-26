"use client";
import { useCallback, useEffect, useState } from "react";
import { useChatPoll } from "@/components/chat/use-chat-poll";
import Link from "next/link";
import { InstallEntry } from "./install-entry";
import { useLocale } from "@/components/i18n/locale";
import { usePathname, useRouter } from "next/navigation";
import { marketplaceLinks } from "@/lib/marketplace/navigation";
import { HeritageAccountMenu } from "@/components/heritage/account-menu";
import { MessagesLink } from "@/components/chat/messages-link";

export function MarketplaceNavigation({ inboxUserId, rentalUserId }: {
  inboxUserId: number | null;
  rentalUserId: number | null;
}) {
  const pathname = usePathname();
  const { t, locale } = useLocale();
  const router = useRouter();
  const [count, setCount] = useState(0);
  const load = useCallback(async (signal: AbortSignal) => {
    if (!rentalUserId) return;
    const response = await fetch("/api/bookings/attention", {
      headers: { "X-Rental-Viewer": String(rentalUserId) }, cache: "no-store", signal,
    });
    if (!response.ok) throw new Error("Rental count unavailable");
    const data = await response.json();
    if (!signal.aborted) setCount(data.count);
  }, [rentalUserId]);
  const { refresh, error } = useChatPoll(load, 15000, !!rentalUserId);
  useEffect(() => {
    window.addEventListener("rentals:changed", refresh);
    return () => window.removeEventListener("rentals:changed", refresh);
  }, [refresh]);
  const notice = !error && count > 0 ? (
    <span className="ms-1 rounded-full bg-action px-2 py-0.5 text-xs font-semibold text-white tabular-nums">
      <span aria-hidden="true">{count}</span>
      <span className="sr-only">{locale === "zh-TW" ? `有 ${count} 筆租借申請待回覆` : `${count} rental requests awaiting your response`}</span>
    </span>
  ) : null;
  function openRentals() {
    if (pathname === "/dashboard") router.refresh();
  }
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
          rentalNotice={notice}
          onRentals={openRentals}
          actions={<InstallEntry menu />}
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
              prefetch={link.label === "nav.myRentals" ? false : undefined}
              onClick={link.label === "nav.myRentals" ? openRentals : undefined}
              aria-current={pathname === link.href ? "page" : undefined}
            >
              {t(link.label)}{link.label === "nav.myRentals" && notice}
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

          <span>Hustlen<span className="brand-mark">’</span></span>
        </Link>
        {children}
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
