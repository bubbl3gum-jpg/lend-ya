"use client";

import { useRef, useState } from "react";
import { useLocale } from "@/components/i18n/locale";
import { formatRentalTime, taipeiInputInstant } from "@/lib/booking-time";
import { returnCopy } from "@/lib/return-policy/copy";
import type { ReturnPolicy } from "@/lib/return-policy/types";

type Change = { revision: number } & (
  | { action: "PROPOSE"; at: string }
  | { action: "ACCEPT" | "DECLINE" | "REPORT" | "RESPOND" }
);

type Props = {
  bookingId: number;
  policy: ReturnPolicy;
  owner: boolean;
  busy: boolean;
  testLocation: boolean;
  locationPending: boolean;
  refreshNeeded?: boolean;
  onArrive: () => void;
  onUpdate: (change: Change) => Promise<void>;
};

export function ReturnAppointment({
  bookingId, policy, owner, busy, testLocation, locationPending, refreshNeeded, onArrive, onUpdate,
}: Props) {
  const { locale } = useLocale();
  const t = returnCopy(locale);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState<"confirmed" | "declined" | null>(null);
  const sending = useRef(false);
  const { revision, proposal, received, dueAt, renterAt, renterPresent, ownerPresent } = policy;
  const now = Date.parse(policy.now);
  const due = now >= Date.parse(dueAt);
  const open = due && !received && policy.canCheckIn;
  const expired = proposal && Date.parse(proposal.at) <= now;
  const both = renterPresent && ownerPresent;
  const review = policy.incident && !policy.resolved;
  const graceEnded = now >= Date.parse(policy.graceEndsAt);
  const time = (at: string, exact = false) =>
    <time dateTime={at}>{formatRentalTime(at, locale, exact ? "second" : "minute")}</time>;

  async function change(action: Change["action"]) {
    if (busy || sending.current) return;
    setError("");
    setFeedback(null);
    const at = taipeiInputInstant(draft);
    if (action === "PROPOSE" && (!at || Date.parse(at) <= now || Date.parse(at) === Date.parse(dueAt))) {
      setError(t.invalid);
      return;
    }
    sending.current = true;
    try {
      await onUpdate(action === "PROPOSE" ? { action, revision, at: at! } : { action, revision });
      if (action === "PROPOSE") setDraft("");
      if (action === "RESPOND" || action === "DECLINE") setFeedback(action === "RESPOND" ? "confirmed" : "declined");
    } catch {
      setError(t.failed);
    } finally {
      sending.current = false;
    }
  }

  function guidance() {
    if (received) return t.received;
    if (!due) return t.early;
    if (both) return refreshNeeded ? t.renew : t.both;
    if (policy.reported) return t.reported;
    if (renterPresent) return owner ? t.renterHere : t.renterFirst;
    if (ownerPresent) return owner ? t.ownerFirst : t.ownerHere;
    return t.open;
  }

  return (
    <div className="min-w-0 space-y-3 text-ink" lang={locale}>
      <div role="status" aria-atomic="true" className="space-y-2 border-l-2 border-brand bg-wash p-3">
        <p className="text-sm">{t.scheduled} · {time(dueAt)}</p>
        <p className="font-semibold">{guidance()}</p>
        {renterAt ? <p>{t.stopped} {time(renterAt, true)}</p> : !received && <p>{t.stops}</p>}
        {!received && !renterAt && !graceEnded && (
          <p className="text-sm">{t.grace} {time(policy.graceEndsAt)}. {t.fixed}</p>
        )}
        {(!received && !renterAt && graceEnded || policy.extraSeconds > 0) && (
          <p className="text-sm">
            {renterAt || received ? t.extraSaved : t.extra} {t.pending}
          </p>
        )}
        {!received && <p className="text-sm">{t.custody}</p>}
      </div>

      {review && (
        <div className="space-y-2 border-y border-line py-3">
          <p role="status" className="font-semibold">{t.review}</p>
          <p>{t.noFault}</p>
          {policy.incident === "RENTER_SILENCE" && <p>{t.frozen}</p>}
        </div>
      )}
      {owner && (policy.reportAvailable || policy.incident === "RENTER_SILENCE") && (
        <a className="action-secondary min-h-11" href={`/api/bookings/${bookingId}/return-incident`} download>
          {t.incident}
        </a>
      )}

      {open && (
        <>
          {testLocation && <p className="text-sm text-caution">{t.test}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="action-primary" disabled={busy || locationPending} onClick={onArrive}>
              {t.arrive}
            </button>
            {!owner && renterPresent && !ownerPresent && !policy.reported && (
              <button type="button" className="action-secondary" disabled={busy} onClick={() => void change("REPORT")}>
                {t.report}
              </button>
            )}
            {!(owner ? ownerPresent : renterPresent) && (
              <button type="button" className="action-secondary" disabled={busy} onClick={() => void change("RESPOND")}>
                {t.respond}
              </button>
            )}
          </div>
        </>
      )}

      {!received && policy.canArrange && (
        <>
          {proposal && (
            <div role="status" className="space-y-2 border-t border-line pt-3">
              <p className="font-semibold">{proposal.mine ? t.waiting : t.proposed} · {time(proposal.at)}</p>
              {expired ? <p>{t.expired}</p> : !proposal.mine && (
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="action-primary" disabled={busy} onClick={() => void change("ACCEPT")}>
                    {t.accept}
                  </button>
                  <button type="button" className="action-secondary" disabled={busy} onClick={() => void change("DECLINE")}>
                    {t.decline}
                  </button>
                </div>
              )}
            </div>
          )}
          {(!proposal || proposal.mine || expired) && (
            <details className="disclosure">
              <summary>{t.reschedule}</summary>
              <form className="space-y-2" onSubmit={event => { event.preventDefault(); void change("PROPOSE"); }}>
                <p className="text-sm">{t.approval}</p>
                <label className="grid min-w-0 gap-1 font-medium">
                  {t.timeLabel}
                  <input type="datetime-local" required disabled={busy} value={draft}
                    onChange={event => { setDraft(event.target.value); setError(""); }}
                    onClick={event => {
                      try { event.currentTarget.showPicker?.(); } catch { /* Keep native keyboard entry. */ }
                    }}
                    className="min-w-0 w-full rounded-xl border border-line bg-surface px-3 py-2 text-base" />
                </label>
                <button type="submit" className="action-secondary" disabled={busy}>
                  {proposal?.mine && !expired ? t.replace : t.propose}
                </button>
              </form>
            </details>
          )}
        </>
      )}
      {feedback && (feedback !== "declined" || !proposal) && !received && <p role="status">{t[feedback]}</p>}
      {error && <p role="alert" className="text-danger">{error}</p>}

      <details className="disclosure">
        <summary>{t.history}</summary>
        <p className="text-sm">{t.renew}</p>
        <dl className="mt-2 grid gap-2 text-sm">
          <div><dt className="text-muted">{t.original}</dt><dd>{time(policy.originalDueAt)}</dd></div>
          {policy.extraSeconds > 0 && (
            <div>
              <dt className="text-muted">{t.duration}</dt>
              <dd><time dateTime={`PT${policy.extraSeconds}S`}>
                {[Math.floor(policy.extraSeconds / 3600), Math.floor(policy.extraSeconds / 60) % 60, policy.extraSeconds % 60]
                  .map(value => String(value).padStart(2, "0")).join(":")}
              </time></dd>
            </div>
          )}
          <div><dt className="text-muted">{t.firstRenter}</dt><dd>{renterAt ? time(renterAt, true) : t.noStamp}</dd></div>
          <div><dt className="text-muted">{t.firstOwner}</dt><dd>{policy.ownerAt ? time(policy.ownerAt, true) : t.noStamp}</dd></div>
        </dl>
      </details>
    </div>
  );
}
