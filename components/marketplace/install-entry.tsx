"use client";

import Image from "next/image";
import { useSyncExternalStore } from "react";
import { useLocale } from "@/components/i18n/locale";

function watchMode(update: () => void) {
  const mode = matchMedia("(display-mode: standalone)");
  mode.addEventListener("change", update);
  return () => mode.removeEventListener("change", update);
}

function deviceMode() {
  const nav = navigator as Navigator & { standalone?: boolean };
  // iPadOS can request the desktop site with a Mac user agent.
  const ipad = /iPad/.test(nav.userAgent) || (nav.platform === "MacIntel" && nav.maxTouchPoints > 1);
  const apple = ipad || /iPhone|iPod/.test(nav.userAgent);
  if (nav.standalone || matchMedia("(display-mode: standalone)").matches) {
    return apple ? "apple-standalone" : "standalone";
  }
  if (apple) return ipad ? "ipad" : "iphone";
  return /Android/.test(nav.userAgent) ? "android" : "desktop";
}

export function useInstallMode() {
  return useSyncExternalStore(watchMode, deviceMode, () => "desktop" as const);
}

export function AppleInstallLabel({ ipad }: { ipad: boolean }) {
  const { t } = useLocale();
  return (
    <>
      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" />
      </svg>
      {t(ipad ? "install.ipad" : "install.iphone")}
    </>
  );
}

export function InstallEntry({ menu = false }: { menu?: boolean }) {
  const { t } = useLocale();
  const mode = useInstallMode();
  if (mode === "standalone" || mode === "apple-standalone") return null;
  if (mode === "iphone" || mode === "ipad") {
    return (
      <a className={menu ? "action-primary mt-4 w-full gap-2" : "action-primary gap-2"} href="/install#iphone">
        <AppleInstallLabel ipad={mode === "ipad"} />
      </a>
    );
  }
  return (
    <a className={menu ? "install-entry mt-4" : "install-entry"} href="/install">
      {!menu && <Image src="/icons/hustlen-180.png" alt="" width={32} height={32} className="rounded-lg" />}
      {t("install.link")}
    </a>
  );
}
