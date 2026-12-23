"use client";

import {DocumentLedger,type DocumentationReview} from "@/components/documentation-agreement";
import {useLocale} from "@/components/i18n/locale";
import {agreementText} from "@/lib/i18n/agreement";
import { useRef, useState, type MouseEvent } from "react";
import { useRouter } from "next/navigation";
import { taipeiInputInstant, formatRentalTime, formatRentalPeriod } from "@/lib/booking-time";
import { bookingPolicyError, type BookingPolicy } from "@/lib/booking-policy";
import { DEPOSIT_DISCOUNT_PERCENT } from "@/lib/trust/policy";
import { formatCredits } from "@/lib/wallet/types";

import { Disclosure } from "./contextual-ui";
import { DailyRateBreakdown } from "./rental-charges";
import { MRTStationSelector } from "./mrt/MRTStationSelector";
import { stationLabel, type DatabaseStation } from "@/lib/mrt/network";

type BookingFormProps = {
  policy: BookingPolicy;
  walletBilling?: boolean;
  documentationPilot?:boolean;
  listing: {
    id: number;
    title: string;
    supportedStations: Array<{
      station: DatabaseStation;
    }>;
  };
};

// Opening is a pointer action. Keyboard focus and editing keep the native input behavior.
function openDatePicker(event: MouseEvent<HTMLLabelElement>) {
  const input = event.currentTarget.control;
  if (!(input instanceof HTMLInputElement) || typeof input.showPicker !== "function") return;
  try {
    input.focus();
    input.showPicker();
    event.preventDefault();
  } catch {
    // Browsers without an available picker retain their normal date editor.
  }
}

export function BookingForm({ listing, policy, walletBilling = false, documentationPilot=false }: BookingFormProps) {
  const {locale}=useLocale(),docText=agreementText(locale);
  const [documentation,setDocumentation]=useState<DocumentationReview|null>(null),[ack,setAck]=useState("");
  const router = useRouter();
  const [startAt, setStartAt] = useState("");
  const [endAt, setEndAt] = useState("");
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
    walletEstimate?: { fee: string; days: number; extraHours: number };
  } | null>(null);
  const [reviewed, setReviewed] = useState("");
  const selection = JSON.stringify({ startAt, endAt, meetingStationId, notes });
  const [loading, setLoading] = useState(false);
  const selectedStation = listing.supportedStations.find(({ station }) => String(station.id) === meetingStationId)?.station;
  const requestIdentity = useRef<{ selection: string; key: string; submitted: boolean } | null>(null);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if(documentation&&reviewed===selection&&ack!==selection+documentation.contextId)return;
    setLoading(true);

    try {
      const startInstant = taipeiInputInstant(startAt);
      const endInstant = taipeiInputInstant(endAt);
      if (!startInstant || !endInstant) throw new Error("Enter valid Taipei booking dates and times.");
      const invalid = bookingPolicyError(new Date(startInstant), new Date(endInstant), notes, policy);
      // A previous submission may have committed even if its response was lost.
      // Let the server resolve a same-key retry before applying current limits.
      if (invalid && !(requestIdentity.current?.selection === selection && requestIdentity.current.submitted))
        throw new Error(invalid);
      if (!meetingStationId)
        throw new Error("Choose and confirm a meeting station.");
      if (requestIdentity.current?.selection !== selection)
        requestIdentity.current = { selection, key: crypto.randomUUID(), submitted: false };
      if (reviewed === selection) requestIdentity.current.submitted = true;
      const response = await fetch("/api/bookings", {
        method: "POST",
        headers: { ...(documentationPilot?{"X-Hustlen-Documentation-Agreement":"1"}:{}),"Content-Type": "application/json", "Idempotency-Key": requestIdentity.current.key },
        body: JSON.stringify({
          listingId: listing.id,
          startAt: startInstant,
          endAt: endInstant,
          meetingStationId: Number(meetingStationId),
          canonicalStationId: selectedStation?.canonicalId,
          notes,
          quote: reviewed !== selection,
          ...(reviewed===selection&&documentation?{documentation:{contextId:documentation.contextId,versionId:documentation.document.versionId,acknowledged:true}}:{}),
          ...(reviewed === selection && quote
            ? {
                expectedQuote: `${quote.dailyPrice}:${quote.totalPrice}:${quote.deposit}`,
              }
            : {}),
        }),
      });

      const result = await response.json();
      if (!response.ok) {
        // A definitive client error permits a new quote. Network/5xx failures
        // can hide a committed write, so retain the exact submission for replay.
        if (response.status < 500 && requestIdentity.current)
          requestIdentity.current.submitted = false;
        if(result.code?.startsWith("DOCUMENTATION_")){setDocumentation(null);setAck("");setReviewed("");throw new Error(docText.changed);}
        if (result.code === "STATION_UNAVAILABLE") {
          setMeetingStationId("");
          setQuote(null);
          router.refresh();
        }
        throw new Error(result.error || "Unable to create booking request.");
      }

      if (result.quote) {
        if (Boolean(walletBilling) !== !!result.quote.walletEstimate)
          throw new Error("Billing availability changed. Refresh the listing and try again.");
        setQuote(result.quote);
        setDocumentation(result.documentationReview??null);setAck("");
        setReviewed(selection);
        return;
      }
      router.push(`/bookings/${result.booking.id}`);
      router.refresh();
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : "Unable to create booking request.";
      setError(message);
      if(!documentation && !requestIdentity.current?.submitted)setReviewed("");
    } finally {
      setLoading(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="rental-request rounded-2xl border border-line bg-surface p-6 shadow-sm"
    >
      <h3 className="mb-4 text-xl font-semibold text-ink">
        Request this rental
      </h3>

      <p className="mb-4 text-sm">
        All rental times are Asia/Taipei (UTC+08:00). Maximum {policy.maxDurationDays} days.{" "}
        {walletBilling ? "Each started hour costs 1/24 of the daily price." : "Partial days round up."}
      </p>
      <div className="space-y-4">
        <label onClick={openDatePicker} className="block cursor-pointer text-sm font-medium text-ink">
          Start date
          <input
            type="datetime-local"
            value={startAt}
            onChange={(event) => setStartAt(event.target.value)}
            className="mt-1 w-full rounded-xl border border-line px-3 py-2 focus:border-action"
            required
          />
        </label>

        <label onClick={openDatePicker} className="block cursor-pointer text-sm font-medium text-ink">
          End date
          <input
            type="datetime-local"
            value={endAt}
            onChange={(event) => setEndAt(event.target.value)}
            className="mt-1 w-full rounded-xl border border-line px-3 py-2 focus:border-action"
            required
          />
        </label>

        <MRTStationSelector
          mode="borrower"
          stations={listing.supportedStations.map((s) => s.station)}
          selectedIds={meetingStationId ? [Number(meetingStationId)] : []}
          onChange={(ids) => setMeetingStationId(ids[0] ? String(ids[0]) : "")}
        />

        <label className="block text-sm font-medium text-ink">
          Notes
          <textarea
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            rows={3}
            maxLength={policy.maxNotesUnits}
            aria-describedby="booking-notes-limit"
            className="mt-1 w-full rounded-xl border border-line px-3 py-2 focus:border-action"
            placeholder="Any pickup notes or preferences"
          />
        </label>
        <p id="booking-notes-limit" className="text-sm text-muted">
          Notes: {notes.length}/{policy.maxNotesUnits} text units. Spaces count; an emoji may use two.
        </p>
      </div>

      {quote && reviewed === selection ? (
        <div
          data-motion="enter"
          className="mt-4 rounded-xl bg-wash p-4 text-sm tabular-nums"
          aria-live="polite"
        >
          <h4 className="mb-2 font-semibold">Request summary</h4>
          <p>{formatRentalPeriod(quote.startAt, quote.endAt)}</p>
          <p>Meeting station: {selectedStation ? stationLabel(selectedStation) : "Station unavailable"}</p>
          {quote.walletEstimate ? (
            <div className="mt-3 space-y-2 border-t border-line py-3">
              <p className="font-semibold">Simulated wallet · No charge now</p>
              {Number(quote.deposit) > 0 ? (
                <p>
                  <strong>Deposit: {formatCredits(quote.deposit)} credits.</strong>{" "}
                  {quote.standardDeposit && (
                    <span className="font-medium text-brand">
                      Your trust score reduced the deposit by {DEPOSIT_DISCOUNT_PERCENT}% from {formatCredits(quote.standardDeposit)} credits.{" "}
                    </span>
                  )}
                  The hold starts when the owner accepts. We release it on
                  Admin approval or cancellation. Disputes pause billing.
                </p>
              ) : (
                <p>No deposit required.</p>
              )}
              <p>
                <strong>Estimated rental fee: {formatCredits(quote.walletEstimate.fee)} credits.</strong>{" "}
                We count time from verified pickup to verified return receipt.
                After completion, Admin approval pays the owner from your wallet.
              </p>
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
      {documentation&&reviewed===selection&&<div lang={locale}><p>{docText.expiry}: {formatRentalTime(documentation.expiresAt, locale)}</p><DocumentLedger document={documentation.document} digest={documentation.contentDigest} mediaQuery={`contextId=${documentation.contextId}`}/><label><input type="checkbox" checked={ack===selection+documentation.contextId} onChange={e=>setAck(e.target.checked?selection+documentation.contextId:"")}/>{docText.ack}</label></div>}
      {error ? <p role="alert" className="mt-4 text-sm text-danger">{error}</p> : null}

      <button
        type="submit"
        data-motion={loading ? "progress" : undefined}
        disabled={loading||(reviewed===selection&&!!documentation&&ack!==selection+documentation.contextId)}
        className="mt-4 w-full rounded-xl bg-action px-4 py-3 font-medium text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {loading
          ? "Loading..."
          : reviewed === selection
            ? "Confirm and submit request"
            : "Review quotation"}
      </button>
    </form>
  );
}
