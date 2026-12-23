"use client";

import { useEffect, useState } from "react";
import { useLocale } from "@/components/i18n/locale";
import { formatTime, type Locale } from "@/lib/i18n/core";

type Notice = {
  id: string;
  title: string;
  body: string;
  expiresAt: Date;
};

const copy = {
  en: {
    heading: "Announcements",
    until: "Visible until",
    error: "Announcements are unavailable. Reload the page to try again.",
  },
  "zh-TW": {
    heading: "平台公告",
    until: "公告截止時間",
    error: "暫時無法載入公告，請重新整理頁面再試一次。",
  },
} satisfies Record<Locale, { heading: string; until: string; error: string }>;

function NoticeBody({ notice, locale }: { notice: Notice; locale: Locale }) {
  return (
    <div className="max-w-prose pb-4">
      <p dir="auto" className="whitespace-pre-wrap text-base [overflow-wrap:anywhere]">{notice.body}</p>
      <p className="mt-2 text-xs text-muted">
        {copy[locale].until}{" "}
        <time dateTime={notice.expiresAt.toISOString()}>{formatTime(locale, notice.expiresAt)}</time>{" "}
        (UTC+08:00)
      </p>
    </div>
  );
}

export function MemberAnnouncements({ notices }: { notices: Notice[] | null }) {
  const { locale } = useLocale();
  const labels = copy[locale];
  // Only the server can publish a notice. The timer just retires already visible
  // notices while a page stays open, without polling or refreshing a form.
  const [cutoff, setCutoff] = useState(0);
  const active = notices?.filter((notice) => notice.expiresAt.getTime() > cutoff) ?? [];
  const nextExpiry = Math.min(...active.map((notice) => notice.expiresAt.getTime()));
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const check = () => setCutoff((previous) => Math.max(previous, Date.now()));
    const timeout = window.setTimeout(check, Math.min(nextExpiry - Date.now(), 2_147_483_647));
    window.addEventListener("pageshow", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener("pageshow", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [cutoff, nextExpiry]);

  if (!notices) {
    return <p lang={locale} data-motion="notice" className="bg-caution-surface px-6 py-3 text-sm text-caution">{labels.error}</p>;
  }
  const [latest, ...others] = active;
  if (!latest) return null;

  return (
    <section lang={locale} aria-label={labels.heading} className="border-b border-line bg-wash text-sm text-ink">
      <details className="group mx-auto max-w-[90rem] px-6">
        <summary className="flex min-h-12 items-center gap-3 py-2">
          <span key={active.length} data-motion="replace" className="shrink-0 font-semibold text-brand tabular-nums">{labels.heading} ({active.length})</span>
          <bdi key={latest.id} data-motion="replace" className="min-w-0 truncate font-medium group-open:whitespace-normal [overflow-wrap:anywhere]">
            {latest.title}
          </bdi>
          <svg aria-hidden="true" viewBox="0 0 16 16" className="ml-auto size-4 shrink-0 motion-safe:transition-transform duration-(--motion-fast) ease-(--ease-transition) group-open:rotate-180">
            <path d="m3 6 5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </summary>
        <NoticeBody notice={latest} locale={locale} />
        {others.map((notice) => (
          <details key={notice.id} className="border-t border-line">
            <summary className="min-h-11 py-3 font-medium [overflow-wrap:anywhere]">
              <bdi>{notice.title}</bdi>
            </summary>
            <NoticeBody notice={notice} locale={locale} />
          </details>
        ))}
      </details>
    </section>
  );
}
