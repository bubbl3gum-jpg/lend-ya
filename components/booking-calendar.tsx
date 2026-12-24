"use client";

import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { shiftDays, shiftMonths, type bookingCalendar } from "@/lib/booking-calendar";
import { calendarText } from "@/lib/i18n/booking-calendar";
import { useLocale } from "./i18n/locale";
import styles from "./booking-calendar.module.css";

type Endpoint = "pickup" | "return";
export type RentalRange = Record<Endpoint, { day: string; time: string }>;
export type CalendarAvailability = ReturnType<typeof bookingCalendar>;

type Props = {
  calendar: CalendarAvailability;
  rented: boolean;
  value: RentalRange;
  onChange: (value: RentalRange) => void;
};

const validTime = /^([01]\d|2[0-3]):[0-5]\d$/;

function TimeEditor({ endpoint, time, onChange, close }: {
  endpoint: Endpoint;
  time: string;
  onChange: (time: string) => void;
  close: () => void;
}) {
  const { locale } = useLocale();
  const text = calendarText(locale);
  const parts = time.split(":");
  const padded = parts.map(part => part.length === 1 ? "0" + part : part).join(":");
  const valid = validTime.test(padded);
  function done() {
    if (!valid) return;
    if (time !== padded) onChange(padded);
    close();
  }
  function field(index: number) {
    const label = text[endpoint] + (locale === "en" ? " " : "") + (index ? text.minute : text.hour);
    const limit = index ? 60 : 24;
    function update(value: string) {
      if (!/^\d{0,2}$/.test(value)) return;
      const next = [...parts];
      next[index] = value;
      onChange(next.join(":"));
    }
    return (
      <input type="text" inputMode="numeric" autoComplete="off" maxLength={2}
        aria-label={label} value={parts[index]}
        aria-invalid={!parts[index] || Number(parts[index]) >= limit}
        onFocus={event => event.target.select()}
        onChange={event => update(event.target.value)}
        onBlur={() => { if (parts[index].length === 1) update("0" + parts[index]); }}
        onKeyDown={event => {
          if (event.key === "Enter") {
            event.preventDefault();
            done();
          }
          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            const delta = event.key === "ArrowUp" ? 1 : -1;
            update(String((Number(parts[index]) + delta + limit) % limit).padStart(2, "0"));
          }
        }}
      />
    );
  }
  return (
    <div className={styles.editor} data-motion="notice" role="group" aria-label={text[endpoint]}
      onKeyDown={event => { if (event.key === "Escape") close(); }}>
      <span>{text[endpoint]} · {text.time}</span>
      <div>{field(0)}<span aria-hidden="true">:</span>{field(1)}</div>
      <button type="button" className="action-secondary" disabled={!valid} onClick={done}>{text.done}</button>
      {!valid && <small role="status" className="text-danger">{text.invalidTime}</small>}
    </div>
  );
}

export function BookingCalendar({ calendar, rented, value, onChange }: Props) {
  const { locale } = useLocale();
  const text = calendarText(locale);
  const { pickup, return: handback } = value;
  const { today, blocked } = calendar;
  const [cursor, setCursor] = useState(today);
  const [editing, setEditing] = useState<Endpoint | null>(null);
  const dayButton = useRef<HTMLButtonElement>(null);
  const editingButton = useRef<HTMLButtonElement>(null);
  const moveFocus = useRef(false);
  const month = cursor.slice(0, 7);
  const first = month + "-01";
  const offset = new Date(first).getUTCDay();
  const count = new Date(Date.UTC(Number(first.slice(0, 4)), Number(first.slice(5, 7)), 0)).getUTCDate();
  const days = Array.from({ length: count }, (_, i) => month + "-" + String(i + 1).padStart(2, "0"));
  const selectingReturn = !!pickup.day && (editing === "return" || (!editing && !handback.day));

  const { fullDate, shortDate, title } = useMemo(() => ({
    fullDate: new Intl.DateTimeFormat(locale, { dateStyle: "full", timeZone: "UTC" }),
    shortDate: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" }),
    title: new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }),
  }), [locale]);
  function formattedTime(time: string) {
    if (!validTime.test(time)) return "–";
    const [hour, minute] = time.split(":");
    if (locale !== "en") return time;
    return (Number(hour) % 12 || 12) + (minute === "00" ? "" : ":" + minute) + (Number(hour) < 12 ? " AM" : " PM");
  }
  function blockedRange(day: string, returning = selectingReturn || (!editing && handback.day === day)) {
    // A return at exactly midnight may touch a confirmed booking's start.
    return blocked.find(({ from, until, atMidnight }) =>
      day >= from && day < until &&
      !(day === from && atMidnight && pickup.day < from && returning));
  }
  function unavailable(day: string) {
    return rented || day < today || !!blockedRange(day);
  }
  const tabStop = !unavailable(cursor) ? cursor : days.find(day => !unavailable(day));

  useLayoutEffect(() => {
    if (moveFocus.current) {
      dayButton.current?.focus();
      moveFocus.current = false;
    }
  }, [cursor]);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, day: string) {
    const weekday = new Date(day).getUTCDay();
    let next: string;
    switch (event.key) {
      case "ArrowLeft": next = shiftDays(day, -1); break;
      case "ArrowRight": next = shiftDays(day, 1); break;
      case "ArrowUp": next = shiftDays(day, -7); break;
      case "ArrowDown": next = shiftDays(day, 7); break;
      case "Home": next = shiftDays(day, -weekday); break;
      case "End": next = shiftDays(day, 6 - weekday); break;
      case "PageUp": next = shiftMonths(day, event.shiftKey ? -12 : -1); break;
      case "PageDown": next = shiftMonths(day, event.shiftKey ? 12 : 1); break;
      default: return;
    }
    event.preventDefault();
    if (rented || next === day || next.startsWith("+")) return;
    // Skip an entire reservation at a time even for long unavailable periods.
    for (let range = blockedRange(next); range; range = blockedRange(next)) {
      next = next > day ? range.until : shiftDays(range.from, -1);
    }
    if (next < today || next === cursor) return;
    moveFocus.current = true;
    setCursor(next);
  }

  function selectDay(day: string) {
    // A valid midnight return boundary isn't also a valid new pickup.
    if (!selectingReturn && blockedRange(day, false)) return;
    setCursor(day);
    if (selectingReturn && day >= pickup.day) {
      onChange({ ...value, return: { ...handback, day } });
    } else {
      onChange({
        pickup: { ...pickup, day },
        return: { ...handback, day: editing === "pickup" && handback.day >= day ? handback.day : "" },
      });
    }
    setEditing(null);
  }

  function endpointButton(which: Endpoint) {
    const { day, time } = value[which];
    const separateTimes = pickup.time !== handback.time;
    const formatted = formattedTime(time);
    return (
      <button key={which} type="button" data-endpoint={which} aria-expanded={editing === which}
        aria-label={[text[which], day && fullDate.format(new Date(day)), formatted, text.city, text.edit].filter(Boolean).join(", ")}
        onClick={event => {
          editingButton.current = event.currentTarget;
          setEditing(editing === which ? null : which);
          if (day) setCursor(day);
        }}>
        {which === "pickup" && (
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
            <rect x="2.5" y="4" width="19" height="18" rx="4" />
            <path d="M7 2v4m10-4v4M3 10h18M8 14h3m-3 4h1" />
          </svg>
        )}
        <span>
          <span>{text[which]}</span>
          <strong>{day ? shortDate.format(new Date(day)) : text.choose}</strong>
          {separateTimes && <span>{formatted}</span>}
        </span>
        {which === "return" && <small>{!separateTimes && formatted + " · "}{text.city}</small>}
      </button>
    );
  }

  return (
    <div lang={locale}>
      <div className={styles.month}>
        <button type="button" aria-label={text.previous} disabled={month <= today.slice(0, 7)}
          onClick={() => setCursor(shiftMonths(first, -1))}>
          <svg width="10" height="16" fill="none" viewBox="0 0 10 16" aria-hidden="true"><path d="M9 1 2 8l7 7" stroke="currentColor" strokeWidth="1.7" /></svg>
        </button>
        <strong aria-live="polite">{title.format(new Date(first))}</strong>
        <button type="button" aria-label={text.next} disabled={month === "9999-12"}
          onClick={() => setCursor(shiftMonths(first, 1))}>
          <svg width="10" height="16" fill="none" viewBox="0 0 10 16" aria-hidden="true"><path d="m1 1 7 7-7 7" stroke="currentColor" strokeWidth="1.7" /></svg>
        </button>
      </div>
      <p className="sr-only" id="calendar-instructions">{text.instructions}</p>
      <div className={styles.days} key={month} data-motion="replace" role="group"
        aria-label={selectingReturn ? text.selectReturn : text.selectPickup} aria-describedby="calendar-instructions">
        {text.weekdays.map(label => <span key={label} aria-hidden="true">{label}</span>)}
        {Array.from({ length: offset }, (_, i) => <i key={i} aria-hidden="true" />)}
        {days.map((day, index) => {
          const start = day === pickup.day;
          const end = day === handback.day;
          const within = day > pickup.day && day < handback.day;
          const disabled = unavailable(day);
          const labels = [fullDate.format(new Date(day)), start && text.pickup, end && text.return, disabled && text.unavailable];
          return (
            <button type="button" data-date={day} key={day} disabled={disabled}
              ref={day === tabStop ? dayButton : null} tabIndex={day === tabStop ? 0 : -1}
              aria-current={day === today ? "date" : undefined}
              aria-label={labels.filter(Boolean).join(", ")} aria-pressed={start || end || within}
              data-band={within ? "middle" : start && handback.day && !end ? "start" : end && !start ? "end" : undefined}
              onClick={() => selectDay(day)} onKeyDown={event => navigate(event, day)}>
              <span data-endpoint-day={start || end || undefined}>{index + 1}</span>
            </button>
          );
        })}
      </div>
      <p role="status" className={rented ? "text-sm text-muted" : "sr-only"}>
        {rented ? text.awaitingReturn : <>
          {pickup.day && [text.pickup, fullDate.format(new Date(pickup.day)), formattedTime(pickup.time)].join(" ")}{" "}
          {handback.day && [text.return, fullDate.format(new Date(handback.day)), formattedTime(handback.time)].join(" ")}{" "}
          {editing || !handback.day ? (selectingReturn ? text.selectReturn : text.selectPickup) : text.city}
        </>}
      </p>
      <div className={styles.endpoints}>{endpointButton("pickup")}{endpointButton("return")}</div>
      {editing && (
        <TimeEditor key={editing} endpoint={editing} time={value[editing].time}
          onChange={time => onChange({ ...value, [editing]: { ...value[editing], time } })}
          close={() => { setEditing(null); editingButton.current?.focus(); }} />
      )}
    </div>
  );
}
