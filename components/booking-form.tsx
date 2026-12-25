"use client";

import { DocumentLedger, type DocumentationReview } from "@/components/documentation-agreement";
import { useLocale } from "@/components/i18n/locale";
import { agreementText } from "@/lib/i18n/agreement";
import { useEffect, useRef, useState } from "react";
import { calendarText } from "@/lib/i18n/booking-calendar";
import { formatMoney } from "@/lib/i18n/core";
import { BookingCalendar, type CalendarAvailability, type RentalRange } from "./booking-calendar";
import styles from "./booking-calendar.module.css";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { taipeiInputInstant, formatRentalTime, formatRentalPeriod } from "@/lib/booking-time";
import { bookingPolicyError, type BookingPolicy } from "@/lib/booking-policy";
import { DEPOSIT_DISCOUNT_PERCENT } from "@/lib/trust/policy";
import { formatCredits } from "@/lib/wallet/types";

import { Disclosure } from "./contextual-ui";
import { DailyRateBreakdown } from "./rental-charges";
import { MRTStationSelector } from "./mrt/MRTStationSelector";
import { MeetingPointCard } from "./meeting-point";
import type { Counter } from "@/lib/meetup/counter";
import { stationLabel, type DatabaseStation } from "@/lib/mrt/network";

type BookingFormProps = {
  counters?: Counter[];
  policy: BookingPolicy;
  calendar: CalendarAvailability;
  rented: boolean;
  walletBilling?: boolean;
  documentationPilot?: boolean;
  listing: {
    id: number;
    title: string;
    dailyPrice: string;
    supportedStations: Array<{
      station: DatabaseStation;
    }>;
  };
};

export function BookingForm({ counters = [], listing, policy, calendar, rented, walletBilling = false, documentationPilot = false }: BookingFormProps) {
  const { locale, t } = useLocale();
  const docText = agreementText(locale);
  const text = calendarText(locale);
  const [documentation, setDocumentation] = useState<DocumentationReview | null>(null);
  const [ack, setAck] = useState("");
  const router = useRouter();
  const [dates, setDates] = useState<RentalRange>({
    pickup: { day: "", time: calendar.initialTime },
    return: { day: "", time: calendar.initialTime },
  });
  const startAt = dates.pickup.day + "T" + dates.pickup.time;
  const endAt = dates.return.day + "T" + dates.return.time;
  const [meetingStationId, setMeetingStationId] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const [quote, setQuote] = useState<{
    startAt: string;
    endAt: string;
    days: number;
    dailyPrice: string;
    totalPrice: string;
    deposit: string;
    standardDeposit?: string;
    walletEstimate?: {
      fee: string;
      days: number;
      extraHours: number;
      requiredBalance: string;
      canRequest: boolean;
    };
  } | null>(null);
  const [reviewed, setReviewed] = useState("");
  const selectedStation = listing.supportedStations.find(({ station }) => String(station.id) === meetingStationId)?.station;
  const [chosen,setChosen] = useState<number>();
  const options = counters.filter(c=>c.stationId===selectedStation?.id);
  const point = options.length === 1 ? options[0] : options.find(c=>c.id===chosen);
  const zh = locale === "zh-TW";
  const requestIdentity = useRef<{ selection: string; key: string; submitted: boolean } | null>(null);

  const selection = JSON.stringify({
    listingId: listing.id, startAt, endAt, meetingStationId, notes,
    canonicalStationId: selectedStation?.canonicalId, walletBilling, counterId:point?.id,
  });
  const hasReview = !!quote && reviewed === selection;
  const insufficient = hasReview && quote.walletEstimate?.canRequest === false;
  const canConfirm = hasReview && !insufficient;
  const needsAck = !!documentation && ack !== selection + documentation.contextId;
  const [pending, setPending] = useState<"review" | "confirm" | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  function clearReview() {
    setQuote(null);
    setDocumentation(null);
    setReviewed("");
    setAck("");
  }

  function edit() {
    // A quote may arrive after another edit, including a change back to the
    // original values. Abort it and also check its identity after awaiting.
    active.current?.abort();
    active.current = null;
    setPending(null);
    setError("");
    clearReview();
  }

  async function request(confirm: boolean) {
    if (active.current || (confirm && (!canConfirm || needsAck))) return;
    const operation = new AbortController();
    let navigating = false;
    active.current = operation;
    setError("");
    setPending(confirm ? "confirm" : "review");

    try {
      const startInstant = taipeiInputInstant(startAt);
      const endInstant = taipeiInputInstant(endAt);
      if (!startInstant || !endInstant) throw new Error("Enter valid Taipei booking dates and times.");
      const invalid = bookingPolicyError(new Date(startInstant), new Date(endInstant), notes, policy);
      // A previous submission may have committed even if its response was lost.
      // Let the server resolve a same-key retry before applying current limits.
      if (invalid && !(requestIdentity.current?.selection === selection && requestIdentity.current.submitted))
        throw new Error(invalid);
      if (!selectedStation)
        throw new Error("Choose and confirm a meeting station.");
      if (options.length && !point) throw new Error(zh?"請選擇會合點。":"Choose which information counter to meet at.");
      if (requestIdentity.current?.selection !== selection)
        requestIdentity.current = { selection, key: crypto.randomUUID(), submitted: false };
      if (confirm) requestIdentity.current.submitted = true;
      const response = await fetch("/api/bookings", {
        method: "POST",
        signal: operation.signal,
        headers: {
          ...(documentationPilot ? { "X-Hustlen-Documentation-Agreement": "1" } : {}),
          "Content-Type": "application/json",
          "Idempotency-Key": requestIdentity.current.key,
        },
        body: JSON.stringify({
          listingId: listing.id,
          startAt: startInstant,
          endAt: endInstant,
          meetingStationId: Number(meetingStationId),
          canonicalStationId: selectedStation.canonicalId,
          counterId: point?.id,
          notes,
          quote: !confirm,
          ...(confirm && documentation ? {
            documentation: {
              contextId: documentation.contextId,
              versionId: documentation.document.versionId,
              acknowledged: true,
            },
          } : {}),
          ...(confirm && quote
            ? {
                expectedQuote: `${quote.dailyPrice}:${quote.totalPrice}:${quote.deposit}`,
              }
            : {}),
        }),
      });

      const result = await response.json();
      if (active.current !== operation) return;
      if (!response.ok) {
        // A definitive client error permits a new quote. Network/5xx failures
        // can hide a committed write, so retain the exact submission for replay.
        if (response.status < 500 && requestIdentity.current)
          requestIdentity.current.submitted = false;
        if (result.code?.startsWith("DOCUMENTATION_")) throw new Error(docText.changed);
        if (result.code === "STATION_UNAVAILABLE") {
          setMeetingStationId("");
          router.refresh();
        }
        throw new Error(result.error || "Unable to create booking request.");
      }

      if (!confirm) {
        if (!result.quote || result.quote.startAt !== startInstant || result.quote.endAt !== endInstant ||
            result.quote.meetingStationId !== selectedStation.id)
          throw new Error("These terms do not match your selection. Review the request again.");
        const estimate = result.quote.walletEstimate;
        if (walletBilling !== !!estimate || (estimate &&
            (typeof estimate.canRequest !== "boolean" || typeof estimate.requiredBalance !== "string" ||
              !/^\d+(?:\.\d{1,2})?$/.test(estimate.requiredBalance))))
          throw new Error("Billing availability changed. Refresh the listing and try again.");
        setQuote(result.quote);
        setDocumentation(result.documentationReview ?? null);
        setAck("");
        setReviewed(selection);
        return;
      }
      if (!result.booking?.id) throw new Error("Unable to confirm the booking. Retry this request.");
      router.push(`/bookings/${result.booking.id}`);
      router.refresh();
      // Keep confirmation locked until navigation finishes.
      navigating = true;
    } catch (err) {
      if (active.current !== operation) return;
      const message =
        err instanceof Error
          ? err.message
          : "Unable to create booking request.";
      setError(message);
      if (!requestIdentity.current?.submitted) clearReview();
    } finally {
      if (!navigating && active.current === operation) {
        active.current = null;
        setPending(null);
      }
    }
  }

  const money = (value: string) => walletBilling
    ? t("wallet.amount", { amount: formatCredits(value, locale) })
    : formatMoney(locale, value);
  const daily = money(hasReview ? quote.dailyPrice : listing.dailyPrice);

  return (
    <form onSubmit={event => event.preventDefault()}
      className={`rental-request rounded-2xl border border-line ${styles.form}`}>
      <p className={styles.listing}><bdi>{listing.title}</bdi></p>
      <h3 className="section-title" lang={locale}>{text.question}</h3>
      <fieldset disabled={pending === "confirm"} className="rental-fields">
        <BookingCalendar calendar={calendar} rented={rented} value={dates}
          onChange={next => { edit(); setDates(next); }} />
        <div className={styles.details}>
          <MRTStationSelector
            mode="borrower"
            stations={listing.supportedStations.map((s) => s.station)}
            selectedIds={meetingStationId ? [Number(meetingStationId)] : []}
            onChange={ids => {
              const next = ids[0] ? String(ids[0]) : "";
              if (next !== meetingStationId) { edit(); setChosen(undefined); setMeetingStationId(next); }
            }}
          />
          {options.length > 1 && (
            <fieldset className={styles.counterChoices} lang={locale}>
              <legend>{zh ? "選擇取件與歸還的詢問處" : "Information counter for pickup and return"}</legend>
              {options.map(({ id, details }) => (
                <label key={id}>
                  <input type="radio" name="counterId" value={id} checked={point?.id === id}
                    onChange={() => { edit(); setChosen(id); }} />
                  <span>
                    <strong>{zh ? details.nameZh : details.name}</strong>
                    <br />{details.floor} · {details.exits}
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {point && <MeetingPointCard point={point} zh={zh} routes/>}
          <label>
            Notes
            <textarea value={notes} onChange={event => { edit(); setNotes(event.target.value); }}
              rows={1} maxLength={policy.maxNotesUnits} aria-describedby="booking-notes-limit"
              placeholder="Optional pickup details" />
          </label>
          <p id="booking-notes-limit" className="text-sm text-muted">
            Notes: {notes.length}/{policy.maxNotesUnits} text units. Spaces count; an emoji may use two.
          </p>
        </div>
      </fieldset>
      <div className={styles.amount} lang={locale} aria-live="polite">
        {hasReview ? <>
          <span>{quote.walletEstimate ? text.requiredBalance :
            locale === "zh-TW" ? `${quote.days} 天 × ${daily}` :
              `${quote.days} ${quote.days === 1 ? "day" : "days"} × ${daily}`}</span>
          <strong>{money(quote.walletEstimate?.requiredBalance ?? quote.totalPrice)}</strong>
        </> : <>
          <span>{daily} / {text.daily}</span>
          <small>{text.total}</small>
        </>}
      </div>
      {hasReview ? (
        <div
          data-motion="enter"
          className="mb-4 rounded-xl bg-wash p-4 text-sm tabular-nums"
          aria-live="polite"
        >
          <h4 className="mb-2 font-semibold">Request summary</h4>
          <p>{formatRentalPeriod(quote.startAt, quote.endAt)}</p>
          {point && <MeetingPointCard point={point} zh={zh}/>}

          <p>Meeting station: {selectedStation ? stationLabel(selectedStation) : "Station unavailable"}</p>
          {quote.walletEstimate ? (
            <div className="mt-3 space-y-2 border-t border-line py-3">
              <p className="font-semibold">{text.walletSummary}</p>
              {Number(quote.deposit) > 0 ? (
                <p>
                  <strong>{zh ? "押金" : "Deposit"} · {money(quote.deposit)}</strong>{" "}
                  {quote.standardDeposit && (
                    <span className="font-medium text-brand">
                      {zh ? `依信任分數折抵 ${DEPOSIT_DISCOUNT_PERCENT}%，原押金為 ${money(quote.standardDeposit)}。`
                        : `Your trust score reduced the deposit by ${DEPOSIT_DISCOUNT_PERCENT}% from ${money(quote.standardDeposit)}.`}{" "}
                    </span>
                  )}
                  {text.hold}
                </p>
              ) : (
                <p>{zh ? "無須押金。" : "No deposit required."}</p>
              )}
              <p>
                <strong>{zh ? "預估租金" : "Estimated rental fee"} · {money(quote.walletEstimate.fee)}</strong>{" "}
                {text.rent}
              </p>
              {insufficient && (
                <p role="alert" className="text-danger">
                  {text.insufficient}{" "}
                  <Link className="underline" href="/account/wallet">{text.viewWallet}</Link>
                </p>
              )}
            </div>
          ) : (
            <>
              <p>Rental fee: {`$${quote.totalPrice}`}</p>
              <p>Deposit: {`$${quote.deposit}`} · {Number(quote.deposit) === 0 ? "No deposit required" : "Not collected"}</p>
            </>
          )}
          {quote.walletEstimate ? (
            <DailyRateBreakdown days={quote.walletEstimate.days} extraHours={quote.walletEstimate.extraHours} dailyPrice={quote.dailyPrice} />
          ) : (
            <Disclosure title="Daily rate breakdown">
              <p>{quote.days} billable days × {`$${quote.dailyPrice}`} per day</p>
            </Disclosure>
          )}
        </div>
      ) : null}
      {documentation && canConfirm && (
        <div lang={locale}>
          <p>{docText.expiry}: {formatRentalTime(documentation.expiresAt, locale)}</p>
          <DocumentLedger document={documentation.document} digest={documentation.contentDigest}
            mediaQuery={`contextId=${documentation.contextId}`} />
          <label className="flex gap-2 py-3">
            <input type="checkbox" checked={!needsAck} disabled={pending === "confirm"}
              onChange={e => setAck(e.target.checked ? selection + documentation.contextId : "")} />
            {docText.ack}
          </label>
        </div>
      )}
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}

      <button key={canConfirm ? "confirm" : "review"} type="button"
        data-motion={pending ? "progress" : undefined}
        disabled={!!pending || (canConfirm && needsAck)}
        onClick={() => request(canConfirm)}
        className={`action-primary w-full disabled:cursor-not-allowed disabled:opacity-60 ${styles.action}`}>
        {pending ? "Loading..." : insufficient ? text.recheck : hasReview
          ? "Confirm and submit request"
          : <span lang={locale}>{text.review}</span>}
      </button>
      <p className="mt-3 text-sm text-muted">
        All rental times are Asia/Taipei (UTC+08:00). Maximum {policy.maxDurationDays} days.{" "}
        {walletBilling ? "Each started hour costs 1/24 of the daily price." : "Partial days round up."}
      </p>
    </form>
  );
}
