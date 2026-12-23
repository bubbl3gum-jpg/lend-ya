import type { Appearance } from "./appearance";

const legacyKey = "hustlen:catalogue-theme";
const cookie = /(?:^|;\s*)hustlen_appearance=(light|dark|system)(?:;|$)/;

// The server cannot see old local-only choices. Bridge just that first paint
// using the existing nonced opening script, without changing React's HTML.
export const appearanceBeforePaint = `try {
  if (!${cookie}.test(document.cookie)) {
    const old = localStorage.getItem("${legacyKey}");
    if (old === "light" || old === "system") {
      const marker = document.createElement("meta");
      marker.id = "hustlen-legacy-appearance";
      marker.content = old;
      document.head.append(marker);
    }
  }
} catch {}`;

function allowed(value: string | null | undefined): value is Appearance {
  return value === "light" || value === "dark" || value === "system";
}

function saveCookie(value: Appearance) {
  try {
    document.cookie = `hustlen_appearance=${value}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
  } catch {
    // The choice remains available on the current document.
  }
}

// Swapping foreground and background through their midpoints can leave
// text unreadable. Complete only those transitions on a palette change.
// Hover, press, page and shared-photo motion keep their normal timings.
function settlePalette() {
  if (typeof CSSTransition === "undefined") return;
  for (const effect of document.getAnimations()) {
    if (effect instanceof CSSTransition &&
        (effect.transitionProperty === "color" || effect.transitionProperty === "background-color")) {
      effect.finish();
    }
  }
}

function apply(value: Appearance) {
  const root = document.documentElement;
  if (root.dataset.theme === value) return;
  root.dataset.theme = value;
  settlePalette();
  window.dispatchEvent(new Event("hustlen:preferences"));
}

export function chooseAppearance(value: string) {
  if (!allowed(value)) return;
  saveCookie(value);
  try {
    localStorage.setItem(legacyKey, value);
  } catch {
    // Local storage may be unavailable independently of cookies.
  }
  apply(value);
}

export function watchAppearance() {
  function restore() {
    try {
      const saved = cookie.exec(document.cookie)?.[1];
      if (allowed(saved)) {
        apply(saved);
        return;
      }
    } catch {}
    try {
      const old = localStorage.getItem(legacyKey);
      if (allowed(old)) {
        saveCookie(old);
        apply(old);
      }
    } catch {}
  }
  function onStorage(event: StorageEvent) {
    if (event.key === legacyKey) restore();
  }
  const device = window.matchMedia("(prefers-color-scheme: dark)");
  function onDeviceChange() {
    if (document.documentElement.dataset.theme === "system") settlePalette();
  }
  device.addEventListener("change", onDeviceChange);
  restore();
  document.getElementById("hustlen-legacy-appearance")?.remove();
  window.addEventListener("storage", onStorage);
  window.addEventListener("pageshow", restore);
  return () => {
    device.removeEventListener("change", onDeviceChange);
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("pageshow", restore);
  };
}
