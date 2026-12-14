"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { useLocale } from "@/components/i18n/locale";
import { AppleInstallLabel } from "@/components/marketplace/install-entry";

function StepIcon({ step }: { step: "share" | "home" | "add" }) {
  if (step === "add") {
    return <Image src="/icons/hustlen-180.png" alt="" width={44} height={44} className="rounded-xl" />;
  }
  return (
    <span className="grid size-11 place-items-center rounded-xl bg-wash text-brand">
      <svg aria-hidden="true" viewBox="0 0 24 24" width="26" height="26" fill="none"
        stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        {step === "share" ? (
          <path d="M8 9H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2h-2M12 15V2m-4 4 4-4 4 4" />
        ) : (
          <><rect x="3" y="3" width="18" height="18" rx="3" /><path d="M7 12h10M12 7v10" /></>
        )}
      </svg>
    </span>
  );
}

export function IPhoneGuide({ ipad }: { ipad: boolean }) {
  const { t } = useLocale();
  const guide = useRef<HTMLDialogElement>(null);
  const [copy, setCopy] = useState<"copied" | "idle" | "manual">("idle");

  function openGuide() {
    const dialog = guide.current;
    if (!dialog || dialog.open) return;
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute("open", "");
  }

  useEffect(() => {
    if (window.location.hash === "#iphone") openGuide();
  }, []);

  async function copyLink() {
    // Never copy credentials, query parameters or a private page URL.
    try {
      await navigator.clipboard.writeText(window.location.origin + "/install");
      setCopy("copied");
    } catch {
      setCopy("manual");
    }
  }

  return (
    <div className="my-6">
      <button type="button" aria-haspopup="dialog" className="action-primary w-full gap-2" onClick={openGuide}>
        <AppleInstallLabel ipad={ipad} />
      </button>
      <p className="mt-2 text-center text-sm text-muted">{t("install.safariHint")}</p>
      <dialog ref={guide} aria-labelledby="iphone-title"
        className="fixed inset-x-0 top-auto bottom-0 mx-auto mt-auto mb-0 max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl border border-line bg-surface p-5 text-ink backdrop:bg-black/45"
        style={{ paddingBottom: "max(1.25rem, env(safe-area-inset-bottom))" }}
        onClose={() => setCopy("idle")}>
        <header className="flex items-start justify-between gap-3">
          <h2 id="iphone-title" className="font-serif text-3xl leading-tight">{t("install.appleTitle")}</h2>
          <button type="button" className="grid size-11 shrink-0 place-items-center rounded-full bg-wash text-2xl"
            aria-label={t("install.close")} onClick={() => {
              const dialog = guide.current;
              if (dialog?.close) dialog.close();
              else dialog?.removeAttribute("open");
            }}>×</button>
        </header>
        <ol className="my-5 grid gap-5">
          {(["share", "home", "add"] as const).map((step, index) => (
            <li key={step} className="grid grid-cols-[44px_1fr] gap-3">
              <StepIcon step={step} />
              <div>
                <strong>{index + 1}. {t(`install.${step}Step`)}</strong>
                <p className="mt-1 text-sm text-muted">{t(`install.${step}Hint`)}</p>
              </div>
            </li>
          ))}
        </ol>
        <div className="border-t border-line pt-4">
          <p className="text-sm text-muted" role="status">
            {t(copy === "copied" ? "install.copied" : copy === "manual" ? "install.select" : "install.inApp")}
          </p>
          {copy === "manual" ? (
            <input type="url" readOnly value={window.location.origin + "/install"} aria-label={t("install.copy")}
              onFocus={event => event.currentTarget.select()}
              className="mt-2 min-h-11 w-full rounded-lg border border-line px-2" />
          ) : (
            <button type="button" className="action-secondary mt-3 w-full justify-center" onClick={copyLink}>
              {t("install.copy")}
            </button>
          )}
        </div>
      </dialog>
    </div>
  );
}
