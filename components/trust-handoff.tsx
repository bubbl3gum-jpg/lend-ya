"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { formatRentalTime } from "@/lib/booking-time";
import { GRACE_MINUTES, NO_SHOW_POINTS, type MemberHandoff } from "@/lib/trust/policy";
import { Disclosure } from "./contextual-ui";

type Timing = Omit<MemberHandoff, "note">;

// Wake only at the two display boundaries. The server independently checks
// eligibility on submission. A timer can never decide attendance.
function useAttendance({ dueAt, asOf, decision, stage, disputeOpen, returnOutstanding }: Timing) {
  const due = Date.parse(dueAt);
  const review = due + GRACE_MINUTES * 60_000;
  const snapshot = Date.parse(asOf);
  const [clock, setClock] = useState(snapshot);
  const now = Math.max(snapshot, clock);
  useEffect(() => {
    if (decision || snapshot >= review) return;
    const offset = snapshot - Date.now();
    let timer: number;
    function schedule(current: number) {
      const next = current < due ? due : review;
      // Browser timers accept at most a signed 32-bit millisecond delay.
      timer = window.setTimeout(() => {
        const updated = Date.now() + offset;
        setClock(updated);
        if (updated < review) schedule(updated);
      }, Math.min(next - current, 2_147_483_647));
    }
    schedule(snapshot);
    return () => window.clearTimeout(timer);
  }, [snapshot, decision, due, review]);

  const label = stage === "PICKUP" ? "Pickup" : "Return";
  const title = disputeOpen && !decision ? (now >= due ? "Return overdue · Dispute open" : null)
    : decision === "MISSED" ? `Missed ${label.toLowerCase()}`
    : decision === "CLEARED" ? (returnOutstanding ? "Return still due · No penalty" : "No penalty")
    : decision === "REVERSED" ? "Points restored"
    : now >= due ? `${label} overdue` : null;
  return { title, label, review, canSubmit: !decision && !disputeOpen && now >= review };
}

// Keep private statements out of the dashboard's client props.
export function HandoffBadge(timing: Timing) {
  const { title, canSubmit } = useAttendance(timing);
  if (!title) return null;
  const caution = !timing.decision || timing.decision === "MISSED";
  return (
    <Link
      href={`/bookings/${timing.bookingId}#handoff-${timing.stage}`}
      prefetch={false}
      className={`mt-2 inline-flex min-h-11 max-w-full flex-wrap items-center gap-x-2 rounded-xl px-3 py-2 text-sm ${caution ? "bg-caution-surface text-caution" : "bg-wash text-brand"}`}
    >
      <strong>{title}</strong>
      <span className="underline">{timing.decision ? "View decision" : canSubmit ? "Review options" : "Open handoff"}</span>
    </Link>
  );
}

type ReturnOptions = {
  owner: boolean;
  chat: { action: ReactNode; newThread: boolean } | null;
  dispute: "open" | "available" | null;
};

function ArrangeReturn({ options, bookingId, afterGrace }: {
  options: ReturnOptions;
  bookingId: number;
  afterGrace: boolean;
}) {
  const { owner, chat, dispute } = options;
  const waiting = chat?.newThread && !afterGrace;
  return (
    <div className="space-y-2 rounded-xl border border-line p-4">
      <h4 className="text-base font-semibold">Arrange the return</h4>
      <p>{owner
        ? "Ask the renter when they can meet. Confirm receipt only once you have the item."
        : "Offer the owner a new meeting time. Keep the item safe until you hand it back in person."}</p>
      {waiting ? (
        <p className="text-muted">You can start a private chat when the grace period ends.</p>
      ) : chat ? (
        <p className="text-muted">In chat, use “Add booking reference” (+) and enter {bookingId}. Agreeing a time in chat leaves the original booking terms and handoff checks in place.</p>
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

export function TrustHandoff({ handoff, returnOptions }: { handoff: MemberHandoff; returnOptions?: ReturnOptions }) {
  const { title, label, review, canSubmit } = useAttendance(handoff);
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
      const response = await fetch(`/api/bookings/${handoff.bookingId}/attendance`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage: handoff.stage, note }),
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      });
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
  return (
    <section id={`handoff-${handoff.stage}`} aria-label="Handoff attendance"
      className="min-w-0 scroll-mt-6 space-y-3 text-sm [overflow-wrap:anywhere]">
      <div role="status" className={`space-y-1 rounded-xl p-4 ${caution ? "bg-caution-surface text-caution" : "bg-wash text-ink"}`}>
        <h3 className="text-base font-semibold">{title}</h3>
        <p>{label} scheduled for <time dateTime={handoff.dueAt}>{formatRentalTime(handoff.dueAt)}</time></p>
        {decision === "MISSED" ? (
          <p>An Admin recorded a missed handoff. A {NO_SHOW_POINTS}-point trust penalty applies.</p>
        ) : decision === "CLEARED" ? (
          <p>An Admin reviewed your attendance and left your trust score unchanged.</p>
        ) : decision === "REVERSED" ? (
          <p>An Admin reversed the missed handoff decision. The {NO_SHOW_POINTS}-point penalty no longer applies.</p>
        ) : handoff.disputeOpen ? (
          <p>There’s an open dispute for this rental. Attendance review is paused. Follow the return instructions and check the case below.</p>
        ) : (
          <>
            <p>Continue the handoff below. A delay alone won’t cancel the rental or deduct trust points.</p>
            {canSubmit ? (
              <p>An Admin can now review attendance. A confirmed missed handoff carries a {NO_SHOW_POINTS}-point trust penalty.</p>
            ) : (
              <p>The {GRACE_MINUTES}-minute grace period ends at <time dateTime={new Date(review).toISOString()}>{formatRentalTime(new Date(review))}</time>. An Admin can review attendance after that.</p>
            )}
          </>
        )}
        {decision && <p>This review doesn’t change the rental or any remaining handoff steps.</p>}
      </div>
      {handoff.stage === "RETURN" && handoff.returnOutstanding && returnOptions && (
        <ArrangeReturn options={returnOptions} bookingId={handoff.bookingId} afterGrace={canSubmit || !!decision} />
      )}
      {statement ? (
        <div>
          <p role="status" className="font-medium text-brand">Statement received</p>
          <Disclosure title="View your private statement">
            <p className="whitespace-pre-wrap">{statement}</p>
          </Disclosure>
        </div>
      ) : canSubmit && (
        <Disclosure title="Add a private statement">
          <form onSubmit={send} className="space-y-3">
            <p id={`statement-help-${handoff.stage}`} className="text-muted">
              You can send one statement to Admin for this {label.toLowerCase()}. The other participant can’t see it. Leave out contact details and ID numbers.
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
            <button className="action-primary" type="submit" disabled={sending}>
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
