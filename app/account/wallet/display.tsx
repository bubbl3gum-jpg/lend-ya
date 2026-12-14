"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/components/i18n/locale";
import { formatTime } from "@/lib/i18n/core";
import { formatCredits } from "@/lib/wallet/types";

export function CreditAmount({ value, added = false }: { value: string; added?: boolean }) {
  const { locale, t } = useLocale();
  const amount = formatCredits(value, locale);
  return t("wallet.amount", { amount: added ? "+" + amount : amount });
}

export function EntryTime({ value }: { value: string }) {
  const { locale } = useLocale();
  return (
    <time dateTime={value} className="mt-1 block text-sm text-muted">
      {formatTime(locale, value)}
    </time>
  );
}

export function RefreshWallet() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const { t } = useLocale();
  return (
    <button
      type="button"
      className="action-secondary min-h-11 text-sm font-medium"
      disabled={pending}
      onClick={() => startTransition(() => router.refresh())}
    >
      {t(pending ? "wallet.refreshing" : "wallet.refresh")}
    </button>
  );
}
