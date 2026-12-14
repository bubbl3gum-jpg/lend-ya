"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { HeaderPreferences } from "@/components/heritage/experience";
import { useLocale } from "@/components/i18n/locale";

type InstallEvent = Event & {
  prompt: () => Promise<{ outcome: "accepted" | "dismissed" }>;
};
type Device = "android" | "apple";

function watchMode(update: () => void) {
  const mode = matchMedia("(display-mode: standalone)");
  mode.addEventListener("change", update);
  return () => mode.removeEventListener("change", update);
}

function deviceMode() {
  const nav = navigator as Navigator & { standalone?: boolean };
  if (nav.standalone || matchMedia("(display-mode: standalone)").matches) return "standalone";
  if (/iPhone|iPad|iPod/.test(nav.userAgent) ||
      (nav.platform === "MacIntel" && nav.maxTouchPoints > 1)) return "apple";
  return /Android/.test(nav.userAgent) ? "android" : "desktop";
}

export function InstallGuide({ qr }: { qr: string | null }) {
  const { t, locale } = useLocale();
  const mode = useSyncExternalStore(watchMode, deviceMode, () => "desktop");
  const [choice, choose] = useState<Device | null>(null);
  const device = choice ?? (mode === "apple" ? "apple" : "android");
  const [offer, setOffer] = useState<InstallEvent | null>(null);
  const [result, setResult] = useState<"accepted" | "manual" | "installed" | null>(null);

  useEffect(() => {
    function ready(event: Event) {
      if (!("prompt" in event) || typeof event.prompt !== "function") return;
      event.preventDefault();
      setOffer(event as InstallEvent);
    }
    function installed() {
      setOffer(null);
      setResult("installed");
    }
    window.addEventListener("beforeinstallprompt", ready);
    window.addEventListener("appinstalled", installed);
    return () => {
      window.removeEventListener("beforeinstallprompt", ready);
      window.removeEventListener("appinstalled", installed);
    };
  }, []);

  async function install() {
    if (!offer) return;
    setOffer(null); // The browser only allows one attempt per prompt.
    let outcome: "accepted" | "manual" = "manual";
    try {
      if ((await offer.prompt()).outcome === "accepted") outcome = "accepted";
    } catch {
      // The browser menu is still available if the native prompt expires.
    }
    setResult(previous => previous === "installed" ? previous : outcome);
  }

  const installed = mode === "standalone" || result === "installed";
  return (
    <div lang={locale} className="mx-auto w-[min(100%-2rem,46rem)] pb-10">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-4">
        <Link href="/" aria-label={t("nav.homeName")} className="heritage-home-brand">Hustlen’</Link>
        <HeaderPreferences />
      </header>
      <main className="mt-7 sm:mt-12">
        <div className="flex items-center gap-4 sm:gap-6">
          <Image src="/icons/hustlen-180.png" alt="" width={88} height={88}
            className="size-16 shrink-0 rounded-[23%] sm:size-22" />
          <div>
            <p className="kicker">{t("install.label")}</p>
            <h1 className="mt-1 font-serif text-[clamp(1.8rem,5vw,2.8rem)] leading-none">{t("install.title")}</h1>
          </div>
        </div>
        {installed ? (
          <p className="context-panel my-6" role="status">{t("install.installed")}</p>
        ) : (
          <>
            <p className="mt-5 max-w-xl text-muted">{t("install.subtitle")}</p>
            {offer && mode !== "desktop" && (
              <button type="button" className="action-primary mt-4 w-full" onClick={install}>
                {t("install.prompt")}
              </button>
            )}
            {result && <p className="mt-3 text-brand" role="status">
              {t(result === "accepted" ? "install.accepted" : "install.manual")}
            </p>}
            <div className="surface my-6 flex flex-wrap items-center gap-6">
              <div className="min-w-0 flex-[1_1_18rem]">
                <div className="flex rounded-full bg-wash p-1" role="group" aria-label={t("install.device")}>
                  {(["android", "apple"] as const).map(id => (
                    <button key={id} type="button" aria-pressed={id === device}
                      className="min-h-11 flex-1 rounded-full px-2 font-medium aria-pressed:bg-action aria-pressed:text-white"
                      onClick={() => choose(id)}>
                      {id === "apple" ? "iPhone" : "Android"}
                    </button>
                  ))}
                </div>
                <ol className="mt-5 grid gap-4" aria-live="polite">
                  {([1, 2, 3] as const).map(n => (
                    <li className="flex items-start gap-3" key={n}>
                      <span aria-hidden="true" className="grid size-7 shrink-0 place-content-center rounded-full bg-wash text-sm font-semibold text-brand">{n}</span>
                      <span>{t(`install.${device}${n}`)}</span>
                    </li>
                  ))}
                </ol>
              </div>
              {qr && mode === "desktop" && (
                <figure className="mx-auto hidden w-48 text-center sm:block">
                  <Image src={qr} alt="" width={192} height={192} unoptimized className="rounded-xl" />
                  <figcaption className="mt-2 text-sm font-medium text-brand">{t("install.qr")}</figcaption>
                </figure>
              )}
            </div>
            <p className="text-sm text-muted">{t("install.fallback")}</p>
            {qr && <p className="mt-3 text-sm text-muted">{t("install.private")}</p>}
          </>
        )}
        <Link className="mt-5 inline-flex min-h-11 items-center gap-2 font-medium text-brand underline" href="/">
          {t("install.continue")} <span aria-hidden="true">→</span>
        </Link>
      </main>
    </div>
  );
}
