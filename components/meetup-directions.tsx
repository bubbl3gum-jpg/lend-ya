"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale } from "./i18n/locale";
import type { MeetingPoint } from "@/lib/meetup/counter";
import { MeetingPointCard } from "./meeting-point";
import { network } from "@/lib/mrt/network";
import { compassHeading, directionToStation, mapLinks, normalize, type Pin } from "@/lib/meetup/guidance";
import styles from "./meetup-guide.module.css";

type Reading = ReturnType<typeof directionToStation> | { kind: "waiting" | "unavailable" | "off" };

function StationCompass({ pin, counter }: { pin: Pin; counter: boolean }) {
  const zh = useLocale().locale === "zh-TW";
  const [reading, setReading] = useState<Reading>({ kind: "off" });
  const [heading, setHeading] = useState<number | null>(null);
  const cleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanup.current?.(), []);

  function start() {
    if (cleanup.current || document.hidden) return;
    let watch: number | undefined, stale: number, headingExpiry: number;
    let closed = false;
    function stop() {
      closed = true;
      if (watch !== undefined) navigator.geolocation.clearWatch(watch);
      clearTimeout(expiry);
      clearTimeout(stale);
      clearTimeout(headingExpiry);
      window.removeEventListener("deviceorientationabsolute", orient);
      window.removeEventListener("deviceorientation", orient);
      window.removeEventListener("pagehide", end);
      document.removeEventListener("visibilitychange", hide);
      cleanup.current = null;
    }
    function end() {
      stop();
      setHeading(null);
      setReading({ kind: "off" });
    }
    function hide() {
      if (document.hidden) end();
    }
    function failed() {
      if (closed) return;
      stop();
      setHeading(null);
      setReading({ kind: "unavailable" });
    }
    function orient(event: Event) {
      if (closed) return;
      const sample = event as DeviceOrientationEvent;
      if (!sample.absolute && !("webkitCompassHeading" in sample)) return;
      const next = compassHeading(sample, window.screen.orientation?.angle ?? window.orientation ?? 0);
      setHeading(next === null ? null : Math.round(next / 3) * 3);
      clearTimeout(headingExpiry);
      headingExpiry = window.setTimeout(() => setHeading(null), 5000);
    }
    function listen() {
      if (closed) return;
      window.addEventListener("deviceorientationabsolute", orient);
      window.addEventListener("deviceorientation", orient);
    }
    cleanup.current = end;
    setReading({ kind: "waiting" });
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", end);
    const expiry = window.setTimeout(end, 10 * 60_000);
    try {
      if (!navigator.geolocation) return failed();
      watch = navigator.geolocation.watchPosition(
        (position) => {
          if (closed) return;
          const now = Date.now();
          setReading(directionToStation(pin, position, now));
          clearTimeout(stale);
          stale = window.setTimeout(
            () => setReading({ kind: "weak" }),
            Math.max(0, position.timestamp + 30_000 - now),
          );
        },
        (error) => {
          if (closed) return;
          // A watch may resume immediately after POSITION_UNAVAILABLE or TIMEOUT.
          // Clear the last bearing while waiting. Permission denial ends the watch.
          if (error.code !== 2 && error.code !== 3) return failed();
          clearTimeout(stale);
          setReading({ kind: "weak" });
        },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
      );
    } catch {
      return failed();
    }
    // iOS requires this request inside the click. No heading means text only.
    const sensor = window.DeviceOrientationEvent as typeof DeviceOrientationEvent & {
      requestPermission?: (absolute?: boolean) => Promise<string>;
    };
    if (sensor?.requestPermission) {
      try {
        void sensor
          .requestPermission(true)
          .then((result) => {
            if (result === "granted") listen();
          })
          .catch(() => {});
      } catch {
        /* Map links and cardinal directions remain usable. */
      }
    } else listen();
  }

  const running = reading.kind !== "off" && reading.kind !== "unavailable";
  const links = mapLinks(pin);
  const compass = zh
    ? ["北", "東北", "東", "東南", "南", "西南", "西", "西北"]
    : ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const direction = reading.kind === "direction" && compass[Math.round(reading.angle / 45) % 8];
  return (
    <>
      <p>
        <strong>
          {counter ? (zh ? "詢問處定位點" : "Information counter pin") : zh ? "車站定位點" : "Station pin"}
        </strong>
        {" · "}
        {zh ? "地圖不會顯示閘門或所在樓層。" : "Maps cannot tell which floor or side of the gates you’re on."}
      </p>
      <div className={styles.links}>
        <a target="_blank" rel="noopener noreferrer" href={links.google}>
          Google Maps ↗
        </a>
        <a target="_blank" rel="noopener noreferrer" href={links.apple}>
          Apple Maps ↗
        </a>
      </div>
      <p>
        {zh
          ? "戶外指南針只在本機使用定位，最長 10 分鐘。關閉指引或離開分頁即停止。"
          : "The outdoor compass uses your location on this device for up to 10 minutes. It stops when you close the guide or leave this tab."}
      </p>
      {reading.kind === "direction" && (
        <div className={styles.reading}>
          {heading !== null && (
            <svg aria-hidden="true" width="52" height="52" viewBox="0 0 52 52">
              <circle cx="26" cy="26" r="25" fill="none" stroke="currentColor" />
              <path
                transform={`rotate(${normalize(reading.angle - heading)} 26 26)`}
                d="M26 8 37 40 26 33 15 40Z"
                fill="currentColor"
              />
            </svg>
          )}
          <div>
            <strong>
              {zh ? `往${direction}方約 ${reading.metres} 公尺` : `About ${reading.metres} m · ${direction}`}
            </strong>
            <p>{zh ? "直線方向，請依現場標示行走。" : "Straight-line direction. Follow posted signs."}</p>
            {heading === null && <p>{zh ? "無法取得手機朝向。" : "Compass heading unavailable."}</p>}
          </div>
        </div>
      )}
      {reading.kind === "waiting" && <p role="status">{zh ? "正在取得位置…" : "Finding your position…"}</p>}
      {reading.kind === "weak" && (
        <p role="status">
          {zh
            ? "定位不夠準確，請依站內標示行走。正在等候較準確的定位。"
            : "Location is imprecise. Follow station signs while waiting for a better signal."}
        </p>
      )}
      {reading.kind === "near" && (
        <p role="status">
          {zh ? "已接近車站定位點，請確認樓層與閘門。" : "Near the pin. Check the floor and gate signs."}
        </p>
      )}
      {reading.kind === "unavailable" && (
        <p role="status">
          {zh ? "無法定位，仍可使用地圖連結。" : "Location unavailable. You can still use the map links."}
        </p>
      )}
      <button
        type="button"
        className="action-secondary justify-center"
        onClick={() => (running ? cleanup.current?.() : start())}
      >
        {running ? (zh ? "停止導航" : "Stop directions") : zh ? "開啟戶外指南針" : "Start outdoor compass"}
      </button>
    </>
  );
}

export function MeetupDirections({
  stationId,
  point,
  radius,
}: {
  stationId: string | null;
  point?: MeetingPoint | null;
  radius: number;
}) {
  const { locale } = useLocale();
  const zh = locale === "zh-TW";
  const [open, setOpen] = useState(false);
  const station = network.stations.find((s) => s.id === stationId);
  const verified = point && point.active && !point.superseded ? point.details.pin : null;
  const pin =
    verified ??
    (station?.latitude != null && station.longitude != null
      ? { latitude: station.latitude, longitude: station.longitude }
      : null);
  return (
    <>
      {point && (!open || point.superseded) && <MeetingPointCard point={point} zh={zh} />}
      <details className={styles.guide} lang={locale} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>{zh ? "前往車站與會合指引" : "Station directions & meeting tips"}</summary>
        {open && (
          <div className={styles.body}>
            {point && !point.superseded ? (
              <MeetingPointCard point={point} zh={zh} routes />
            ) : (
              <>
                <p>
                  <strong>{zh ? "出閘前" : "Before tapping out"}</strong>{" "}
                  {zh
                    ? "先在聊天室確認樓層、出口編號及是哪一個詢問處。請在閘門外的非付費區等候，避免擋住通道。"
                    : "Agree in chat on the floor, exit number and which information counter (詢問處) to use. Meet on the unpaid side, clear of the gates."}
                </p>
                <p>
                  <strong>{zh ? "步行前往" : "Arriving on foot"}</strong>{" "}
                  {zh
                    ? "從約好的入口進站，留在非付費區。車站定位點無法指出正確的閘門。"
                    : "Use the agreed entrance and stay outside the fare gates. The station pin cannot identify a counter or floor."}
                </p>
              </>
            )}
            {station?.latitude != null && (
              <p>
                {zh
                  ? `報到範圍為車站定位點周圍 ${radius} 公尺。定位精度也會影響報到結果，抵達後請自行報到。`
                  : `Check-in uses a ${radius} m area around the station pin. GPS accuracy also matters. Tap “I've Arrived” separately when you get there.`}
              </p>
            )}
            {pin ? (
              <StationCompass key={pin.latitude + "/" + pin.longitude} pin={pin} counter={!!verified} />
            ) : (
              <p>
                {zh
                  ? "此站缺少經確認的座標，請使用站內標示並聯絡對方。"
                  : "No verified station pin. Use posted signs and contact the other person."}
              </p>
            )}
          </div>
        )}
      </details>
    </>
  );
}
