"use client";

import { usePathname, useServerInsertedHTML } from "next/navigation";
import { useLayoutEffect, useRef } from "react";
import { flyPhoto, photoAt } from "./listing-flight";
import { duration } from "./timing";
import { appearanceBeforePaint, watchAppearance } from "@/lib/heritage/appearance-client";

// A tab-scoped marker before first paint avoids a flash of fully revealed
// content on hydration. Storage denial, disabled JS and deep links fail open.
const launch = `${appearanceBeforePaint}
try {
  const key = "hustlen:opened";
  const first = !sessionStorage.getItem(key);
  sessionStorage.setItem(key, "1");
  const still = localStorage.getItem("hustlen:effects") === "off";
  if (navigator.connection?.saveData || navigator.deviceMemory <= 4 || navigator.hardwareConcurrency <= 2) {
    const lite = document.createElement("meta");
    lite.id = "hustlen-lite";
    document.head.append(lite);
  }
  if (still || (first && location.pathname === "/" && !location.hash &&
      !matchMedia("(prefers-reduced-motion: reduce)").matches)) {
    const marker = document.createElement("meta");
    marker.id = still ? "hustlen-still" : "hustlen-launch";
    document.head.append(marker);
  }
} catch {}`;

// Stream the marker once into the initial server document. A client render
// (including error recovery) must never insert or replay a script element.
function opening(nonce?: string) {
  let sent = false;
  return function renderOpening() {
    if (!nonce || sent) return null;
    sent = true;
    return <script nonce={nonce}>{launch}</script>;
  };
}

const intro = "hustlen-launch";
const discovery = (path: string) => ["/", "/listings", "/catalogue"].includes(path);
const detail = (path: string) => /^\/listings\/\d+$/.test(path);

function allowMotion() {
  return !matchMedia("(prefers-reduced-motion: reduce)").matches &&
    !document.querySelector('[data-effects="off"], #hustlen-still');
}

// Keep navigation, fetching, focus and history under Next's control. No page
// snapshots, saved DOM, scroll loop, router interception or delayed commits.
export function SiteMotion({ nonce }: { nonce?: string }) {
  useServerInsertedHTML(opening(nonce));
  useLayoutEffect(watchAppearance, []);
  const path = usePathname();
  const previous = useRef(path);
  const photo = useRef<ReturnType<typeof photoAt>>(undefined);
  const source = useRef("card");
  const direction = useRef(1);
  const flight = useRef<AbortController | null>(null);

  useLayoutEffect(() => {
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const stop = () => {
      flight.current?.abort();
      photo.current = undefined;
      document.getElementById(intro)?.remove();
    };
    const reduced = () => { if (motion.matches) stop(); };
    function prepare(next: string, link: Element | null) {
      stop();
      if (!allowMotion() || !Element.prototype.animate) return;
      const current = previous.current;
      if (discovery(current) && detail(next)) {
        const card = link ?? document.querySelector('a[href="' + next + '"]');
        photo.current = photoAt(card, next);
        if (photo.current) source.current = photo.current.kind;
      } else if (detail(current) && discovery(next)) {
        photo.current = photoAt(document.querySelector(".heritage-detail"), next);
      }
    }
    function click(event: MouseEvent) {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("a") : null;
      if (!link || link.origin !== location.origin || link.target || link.download ||
          link.pathname === location.pathname) return;
      direction.current = detail(previous.current) && discovery(link.pathname) ? -1 : 1;
      prepare(link.pathname, link);
    }
    function pop() {
      direction.current = detail(location.pathname) ? 1 : -1;
      prepare(location.pathname, null);
    }
    function loaded(event: Event) {
      const image = event.target;
      if (!(image instanceof HTMLImageElement) || !image.matches("img[data-listing-cover]") ||
          !image.naturalWidth || document.getElementById("hustlen-lite") ||
          document.getElementById(intro) || !image.animate || !allowMotion()) return;
      const style = getComputedStyle(image);
      image.animate([{ opacity: .45 }, { opacity: 1 }], {
        duration: duration(style, "--motion-panel"),
        easing: style.getPropertyValue("--ease-settle").trim(),
      });
    }
    const revealNow = () => document.getElementById(intro)?.remove();
    const removeIntro = window.setTimeout(revealNow, 1250);
    document.addEventListener("keydown", revealNow, { once: true });
    document.addEventListener("load", loaded, true);
    document.addEventListener("click", click, true);
    window.addEventListener("popstate", pop, true);
    window.addEventListener("pagehide", stop);
    motion.addEventListener("change", reduced);
    return () => {
      clearTimeout(removeIntro);
      document.removeEventListener("keydown", revealNow);
      document.removeEventListener("load", loaded, true);
      document.removeEventListener("click", click, true);
      window.removeEventListener("popstate", pop, true);
      window.removeEventListener("pagehide", stop);
      motion.removeEventListener("change", reduced);
      flight.current?.abort();
    };
  }, []);

  useLayoutEffect(() => {
    if (previous.current === path) return;
    previous.current = path;
    document.getElementById(intro)?.remove();
    flight.current?.abort();
    const origin = photo.current;
    photo.current = undefined;
    const sign = direction.current;
    direction.current = 1;
    if (!allowMotion() || !Element.prototype.animate) return;
    const controller = new AbortController();
    flight.current = controller;
    // Only animate public discovery content as a unit. Private/operational
    // routes use their own small surfaces and keep errors and live media still.
    const panel = document.querySelector<HTMLElement>(
      discovery(path) ? "#catalogue-content, .heritage-browse > .frame" :
      detail(path) ? ".heritage-detail > .frame" : "main h1:not([role])"
    );
    if (panel && !panel.closest('[role="alert"],dialog') && !panel.querySelector('[role="alert"],video,canvas')) {
      const style = getComputedStyle(panel);
      const wide = discovery(path) || detail(path);
      const animation = panel.animate([
        { opacity: wide ? 0.32 : 0.76, translate: "0 " + (origin ? 0 : sign * (wide ? 9 : 4)) + "px" },
        { opacity: 1, translate: "0 0" }
      ], {
        duration: wide ? duration(style, "--motion-page") : 260,
        easing: style.getPropertyValue("--ease-premium").trim(),
      });
      controller.signal.addEventListener("abort", () => animation.cancel(), { once: true });
    }
    if (origin && !document.getElementById("hustlen-lite")) {
      // Measure after the router restores scroll, without blocking navigation.
      const frame = requestAnimationFrame(() => flyPhoto(origin, source.current, controller.signal));
      controller.signal.addEventListener("abort", () => cancelAnimationFrame(frame), { once: true });
    }
  }, [path]);
  return null;
}
