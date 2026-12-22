"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { formatRentalTime, taipeiInputInstant } from "@/lib/booking-time";
import { attendanceReviewAt, GRACE_MINUTES, RETURN_REVIEW_HOURS, RETURN_GRACE_HOURS, RETURN_LIMIT_HOURS, noShowPoints, type MemberHandoff, type ReturnFinding } from "@/lib/trust/policy";
import { formatCredits } from "@/lib/wallet/types";
import { Disclosure } from "./contextual-ui";

type Timing = Omit<MemberHandoff, "note">;
const returnLimitDays = RETURN_LIMIT_HOURS / 24;

// Wake only at display boundaries. The server independently checks
// eligibility on submission. A timer can never decide attendance.
function useAttendance({ dueAt, reviewAt, asOf, decision, stage, arrivalPolicy, disputeOpen, returnOutstanding,
  returnMissedBy, graceEndsAt, returnLimitAt }: Timing) {
  const due = Date.parse(dueAt);
  const statementAt = due + GRACE_MINUTES * 60_000;
  const review = arrivalPolicy ? Infinity : reviewAt ? Date.parse(reviewAt) : attendanceReviewAt(stage, due);
  const snapshot = Date.parse(asOf);
  const timedReturn = stage === "RETURN" && returnOutstanding && returnMissedBy === "RENTER";
  const graceEnd = timedReturn && graceEndsAt ? Date.parse(graceEndsAt) : Infinity;
  const limit = timedReturn && returnLimitAt ? Date.parse(returnLimitAt) : Infinity;
  const [clock, setClock] = useState(snapshot);
  const now = Math.max(snapshot, clock);
  useEffect(() => {
    const boundaries = decision ? [graceEnd, limit] : [due, statementAt, review];
    const offset = snapshot - Date.now();
    let timer: number;
    function schedule(current: number) {
      const next = boundaries.find(time => Number.isFinite(time) && time > current);
      if (next === undefined) return;
      // Browser timers accept at most a signed 32-bit millisecond delay.
      timer = window.setTimeout(() => {
        const updated = Date.now() + offset;
        setClock(updated);
        schedule(updated);
      }, Math.min(next - current, 2_147_483_647));
    }
    schedule(snapshot);
    return () => window.clearTimeout(timer);
  }, [snapshot, decision, due, statementAt, review, graceEnd, limit]);

  const label = stage === "PICKUP" ? "Pickup" : "Return";
  const title = arrivalPolicy ? (now >= due ? "Return due" : null)
    : disputeOpen && !decision ? (now >= due ? "Return overdue · Dispute open" : null)
    : decision === "MISSED" ? `Missed ${label.toLowerCase()}`
    : decision === "CLEARED" ? (returnOutstanding ? "Return still due · No penalty" : "No penalty")
    : decision === "REVERSED" ? "Points restored"
    : now >= due ? `${label} overdue` : null;
  const canWrite = !decision && !disputeOpen && now >= (stage === "RETURN" ? due : statementAt);
  return { title, label, statementAt, review, canDecide: now >= review,
    canWrite, canSubmit: canWrite && now >= statementAt,
    gracePassed: now >= graceEnd, windowClosed: now >= limit };
}

// Keep private statements out of the dashboard's client props.
export function HandoffBadge(timing: Timing) {
  const { title, canWrite, windowClosed } = useAttendance(timing);
  if (!title) return null;
  const caution = !timing.decision || timing.decision === "MISSED";
  const arrange = timing.stage === "RETURN" && timing.returnOutstanding && timing.returnMissedBy === "RENTER";
  let action = timing.decision ? "View decision" : canWrite ? "Review options" : "Open handoff";
  if (timing.arrivalPolicy) action = "View return";
  else if (arrange) {
    if (timing.disputeOpen) action = "View open dispute";
    else if (windowClosed) action = "Get help with the return";
    else action = timing.reschedule?.accepted ? "View return plan" : "Arrange return";
  }
  return (
    <Link
      href={`/bookings/${timing.bookingId}#handoff-${timing.stage}`}
      prefetch={false}
      className={`mt-2 inline-flex min-h-11 max-w-full flex-wrap items-center gap-x-2 rounded-xl px-3 py-2 text-sm ${caution ? "bg-caution-surface text-caution" : "bg-wash text-brand"}`}
    >
      <strong>{title}</strong>
      <span className="underline">{action}</span>
    </Link>
  );
}

type ReturnOptions = {
  owner: boolean;
  deposit?: string;
  chat: { action: ReactNode; newThread: boolean } | null;
  dispute: "open" | "available" | null;
};

function postAttendance(bookingId: number, body: Record<string, unknown>) {
  return fetch(`/api/bookings/${bookingId}/attendance`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
}

const findings = {
  OWNER: "Owner missed the return",
  RENTER: "Renter missed the return",
  DISMISS: "Dismiss without a deduction",
} satisfies Record<ReturnFinding, string>;

function ConfirmFinding({ bookingId, dueAt, review }: {
  bookingId: number;
  dueAt: string;
  review: NonNullable<MemberHandoff["returnReview"]>;
}) {
  const router = useRouter();
  const [refreshing, refresh] = useTransition();
  const [choice, choose] = useState<ReturnFinding | null>(null);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const sending = useRef(false);
  const busy = saving || refreshing;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!choice || choice === review.mine || sending.current || busy) return;
    sending.current = true;
    setSaving(true);
    setMessage("");
    try {
      const response = await postAttendance(bookingId, {
        action: "CONFIRM_FINDING", stage: "RETURN", finding: choice, revision: review.revision,
      });
      if (!response.ok || (await response.json()).ok !== true) {
        setMessage("We couldn’t save your choice. Check the latest return details before trying again.");
      }
    } catch {
      setMessage("Your connection was interrupted. Check your saved choice before trying again.");
    } finally {
      choose(null);
      refresh(() => router.refresh());
      sending.current = false;
      setSaving(false);
    }
  }

  return (
    <div className="space-y-2 border-y border-line py-3">
      <p role="status" className="font-medium">
        {review.agreed ? <>Both confirmed “{findings[review.agreed]}”. Admin can now decide on that finding.</>
          : review.mine ? <>You confirmed “{findings[review.mine]}”. There’s no matching confirmation yet.</>
          : "Optional early review"}
      </p>
      <Disclosure title={review.mine ? "Change my confirmation" : "Confirm a finding for early review"}>
        <form className="space-y-3" onSubmit={submit}>
          <p>Only matching choices let Admin decide early. Changing either choice or rescheduling cancels any agreement. Private statements and chat don’t count.</p>
          <fieldset disabled={busy} className="min-w-0">
            <legend className="font-semibold">
              Booking #{bookingId} · Return due <time dateTime={dueAt}>{formatRentalTime(dueAt)}</time>
            </legend>
            {(["OWNER", "RENTER", "DISMISS"] as const).map(finding => (
              <label key={finding} className="flex min-h-11 cursor-pointer items-center gap-3 py-2">
                <input type="radio" name="finding" value={finding} required checked={choice === finding}
                  className="size-4 shrink-0" onChange={() => { choose(finding); setMessage(""); }} />
                {findings[finding]}
              </label>
            ))}
          </fieldset>
          {choice && (
            <p role="status">
              {choice === "OWNER" && <>If Admin confirms, the owner loses {noShowPoints("RETURN", "OWNER")} points. Hourly billing stops at the scheduled return.</>}
              {choice === "RENTER" && <>If Admin confirms, the renter loses {noShowPoints("RETURN", "RENTER")} points. Base billing stops at the scheduled return. A separate {RETURN_GRACE_HOURS}-hour grace period starts at Admin confirmation, then hourly late fees may apply up to the deposit.</>}
              {choice === "DISMISS" && "If Admin dismisses, neither person loses points for this return. Regular billing may continue."}
              {" "}The item still needs to be returned.
            </p>
          )}
          <button type="submit" className="action-primary" disabled={busy || !choice || choice === review.mine}>
            {saving ? "Saving…" : "Confirm my choice"}
          </button>
        </form>
      </Disclosure>
      {message && <p role="alert" className="text-danger">{message}</p>}
      <button type="button" className="action-secondary" disabled={busy} onClick={() => refresh(() => router.refresh())}>
        {refreshing ? "Refreshing…" : "Refresh finding"}
      </button>
    </div>
  );
}

function RescheduleReturn({ handoff, owner }: { handoff: MemberHandoff; owner: boolean }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const busy = saving || refreshing;
  const plan = handoff.reschedule;
  const limit = handoff.returnMissedBy === "RENTER" ? handoff.returnLimitAt : undefined;
  // datetime-local uses Taipei wall time regardless of the device time zone.
  const max = limit ? new Date(Date.parse(limit) + 8 * 3_600_000).toISOString().slice(0, 16) : undefined;
  const proposer = handoff.returnMissedBy === (owner ? "OWNER" : "RENTER");
  const other = owner ? "renter" : "owner";
  const pending = plan && !plan.accepted && !plan.declined && !plan.missed;
  const refresh = () => startRefresh(() => router.refresh());

  async function update(action: "PROPOSE" | "ACCEPT" | "DECLINE") {
    if (submitting.current || busy) return;
    const at = action === "PROPOSE" ? taipeiInputInstant(draft) : undefined;
    if (action === "PROPOSE" && (!at || Date.parse(at) <= Date.parse(handoff.asOf))) {
      setError("Choose a future date and time in Taipei.");
      return;
    }
    if (at && limit && Date.parse(at) > Date.parse(limit)) {
      setError(`Choose a time no later than ${formatRentalTime(limit)}.`);
      return;
    }
    submitting.current = true;
    setSaving(true);
    setError("");
    try {
      const response = await postAttendance(handoff.bookingId, { action, at, version: plan?.version ?? 0 });
      if (!response.ok) {
        const result = await response.json();
        setError(typeof result?.error === "string" ? result.error : "We couldn’t save this change. Try again.");
        if (response.status === 409) refresh();
        return;
      }
      refresh();
    } catch {
      setError("We couldn’t confirm the change. Check for updates before trying again.");
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return (
    <div className="min-w-0 space-y-3 rounded-xl bg-wash p-4 text-ink" aria-busy={busy}>
      <h4 className="text-base font-semibold">{plan?.accepted ? "Return time confirmed" : "Reschedule the return"}</h4>
      {plan && (
        <p role="status">
          {plan.accepted ? "Meet at " : plan.missed ? "Missed return time · " : plan.declined ? "Declined time · " : "Proposed time · "}
          <time className="font-medium" dateTime={plan.at}>{formatRentalTime(plan.at)}</time>
        </p>
      )}
      {plan?.accepted ? (
        <p>Meet at the agreed station. Both of you still need to check in and complete the QR return, receipt and inspection.</p>
      ) : proposer ? (
        <form className="space-y-3" onSubmit={event => { event.preventDefault(); void update("PROPOSE"); }}>
          <p>{pending
            ? `Waiting for the ${other} to confirm. A new proposal replaces this one.`
            : `Choose a new time to meet at the agreed station. The ${other} must confirm it here.`}</p>
          <label className="grid min-w-0 gap-1 font-medium">
            New return time (Asia/Taipei)
            <input type="datetime-local" required max={max} disabled={busy} value={draft}
              onChange={event => { setDraft(event.target.value); setError(""); }}
              onClick={event => {
                try { event.currentTarget.showPicker?.(); } catch { /* Keep native keyboard entry available. */ }
              }}
              className="min-w-0 w-full rounded-xl border border-line bg-surface px-3 py-2 text-base" />
          </label>
          {limit && <p className="text-muted">Latest return · <time dateTime={limit}>{formatRentalTime(limit)}</time></p>}
          <button type="submit" className="action-primary" disabled={busy}>
            {plan ? "Revise return time" : "Propose return time"}
          </button>
        </form>
      ) : pending ? (
        <>
          <p>Can you meet at the agreed station then? Decline to ask the {other} for another time.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="action-primary" disabled={busy} onClick={() => void update("ACCEPT")}>Confirm return time</button>
            <button type="button" className="action-secondary" disabled={busy} onClick={() => void update("DECLINE")}>Decline time</button>
          </div>
        </>
      ) : (
        <p>Waiting for the {other} to suggest a new time. You’ll be able to confirm or decline it here.</p>
      )}
      {error && <p role="alert" className="text-danger">{error}</p>}
      {!plan?.accepted && (
        <button type="button" className="min-h-11 text-brand underline" disabled={busy} onClick={() => { setError(""); refresh(); }}>
          {busy ? "Updating…" : "Check for updates"}
        </button>
      )}
    </div>
  );
}

function LateEstimate({ handoff }: { handoff: MemberHandoff }) {
  const router = useRouter();
  const [refreshing, refresh] = useTransition();
  const estimate = handoff.lateEstimate;
  if (!estimate) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line p-4">
      <div role="status" className="space-y-1">
        <p className="font-semibold">Estimated late fee · {formatCredits(estimate.fee)} credits</p>
        <p>{estimate.hours} started {estimate.hours === 1 ? "hour" : "hours"} as of {formatRentalTime(handoff.asOf)}
          {estimate.capped && " · Deposit limit reached"}</p>
        <p className="text-muted">Admin approves the final bill after the return and inspection.</p>
      </div>
      <button type="button" className="min-h-11 text-brand underline" disabled={refreshing}
        onClick={() => refresh(() => router.refresh())}>
        {refreshing ? "Updating…" : "Refresh estimate"}
      </button>
    </div>
  );
}

function LateReturnFees({ handoff, deposit }: { handoff: MemberHandoff; deposit?: string }) {
  return (
    <Disclosure title="How late fees work">
      <p>The first {RETURN_GRACE_HOURS} hours after Admin confirms the missed return are free of late fees. Each started hour after that costs the daily rate divided by 24.</p>
      <p>Late fees stop at whichever comes first — the confirmed new return time, the verified return receipt or {returnLimitDays} days after Admin confirmation. A proposal alone doesn’t stop the clock. If Admin confirms the renter also missed the new time, late fees keep counting from the original grace deadline.</p>
      {handoff.returnLimitAt && <p>{returnLimitDays}-day limit · <time dateTime={handoff.returnLimitAt}>{formatRentalTime(handoff.returnLimitAt)}</time></p>}
      <p>Late fees can’t exceed this rental’s refundable deposit{deposit ? ` (${deposit} credits)` : ""}.</p>
    </Disclosure>
  );
}

function ArrangeReturn({ options, bookingId, afterGrace, rescheduling, windowClosed }: {
  options: ReturnOptions;
  bookingId: number;
  afterGrace: boolean;
  rescheduling: boolean;
  windowClosed: boolean;
}) {
  const { owner, chat, dispute } = options;
  if (windowClosed) {
    return (
      <div className="space-y-2 rounded-xl border border-line p-4">
        <h4 className="text-base font-semibold">The {returnLimitDays}-day return window has ended</h4>
        <p>Contact support {dispute === "open" ? "through the open dispute" : "to resolve the outstanding return"}. You still need to complete the normal handoff and receipt.</p>
        {dispute ? (
          <a className="action-primary" href={dispute === "open" ? "#active-booking-dispute" : "#booking-dispute"}>
            {dispute === "open" ? "View open dispute" : "Go to dispute options"}
          </a>
        ) : (
          <Link href="/customer-service" prefetch={false} className="action-primary">Contact support</Link>
        )}
      </div>
    );
  }
  const waiting = chat?.newThread && !afterGrace;
  return (
    <div className="space-y-2 rounded-xl border border-line p-4">
      <h4 className="text-base font-semibold">{rescheduling ? "Need help with the return?" : "Arrange the return"}</h4>
      {!rescheduling && <p>{owner
        ? "Ask the renter when they can meet. Confirm receipt only once you have the item."
        : "Offer the owner a new meeting time. Keep the item safe until you hand it back in person."}</p>}
      {waiting ? (
        <p className="text-muted">You can start a private chat {GRACE_MINUTES} minutes after the scheduled return time.</p>
      ) : chat ? (
        <p className="text-muted">In chat, use “Add booking reference” (+) and enter {bookingId}. Chat messages don’t change the scheduled return.</p>
      ) : (
        <p className="text-muted">Private chat is unavailable. <Link href="/customer-service" prefetch={false} className="text-brand underline">Ask customer service for help</Link>.</p>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {!waiting && chat?.action}
        {dispute && (
          <a className="inline-flex min-h-11 items-center text-brand underline" href={dispute === "open" ? "#active-booking-dispute" : "#booking-dispute"}>
            {dispute === "open" ? "View open dispute" : "Go to dispute options"}
          </a>
        )}
      </div>
    </div>
  );
}

export function TrustHandoff({ handoff, returnOptions, children }: {
  handoff: MemberHandoff;
  returnOptions?: ReturnOptions;
  children?: ReactNode;
}) {
  const { title, label, statementAt, review, canDecide, canWrite, canSubmit, gracePassed, windowClosed } = useAttendance(handoff);
  const router = useRouter();
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const submitting = useRef(false);
  const statement = handoff.note ?? saved;

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || statement || !canSubmit) return;
    const note = draft.trim();
    if (!note || note.length > 500) {
      setError("Describe what happened in 1 to 500 characters.");
      return;
    }
    submitting.current = true;
    setSending(true);
    setError("");
    try {
      const response = await postAttendance(handoff.bookingId, { stage: handoff.stage, note });
      if (!response.ok) {
        const result = await response.json();
        setError(typeof result?.error === "string" ? result.error : "We couldn’t save your statement. Try again.");
        return;
      }
      setSaved(note);
      setDraft("");
      router.refresh();
    } catch {
      setError("We couldn’t confirm receipt. Check your connection and try again.");
    } finally {
      submitting.current = false;
      setSending(false);
    }
  }

  if (!title) return null;
  const { decision } = handoff;
  const caution = !decision || decision === "MISSED";
  const missedBy = handoff.stage === "RETURN" && (decision === "MISSED" || decision === "CLEARED")
    ? handoff.returnMissedBy : null;
  const points = noShowPoints(handoff.stage, missedBy ?? (returnOptions?.owner ? "OWNER" : "RENTER"));
  const disputeOpen = handoff.disputeOpen || returnOptions?.dispute === "open";
  const awaitingPlan = !handoff.reschedule || handoff.reschedule.declined || handoff.reschedule.missed;
  const responsePrompt = returnOptions?.owner
    ? gracePassed
      ? `The renter’s ${RETURN_GRACE_HOURS}-hour response period has passed. Use the dispute options if you need help.`
      : `The renter has ${RETURN_GRACE_HOURS} hours from Admin confirmation to respond with a new return plan.`
    : gracePassed
      ? `The ${RETURN_GRACE_HOURS}-hour response period has passed. Send the owner a new return plan now.`
      : `Respond to the owner with a new return plan within ${RETURN_GRACE_HOURS} hours of Admin confirmation.`;
  return (
    <section id={`handoff-${handoff.stage}`} aria-label="Handoff attendance"
      className="min-w-0 scroll-mt-6 space-y-3 text-sm [overflow-wrap:anywhere]">
      {handoff.arrivalPolicy ? (
        <>
          {returnOptions?.chat && (!returnOptions.chat.newThread || canSubmit) && returnOptions.chat.action}
          {canWrite && !statement && !canSubmit && (
            <p className="text-muted">You can send Admin a private statement from{" "}
              <time dateTime={new Date(statementAt).toISOString()}>{formatRentalTime(new Date(statementAt))}</time>.
            </p>
          )}
        </>
      ) : <>
      <div role="status" className={`space-y-1 rounded-xl p-4 ${caution ? "bg-caution-surface text-caution" : "bg-wash text-ink"}`}>
        <h3 className="text-base font-semibold">{title}</h3>
        <p>{label} {missedBy ? "originally scheduled" : "scheduled"} for <time dateTime={handoff.dueAt}>{formatRentalTime(handoff.dueAt)}</time></p>
        {decision === "MISSED" ? (
          <p>An Admin recorded a missed handoff. A {points}-point trust penalty applies.</p>
        ) : decision === "CLEARED" ? (
          <p>An Admin reviewed your attendance and left your trust score unchanged.</p>
        ) : decision === "REVERSED" ? (
          <p>An Admin reversed the missed handoff decision. The trust penalty no longer applies.</p>
        ) : handoff.disputeOpen ? (
          <p>There’s an open dispute for this rental. Attendance review is paused. Follow the return instructions and check the case below.</p>
        ) : (
          <>
            <p>Continue the handoff below. A delay alone won’t cancel the rental or deduct trust points.</p>
            {canDecide ? (
              <p>An Admin can now review attendance. If they confirm you missed this handoff, a {points}-point trust penalty applies.</p>
            ) : handoff.stage === "RETURN" ? (
              <>
                <p>
                  Admin can investigate now. The {RETURN_REVIEW_HOURS}-hour wait for a decision ends at{" "}
                  <time dateTime={new Date(review).toISOString()}>{formatRentalTime(new Date(review))}</time>.
                  {handoff.returnReview && " You can both confirm the same finding for an earlier decision."}
                  Regular hourly charges may still apply.
                </p>
                {!statement && <p>{canSubmit
                  ? "You can send a private statement below to explain the delay."
                  : <>Write your statement below. You can send it from{" "}
                    <time dateTime={new Date(statementAt).toISOString()}>{formatRentalTime(new Date(statementAt))}</time>.</>}</p>}
              </>
            ) : (
              <p>The {GRACE_MINUTES}-minute grace period ends at <time dateTime={new Date(review).toISOString()}>{formatRentalTime(new Date(review))}</time>. An Admin can review attendance after that.</p>
            )}
          </>
        )}
        {missedBy === "OWNER" ? (
          <p>Hourly billing stopped at the original return time because the owner missed the return. The renter pays no extra hours for this delay.</p>
        ) : missedBy === "RENTER" ? (
          <>
            {handoff.reschedule?.missed && (
              <p>Admin confirmed the renter missed the new return time. The original fee limits still apply.</p>
            )}
            {handoff.returnOutstanding && awaitingPlan && !disputeOpen && !windowClosed && (
              <p className="font-medium">{responsePrompt}</p>
            )}
            {handoff.graceEndsAt && <p>Late fees start after <time dateTime={handoff.graceEndsAt}>{formatRentalTime(handoff.graceEndsAt)}</time></p>}
          </>
        ) : decision && <p>Any remaining handoff steps still apply.</p>}
        {missedBy && disputeOpen && handoff.returnOutstanding && !windowClosed && <p>Rescheduling is paused while the dispute is open.</p>}
      </div>
      {handoff.stage === "RETURN" && handoff.returnOutstanding && !decision && !disputeOpen && !canDecide &&
        (handoff.returnReview ? (
          <ConfirmFinding key={handoff.returnReview.revision} bookingId={handoff.bookingId}
            dueAt={handoff.dueAt} review={handoff.returnReview} />
        ) : Date.parse(handoff.asOf) < Date.parse(handoff.dueAt) && (
          <button type="button" className="action-secondary" onClick={() => router.refresh()}>Refresh return options</button>
        ))}
      {missedBy === "RENTER" && !disputeOpen && <LateEstimate handoff={handoff} />}
      {missedBy === "RENTER" && <LateReturnFees handoff={handoff} deposit={returnOptions?.deposit} />}
      {handoff.stage === "RETURN" && handoff.returnOutstanding && returnOptions && (
        <>
          {missedBy && !disputeOpen && !windowClosed && (
            <RescheduleReturn
              key={`${missedBy}-${handoff.reschedule?.version ?? 0}-${handoff.reschedule?.accepted}-${handoff.reschedule?.declined}`}
              handoff={handoff}
              owner={returnOptions.owner}
            />
          )}
          <ArrangeReturn options={returnOptions} bookingId={handoff.bookingId} afterGrace={canSubmit || !!decision}
            rescheduling={!!missedBy} windowClosed={windowClosed} />
        </>
      )}
      {children}
      </>}
      {statement ? (
        <div>
          <p role="status" className="font-medium text-brand">Statement received</p>
          <Disclosure title="View your private statement">
            <p className="whitespace-pre-wrap">{statement}</p>
          </Disclosure>
        </div>
      ) : canWrite && (
        <Disclosure title="Add a private statement">
          <form onSubmit={send} className="space-y-3">
            <p id={`statement-help-${handoff.stage}`} className="text-muted">
              You can send one statement to Admin for this {label.toLowerCase()}. The other participant can’t see it. Leave out contact details and ID numbers.
              {handoff.arrivalPolicy && " Use the return controls to reply to the other participant or arrange a new time."}
              {!canSubmit && " Keep this page open. Unsent drafts aren’t saved."}
            </p>
            <label className="grid gap-2 font-medium">
              What happened?
              <textarea rows={3} required maxLength={500} value={draft} disabled={sending}
                aria-describedby={`statement-help-${handoff.stage} statement-count-${handoff.stage}`}
                onChange={event => { setDraft(event.target.value); setError(""); }}
                className="w-full min-w-0 rounded-xl border border-line p-3 text-base font-normal" />
            </label>
            <p id={`statement-count-${handoff.stage}`} className="text-muted">{draft.length} / 500 characters</p>
            {error && <p role="alert" className="text-danger">{error}</p>}
            <button className="action-primary" type="submit" disabled={!canSubmit || sending}>
              {sending ? "Sending…" : "Send statement"}
            </button>
          </form>
        </Disclosure>
      )}
      {(decision || statement) && (
        <Link href="/customer-service" prefetch={false} className="inline-flex min-h-11 items-center text-brand underline">
          Get help with a correction
        </Link>
      )}
    </section>
  );
}
