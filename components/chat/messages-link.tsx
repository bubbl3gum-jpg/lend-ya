"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { useLocale } from "@/components/i18n/locale";
import { useChatPoll } from "./use-chat-poll";

export function MessagesLink({ userId }: { userId: number }) {
  const { t } = useLocale();
  const pathname = usePathname();
  const [unread, setUnread] = useState(0);
  const load = useCallback(async (signal: AbortSignal) => {
    const response = await fetch("/api/conversations/unread", { cache: "no-store", signal, headers: { "X-Chat-Viewer": String(userId) } });
    if (!response.ok) throw new Error("Unread count unavailable.");
    const data = await response.json();
    if (!signal.aborted) setUnread(data.unreadCount);
  }, [userId]);
  const { error, refresh } = useChatPoll(load, 15000);

  useEffect(() => {
    window.addEventListener("chat:read", refresh);
    return () => window.removeEventListener("chat:read", refresh);
  }, [refresh]);

  const showCount = !error && unread > 0;
  return (
    <Link
      href="/messages"
      className="heritage-inbox inline-flex items-center gap-1.5"
      aria-current={pathname === "/messages" ? "page" : pathname.startsWith("/messages/") ? "location" : undefined}
      aria-label={t("nav.messages")}
      aria-describedby={showCount ? "chat-unread" : undefined}
    >
      {t("nav.messages")}
      {showCount && (
        <span key={unread} data-motion="replace" className="rounded-full bg-action px-2 py-0.5 text-xs font-semibold text-white tabular-nums">
          <span aria-hidden="true">{unread}</span>
          <span className="sr-only" id="chat-unread">{t("nav.unread", { count: unread })}</span>
        </span>
      )}
    </Link>
  );
}
