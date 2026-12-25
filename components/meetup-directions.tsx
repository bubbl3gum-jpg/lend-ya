"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale } from "./i18n/locale";
import type { MeetingPoint } from "@/lib/meetup/counter";
import { MeetingPointCard } from "./meeting-point";
import { network } from "@/lib/mrt/network";
import { compassHeading, directionToStation, mapLinks, normalize, type Pin } from "@/lib/meetup/guidance";
import styles from "./meetup-guide.module.css";

type Reading = Exclude<ReturnType<typeof directionToStation>, { kind: "weak" }>
  | { kind: "waiting" | "unavailable" | "denied" | "off" }
  | { kind: "weak"; reason: "timeout" | "stale" | "unavailable" }
  | { kind: "weak"; reason: "accuracy"; metres: number };

function locationHint(reading: Reading, zh: boolean) {
  if (reading.kind === "waiting") return zh ? "正在取得位置…" : "Finding your position…";
  if (reading.kind === "denied") return zh
    ? "定位權限已關閉。請允許瀏覽器和此網站使用精確位置，再試一次。"
    : "Location access was denied. Allow precise location for your browser and this site, then try again.";
  if (reading.kind === "unavailable") return zh
    ? "無法在此瀏覽器定位。請使用地圖或站內標示。"
    : "This browser can’t get a location. Use the maps or station signs.";
  if (reading.kind !== "weak") return null;
  switch (reading.reason) {
    case "accuracy":
      return zh
        ? `定位誤差約 ${reading.metres} 公尺，指南針需要 50 公尺以內。請開啟精確位置，或依站內標示前往。`
        : `Location is imprecise. Your phone estimates ±${reading.metres} m. The compass needs ±50 m or better. Enable precise location or follow station signs.`;
    case "stale":
      return zh ? "定位時間已過期，正在等候新位置。" : "The last reading is out of date. Waiting for a fresh location.";
    case "timeout":
      return zh ? "15 秒內未取得位置，正在重試。" : "No location fix after 15 seconds. Retrying…";
    case "unavailable":
      return zh ? "暫時無法取得位置，正在重試。" : "Your phone can’t determine its position yet. Retrying…";
  }
}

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
    function failed(denied = false) {
      if (closed) return;
      stop();
      setHeading(null);
      setReading({ kind: denied ? "denied" : "unavailable" });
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
          const result = directionToStation(pin, position, now);
          // Only add display context to an existing weak reading.
          if (result.kind === "weak") {
            const accuracy = position.coords.accuracy;
            setReading(Number.isFinite(accuracy) && accuracy > 50
              ? { kind: "weak", reason: "accuracy", metres: Math.ceil(accuracy) }
              : { kind: "weak", reason: "unavailable" });
          } else {
            setReading(result);
          }
          clearTimeout(stale);
          stale = window.setTimeout(
            () => setReading({ kind: "weak", reason: "stale" }),
            Math.max(0, position.timestamp + 30_000 - now),
          );
        },
        (error) => {
          if (closed) return;
          // A watch may resume immediately after POSITION_UNAVAILABLE or TIMEOUT.
          // Clear the last bearing while waiting. Permission denial ends the watch.
          if (error.code !== 2 && error.code !== 3) return failed(error.code === 1);
          clearTimeout(stale);
          setReading({ kind: "weak", reason: error.code === 3 ? "timeout" : "unavailable" });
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

  const running = reading.kind !== "off" && reading.kind !== "unavailable" && reading.kind !== "denied";
  const hint = locationHint(reading, zh);
  const links = mapLinks(pin);
  const compass = zh
    ? ["北", "東北", "東", "東南", "南", "西南", "西", "西北"]
    : ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const direction = reading.kind === "direction" && compass[Math.round(reading.angle / 45) % 8];
  return (
    <>
      <div className={styles.mapBlock}>
        <strong>{counter ? (zh ? "詢問處定位點" : "Counter pin") : zh ? "車站定位點" : "Station pin"}</strong>
        <p>{counter
          ? (zh ? "地圖只提供平面位置，請依現場樓層標示行走。" : "Use floor signs inside. Maps show horizontal position only.")
          : (zh ? "地圖及戶外指南針僅指向車站範圍，無法定位詢問處。" : "The pin marks the station area. Use signs to find the counter.")}</p>
        <div className={styles.links}>
          <a target="_blank" rel="noopener noreferrer" href={links.google}>Google Maps ↗</a>
          <a target="_blank" rel="noopener noreferrer" href={links.apple}>Apple Maps ↗</a>
        </div>
      </div>
      {reading.kind === "direction" && (
        <div className={styles.reading}>
          {heading !== null && (
            <svg aria-hidden="true" width="50" height="50" viewBox="0 0 52 52">
              <circle cx="26" cy="26" r="25" fill="none" stroke="currentColor" />
              <path transform={`rotate(${normalize(reading.angle - heading)} 26 26)`}
                d="M26 8 37 40 26 33 15 40Z" fill="currentColor" />
            </svg>
          )}
          <div>
            <strong>
              {zh ? `往${direction}方約 ${reading.metres} 公尺` : `About ${reading.metres} m · ${direction}`}
            </strong>
            <p>{zh ? "直線方向，請依現場標示行走。" : "Straight-line bearing. Follow posted paths."}</p>
            {heading === null && <p>{zh ? "無法取得手機朝向。" : "Compass heading unavailable."}</p>}
          </div>
        </div>
      )}
      {hint && <p className={styles.hint} role="status">{hint}</p>}
      {reading.kind === "near" && (
        <div className={styles.near} role="status">
          <strong>{zh ? "已接近定位點，請確認樓層與閘門" : "Near the pin · Check the floor and gates"}</strong>
          <p>{zh
            ? "請依詢問處標示找約好的閘門。抵達後請另外報到。"
            : "Follow the 詢問處 signs to the agreed gates. Tap “I've Arrived” separately."}</p>
        </div>
      )}
      <button type="button" className={styles.compass} onClick={() => (running ? cleanup.current?.() : start())}>
        <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
          <circle cx="12" cy="12" r="10" />
          {running ? <rect x="9" y="9" width="6" height="6" fill="currentColor" /> : <path d="m17 7-3.3 6.7L7 17l3.3-6.7Z" />}
        </svg>
        {running ? (zh ? "停止導航" : "Stop directions") : zh ? "開啟戶外指南針" : "Start outdoor compass"}
      </button>
      <p className={styles.note}>
        {zh
          ? "僅在本機使用定位，最長 10 分鐘。收起指引或離開分頁即停止。"
          : "Uses location on this device for up to 10 min. Close the guide or switch tabs to stop."}
      </p>
    </>
  );
}

// A generic example of the sign and fare gates, never a surveyed station layout.
function CounterExample({ zh }: { zh: boolean }) {
  return (
    <div className={styles.example}>
      <svg aria-hidden="true" viewBox="0 0 114 92" width="114" height="92" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
        <path d="M21 28v49h66V28M28 31v26m51-26v26M12 83h91M4 87h29m28 0h24" opacity=".55" />
        <path fill="var(--sheet)" d="M16 57h76v7H16zM21 64h66v15H21z"/>
        <path fill="var(--accent)" stroke="none" d="M43 57q0-9 11-9t11 9zm5-17a6 6 0 1 0 12 0 6 6 0 1 0-12 0"/>
        <path d="M27 68h54m-54 4h54M32 48h10l-2 9h-8z" opacity=".6"/>
        <g fill="var(--sheet)">
          <path d="M8 53h10l4 11v16H8zm80 0h10l4 11v16H88z" />
          <path d="M8 64h14m66 0h14" />
        </g>
        <path d="M92 58h4m-84 0h4" strokeWidth="3" />
        <rect x="10" y="3" width="88" height="26" rx="3" fill="#f5f6ef" stroke="#31658b"/>
        <g stroke="#184f81" strokeWidth="1.8">
          <circle cx="25" cy="16" r="9" />
          <path d="M22 14a3 3 0 1 1 5 2l-2 2v1m0 1v2"/>
        </g>
        <g stroke="none" fill="#184f81" fontWeight="700" textAnchor="middle">
          <text x="65" y="16" fontSize="12" lang="zh-TW">詢問處</text>
          <text x="65" y="25" fontSize="8">Information</text>
        </g>
      </svg>
      <div>
        <strong>{zh ? "找閘門旁的捷運詢問處" : "MRT information counter"}</strong>
        <p>{zh ? "認明閘門旁的「詢問處」標示。旅遊服務中心是另一個地點。" : "Find the 詢問處 sign by the gates. The visitor centre is separate."}</p>
      </div>
    </div>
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
  const agreed = point && !point.superseded;
  return (
    <div className={styles.guide} lang={locale}>
      {point && (!open || point.superseded) && <MeetingPointCard point={point} zh={zh} />}
      {!agreed && <CounterExample zh={zh} />}
      <details className="disclosure" onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round">
            <path d="m2 6 6-3 8 3 6-3v15l-6 3-8-3-6 3Zm6-3v15m8-12v15" />
          </svg>
          {pin ? (zh ? "地圖與戶外指南針" : "Maps & outdoor compass") : (zh ? "會合指引" : "Meeting tips")}
        </summary>
        {open && (
          <div className={styles.body}>
            {point && agreed ? (
              <MeetingPointCard point={point} zh={zh} routes />
            ) : (
              <p>{zh
                ? "出閘前請先在聊天室確認樓層及出口。步行抵達請使用約好的入口。雙方在閘門外的非付費區會合。"
                : "Agree on the floor and exit in chat before tapping out. Meet on the unpaid side of those gates."}</p>
            )}
            {pin ? (
              <StationCompass key={pin.latitude + "/" + pin.longitude} pin={pin} counter={!!verified} />
            ) : (
              <p>{zh ? "此站缺少經確認的座標，請依站內標示並聯絡對方。" : "No verified station pin. Follow the signs and contact the other person."}</p>
            )}
            {station?.latitude != null && (
              <p className={styles.checkIn}>
                {zh
                  ? `報到另行驗證。定位誤差範圍須在車站定位點周圍 ${radius} 公尺內。`
                  : `Check in separately. Your location, including GPS error, must fit within ${radius} m of the station pin.`}
              </p>
            )}
          </div>
        )}
      </details>
    </div>
  );
}
