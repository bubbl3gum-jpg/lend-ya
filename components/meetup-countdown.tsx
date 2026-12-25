"use client";

import { useEffect, useMemo, useState } from "react";
import { countdownParts, type Appointment } from "@/lib/meetup/appointment";
import { formatRentalTime } from "@/lib/booking-time";
import { useLocale } from "./i18n/locale";
import styles from "./meetup-guide.module.css";

export function MeetupCountdown({
  appointment,
  asOf,
  compact = false,
}: {
  appointment: Appointment;
  asOf: number;
  compact?: boolean;
}) {
  const { locale } = useLocale();
  const zh = locale === "zh-TW";
  const pickup = appointment.stage === "PICKUP";
  const at = Date.parse(appointment.at);
  const scheduledTime = useMemo(() => formatRentalTime(appointment.at, locale), [appointment.at, locale]);
  const [clock, setClock] = useState(asOf);

  useEffect(() => {
    // Advance a server sample locally. Never submit an action from a timer.
    const offset = asOf - Date.now();
    let timeout: number;
    function update() {
      clearTimeout(timeout);
      if (document.hidden) return;
      const now = Date.now() + offset;
      setClock(now);
      timeout = window.setTimeout(update, countdownParts(at, now, compact).next);
    }
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", update);
    };
  }, [at, asOf, compact]);

  const { phase, days, time } = countdownParts(at, Math.max(clock, asOf), compact);
  const [hours, minutes] = time.split(":").map(Number);
  const duration = compact
    ? (hours ? hours + (zh ? " 小時 " : "h ") : "") + minutes + (zh ? " 分鐘" : " min")
    : time;
  const labels = zh
    ? pickup
      ? { until: "距離取件", now: "取件時間到了", since: "已過預定取件時間" }
      : { until: "距離歸還", now: "歸還時間到了", since: "已過預定歸還時間" }
    : pickup
      ? { until: "Pickup in", now: "Pickup time", since: "Since scheduled pickup" }
      : { until: "Return in", now: "Return time", since: "Since scheduled return" };
  return (
    <div
      className={compact ? styles.compact : styles.countdown}
      lang={locale}
      data-meetup-clock={appointment.stage}
    >
      <span>{labels[phase]}</span>
      {phase !== "now" && (
        <strong role="timer" aria-live="off" aria-label={labels[phase]}>
          {days > 0 && days + (zh ? " 天 " : "d ")}
          {duration}
        </strong>
      )}
      {!compact && <time dateTime={appointment.at}>{scheduledTime}</time>}
    </div>
  );
}
