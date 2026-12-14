"use client";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Link from "next/link";
import {
  LocaleProvider,
  useLocale,
} from "@/components/i18n/locale";
import type { Locale } from "@/lib/i18n/core";
import type { Appearance } from "@/lib/heritage/appearance";

const memory = new Map<string, string>();
function subscribe(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener("hustlen:preferences", callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener("hustlen:preferences", callback);
  };
}
export function usePreference(key: string, fallback: string, allowed: string[]) {
  const value = useSyncExternalStore(
    subscribe,
    () => {
      try {
        const saved = localStorage.getItem(key);
        if (saved && allowed.includes(saved)) return saved;
      } catch {}
      return memory.get(key) ?? fallback;
    },
    () => fallback,
  );
  function update(next: string) {
    if (!allowed.includes(next)) return;
    memory.set(key, next);
    try {
      localStorage.setItem(key, next);
    } catch {
      /* Nonessential preferences remain usable in memory. */
    }
    window.dispatchEvent(new Event("hustlen:preferences"));
  }
  return [value, update] as const;
}
const subscribeReadiness = () => () => {};
const readyClient = () => true;
const readyServer = () => false;
const Experience = createContext<{
  theme: string;
  setTheme: (next: string) => void;
  effects: boolean;
}>({ theme: "system", setTheme: () => {}, effects: true });
export function HeritageSurface({
  initialLocale = "en",
  ...props
}: {
  initialLocale?: Locale;
  children: React.ReactNode;
  initialTheme: Appearance;
  chromeOnly?: boolean;
}) {
  return (
    <LocaleProvider initialLocale={initialLocale}>
      <HeritageSurfaceContents {...props} />
    </LocaleProvider>
  );
}
function HeritageSurfaceContents({
  children,
  initialTheme,
  chromeOnly = false,
}: {
  children: React.ReactNode;
  initialTheme: Appearance;
  chromeOnly?: boolean;
}) {
  const { locale } = useLocale();
  const [theme, setTheme] = usePreference(
    "hustlen:catalogue-theme",
    initialTheme,
    ["light", "dark", "system"],
  );
  const [effects] = usePreference("hustlen:effects", "on", [
    "on",
    "off",
  ]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    // Migrate the old local-only preference once; subsequent document responses know the theme.
    try {
      document.cookie = `hustlen_appearance=${theme}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
    } catch {
      /* Optional preference persistence may be unavailable. */
    }
  }, [theme]);
  function appearance(value: string) {
    setTheme(value);
    try {
      document.cookie = `hustlen_appearance=${value}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
    } catch {
      /* Optional preference persistence may be unavailable. */
    }
  }
  return (
    <Experience.Provider
      value={{ theme, setTheme: appearance, effects: effects === "on" }}
    >
      <div
        className={
          chromeOnly
            ? "catalogue heritage heritage-chrome"
            : "catalogue heritage"
        }
        lang={locale}
        data-locale={locale}
        data-theme={theme}
        data-effects={effects}
      >
        {children}
      </div>
    </Experience.Provider>
  );
}

export function HeaderPreferences() {
  const { locale, setLocale, t } = useLocale();
  const { theme, setTheme } = useContext(Experience);
  const ready = useSyncExternalStore(subscribeReadiness, readyClient, readyServer);
  return (
    <div
      id="experience-preferences"
      className="heritage-preferences"
      role="group"
      aria-label={t("pref.region")}
      aria-busy={!ready}
    >
      <label className="header-preference-control">
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6">
          <circle cx="12" cy="12" r="9" />
          <ellipse cx="12" cy="12" rx="4" ry="9" />
          <path d="M3 12h18" />
        </svg>
        <span>{t("pref.language")}</span>
        <select aria-label={t("pref.language")} value={locale} disabled={!ready}
          onChange={(event) => setLocale(event.target.value)}>
          <option value="en" lang="en">English</option>
          <option value="zh-TW" lang="zh-TW">繁體中文（台灣）</option>
        </select>
      </label>
      <label className="header-preference-control header-appearance" title={t("pref.appearance")}>
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <g className="header-sun">
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5" />
          </g>
          <path className="header-moon" d="M20.4 15.3a8.9 8.9 0 0 1-11.7-11.7 9 9 0 1 0 11.7 11.7Z" />
        </svg>
        <select aria-label={t("pref.appearance")} value={theme} disabled={!ready}
          onChange={(event) => setTheme(event.target.value)}>
          <option value="system">{t("pref.system")}</option>
          <option value="light">{t("pref.light")}</option>
          <option value="dark">{t("pref.dark")}</option>
        </select>
      </label>
    </div>
  );
}

export function EditorialHeading({
  title,
  children,
}: {
  title: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <header className="heritage-editorial-heading">

      <h2>{title}</h2>
      {children}
    </header>
  );
}
export function HeritageSection({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`heritage-section ${className}`}>{children}</section>
  );
}

/** One bounded, event-driven burst. No simulation, layout reads in animation loops or authorization role. */
export function DiscoveryLink({
  href,
  children,
  className = "",
  current = false,
}: {
  current?: boolean;
  href: string;
  children: React.ReactNode;
  className?: string;
}) {
  const preferences = useContext(Experience);
  const [burst, setBurst] = useState<{
    x: number;
    y: number;
    key: number;
  } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  function activate(event: React.MouseEvent<HTMLAnchorElement>) {
    // Respect reduced motion at the moment of interaction, including changes on an open page.
    if (
      preferences.effects &&
      !matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      const bounds = event.currentTarget.getBoundingClientRect();
      setBurst({
        x: event.detail === 0 ? bounds.width / 2 : event.clientX - bounds.left,
        y: event.detail === 0 ? bounds.height / 2 : event.clientY - bounds.top,
        key: Date.now(),
      });
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setBurst(null), 460);
    }

  }
  return (
    <Link
      href={href}
      aria-current={current ? "page" : undefined}
      className={`heritage-discovery ${className}`}
      onClick={activate}
    >
      {children}
      {burst && (
        <span
          key={burst.key}
          className="soil-burst"
          aria-hidden="true"
          style={{ left: burst.x, top: burst.y }}
        >
          {Array.from({ length: 9 }, (_, i) => (
            <i
              key={i}
              style={
                {
                  "--dx": `${(i - 4) * 8}px`,
                  "--dy": `${-12 - (i % 4) * 7}px`,
                  "--twist": `${i * 19}deg`,
                  width: 2 + (i % 3),
                  height: 2 + ((i + 1) % 3),
                  animationDelay: `${(i % 3) * 10}ms`,
                } as React.CSSProperties
              }
            />
          ))}
        </span>
      )}
    </Link>
  );
}
