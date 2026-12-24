"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { DiscoveryLink, usePreference } from "@/components/heritage/experience";
import { useLocale } from "@/components/i18n/locale";
import { formatMoney } from "@/lib/i18n/core";
import type { HomeData } from "./home-view";

const interval = 6_000;
const motionQuery = "(prefers-reduced-motion: reduce)";
function subscribe(change: () => void) {
  const query = matchMedia(motionQuery);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
}
function prefersStill() {
  return matchMedia(motionQuery).matches || !!document.getElementById("hustlen-still");
}

type Listing = HomeData["listings"][number];

export function Opening({ covers }: { covers: Listing[] }) {
  const { locale, t } = useLocale();
  const [effects] = usePreference("hustlen:effects", "on", ["on", "off"]);
  const reduced = useSyncExternalStore(subscribe, prefersStill, () => true);
  const still = reduced || effects === "off";
  const region = useRef<HTMLElement>(null);
  const drag = useRef<{ x: number; y: number; id: number } | null>(null);
  const swiped = useRef(false);
  const [failed, setFailed] = useState<number[]>([]);
  const [selected, setSelected] = useState(covers[0]?.id);
  const [outgoing, setOutgoing] = useState<Listing>();
  const [loaded, setLoaded] = useState<ReadonlySet<number>>(() => new Set());
  const [requested, setRequested] = useState<number>();
  const [paused, setPaused] = useState(false);
  const [inView, setInView] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pressed, setPressed] = useState(false);

  const items = covers.filter(item => !failed.includes(item.id));
  const index = Math.max(0, items.findIndex(item => item.id === selected));
  const current = items[index];
  const multiple = items.length > 1;
  const following = items[(index + 1) % items.length];
  const waiting = items.find(item => item.id === requested);
  const ready = multiple && loaded.has(current.id) && loaded.has(following.id);
  const playing = ready && !still && !paused && inView && !hovered && !focused && !pressed;
  // Keep the displayed link intact while a slow image loads. Only the next
  // candidate (or a specific manual request) is loaded ahead of the visitor.
  const preload = multiple ? waiting ?? (!still && inView ? following : undefined) : undefined;

  function show(item: Listing) {
    setOutgoing(!still && loaded.has(current.id) ? current : undefined);
    setSelected(item.id);
    setRequested(undefined);
  }
  function move(step: number) {
    if (!multiple) return;
    setPaused(true);
    const item = items[(index + step + items.length) % items.length];
    if (loaded.has(item.id) && (preload?.id === item.id || outgoing?.id === item.id)) show(item);
    else setRequested(item.id);
  }

  useEffect(() => {
    const element = region.current!;
    let visible = false;
    function sync() {
      setInView(visible && !document.hidden);
    }
    function release() {
      drag.current = null;
      setPressed(false);
    }
    function cancelFade() {
      setOutgoing(undefined);
    }
    const preference = matchMedia(motionQuery);
    preference.addEventListener("change", cancelFade);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    window.addEventListener("blur", release);
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    });
    observer.observe(element);
    document.addEventListener("visibilitychange", sync);
    return () => {
      observer.disconnect();
      preference.removeEventListener("change", cancelFade);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  const advance = useEffectEvent(() => {
    if (playing && !document.hidden && !drag.current) show(following);
  });
  useEffect(() => {
    if (!playing) return;
    const timer = window.setTimeout(advance, interval);
    return () => window.clearTimeout(timer);
  }, [playing, following?.id]);

  const question = t("home.headline");
  const emphasis = locale === "en" ? question.indexOf("like to borrow?") : -1;
  const href = current && `/listings/${current.id}`;
  const layers = [current, !still && outgoing, preload].filter(
    (item, i, list): item is Listing => !!item && list.findIndex(entry => entry && entry.id === item.id) === i,
  );
  return (
    <section ref={region} className="market-feature" aria-label={t("home.featuredItems")}
      data-framing={current ? "closeup" : "empty"}
      onMouseEnter={() => { if (matchMedia("(hover: hover)").matches) setHovered(true); }}
      onMouseLeave={() => setHovered(false)}
      onFocus={event => {
        if (event.target.closest("a")) setRequested(undefined);
        setFocused(true);
      }}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        setRequested(undefined);
        swiped.current = false;
        drag.current = { x: event.clientX, y: event.clientY, id: event.pointerId };
        setPressed(true);
      }}
      onPointerUp={event => {
        const start = drag.current;
        if (!start || start.id !== event.pointerId) return;
        drag.current = null;
        setPressed(false);
        const dx = event.clientX - start.x;
        if (event.pointerType !== "mouse" && Math.abs(dx) > 44 && Math.abs(dx) > Math.abs(event.clientY - start.y) * 1.5) {
          swiped.current = true;
          move(dx < 0 ? 1 : -1);
        }
      }}
      onClickCapture={event => {
        if (swiped.current && event.detail) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      {current && (
        <Link className="market-feature-photo" href={href} tabIndex={-1} aria-label={current.title} draggable={false}>
          {layers.map(item => {
            const active = item.id === current.id;
            const leaving = item.id === outgoing?.id && !active;
            return (
              <span key={item.id} data-plane={active ? "current" : leaving ? "leaving" : "next"}
                aria-hidden={!active} onAnimationEnd={event => {
                  if (leaving && event.target === event.currentTarget) setOutgoing(undefined);
                }}>
                <Image fill sizes="100vw" loading="eager" fetchPriority={active ? "high" : "low"}
                  src={item.media[0].url} alt={active ? item.title : ""} draggable={false}
                  data-active={active} data-listing-cover={active ? "hero" : undefined}
                  onLoad={event => {
                    const image = event.currentTarget;
                    const ratio = image.naturalWidth / image.naturalHeight;
                    image.dataset.shape = ratio < .8 ? "portrait" : ratio > 1.45 ? "wide" : "square";
                    setLoaded(ids => ids.has(item.id) ? ids : new Set(ids).add(item.id));
                    if (!active && !leaving && !drag.current && requested === item.id) show(item);
                  }}
                  onError={() => setFailed(ids => [...ids, item.id])}
                />
              </span>
            );
          })}
        </Link>
      )}
      <div className="market-feature-copy">
        <h1 className="page-title">
          {emphasis < 0 ? question : (
            <>{question.slice(0, emphasis)}<em>{question.slice(emphasis)}</em></>
          )}
        </h1>
        {current ? (
          <div aria-live={playing ? "off" : "polite"} aria-atomic="true">
            <p key={current.id} className="feature-caption">
              {multiple && <span className="sr-only">{t("home.position", { position: index + 1, count: items.length })} </span>}
              <bdi>{current.title}</bdi>
              <span aria-hidden="true">·</span>
              <span>{formatMoney(locale, current.price)} {t("home.day")}</span>
            </p>
          </div>
        ) : <p>{covers.length ? t("listing.noPhoto") : t("home.stationCopy")}</p>}
        <div className="feature-actions">
          {current && (
            <Link href={href} className="action-primary" data-feature-link="">
              {t("editor.view")} <span aria-hidden="true">→</span>
            </Link>
          )}
          <DiscoveryLink href="#records" className={current ? "feature-explore" : "action-primary"}>
            {t("home.explore")} <span aria-hidden="true">↗</span>
          </DiscoveryLink>
        </div>
      </div>
      {multiple && (
        <div className="feature-controls">
          <button type="button" aria-label={t("home.previous")} onClick={() => move(-1)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7" /></svg>
          </button>
          {!still && (
            <button type="button" aria-label={t(paused ? "home.resume" : "home.pause")}
              onClick={() => {
                // Explicit resume also works on touch browsers that focus the button.
                if (paused) setFocused(false);
                setPaused(!paused);
              }}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                {paused ? <path d="m7 4 12 8-12 8Z" fill="currentColor" /> : <path d="M8 5v14m8-14v14" strokeWidth="3.5" />}
              </svg>
            </button>
          )}
          <button type="button" aria-label={t("home.next")} onClick={() => move(1)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
          </button>
        </div>
      )}
    </section>
  );
}
