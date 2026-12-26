"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { formatTime } from "@/lib/i18n/core";
import { useLocale } from "./i18n/locale";

export function ListingPause({
  until,
  activeId,
}: {
  until: string;
  activeId?: number;
}) {
  const { t, locale } = useLocale();
  const router = useRouter();
  const [state, setState] = useState<"ready" | "saving" | "failed" | "hidden">("ready");

  async function hideListing() {
    if (!activeId || state === "saving" || state === "hidden") return;
    setState("saving");
    try {
      const response = await fetch(`/api/listings/${activeId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "INACTIVE" }),
      });
      if (!response.ok) {
        setState("failed");
        return;
      }
      setState("hidden");
      router.refresh();
    } catch {
      setState("failed");
    }
  }

  return (
    <div className="task-stack rounded-xl bg-caution-surface p-5 text-caution">
      <h2 className="section-title">{t("editor.pauseTitle")}</h2>
      <p>{t("editor.pauseUntil", { date: formatTime(locale, until) })}</p>
      <Link className="underline" href="/account/listing-notices">
        {t("editor.pauseNotices")}
      </Link>
      {activeId && state !== "hidden" && (
        <>
          <p>{t("editor.pauseHideInfo")}</p>
          <button
            type="button"
            className="action-secondary justify-self-start"
            disabled={state === "saving"}
            onClick={hideListing}
          >
            {state === "saving" ? t("form.saving") : t("editor.pauseHide")}
          </button>
        </>
      )}
      {state === "failed" && <p role="alert">{t("editor.saveFailed")}</p>}
      {state === "hidden" && <p role="status">{t("editor.pauseHidden")}</p>}
    </div>
  );
}
