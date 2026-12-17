"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import { attendanceReviewAt, GRACE_MINUTES, noShowPoints, type Stage, type TrustRow, type ReturnFinding } from "@/lib/trust/policy";
import { AdminRecordLink, adminDate } from "./ui";

function rowId(row: TrustRow) {
  return `${row.bookingId}-${row.stage}-${row.decision}-${row.returnReview?.revision ?? "regular"}`;
}

function decisionTime(row: TrustRow) {
  return row.reviewAt ? Date.parse(row.reviewAt) : attendanceReviewAt(row.stage, Date.parse(row.dueAt));
}

function earlyFinding(row: TrustRow) {
  return row.stage === "RETURN" && !row.decision && row.asOf &&
    Date.parse(row.asOf) >= Date.parse(row.dueAt) && Date.parse(row.asOf) < decisionTime(row)
    ? row.returnReview?.agreed : null;
}

function canReview(row: TrustRow) {
  if (row.decision) return row.decision === "OWNER" || row.decision === "RENTER";
  return row.openDisputeId == null && !!row.asOf && (Date.parse(row.asOf) >= decisionTime(row) || !!earlyFinding(row));
}

function missedLabel(stage: Stage, role: "OWNER" | "RENTER") {
  const participant = role === "OWNER" ? "Owner" : "Renter";
  return `${participant} missed ${stage.toLowerCase()} · −${noShowPoints(stage, role)} points`;
}

function decisionSummary(row: TrustRow) {
  switch (row.decision) {
    case "OWNER":
    case "RENTER": return missedLabel(row.stage, row.decision);
    case "DISMISS": return "Dismissed · No points deducted";
    case "REVERSE": return "Reversed · No-show deduction removed";
  }
}

function followUpPriority({ asOf, reschedule, returnLimitAt }: TrustRow) {
  const reached = (time?: string | null) => !!time && !!asOf && Date.parse(asOf) >= Date.parse(time);
  return {
    missedMeetup: reschedule?.accepted && reached(reschedule.at),
    limitReached: reached(returnLimitAt),
  };
}

function canReviewReplacement(row: TrustRow) {
  const { reschedule, asOf } = row;
  return row.stage === "RETURN" && row.decision === "RENTER" && row.returnOutstanding &&
    row.openDisputeId == null && reschedule?.accepted && !reschedule.missed && !!asOf &&
    Date.parse(asOf) >= Date.parse(reschedule.at) + GRACE_MINUTES * 60_000;
}

function ReturnPlan({ row }: { row: TrustRow }) {
  const { decision, reschedule } = row;
  if (row.stage !== "RETURN" || (decision !== "OWNER" && decision !== "RENTER")) return null;
  const proposer = decision === "OWNER" ? "owner" : "renter";
  const approver = decision === "OWNER" ? "renter" : "owner";
  const active = row.returnOutstanding && row.openDisputeId == null && !followUpPriority(row).limitReached;
  if (!reschedule && !active) return null;
  return (
    <div className="mt-3 rounded-xl bg-wash p-3 text-sm">
      {reschedule && (
        <p>
          <strong>Return proposal #{reschedule.version}</strong> · {reschedule.missed ? "Admin confirmed missed meetup" : reschedule.accepted ? "Accepted" : reschedule.declined ? "Declined" : "Proposed"}
          <time className="block" dateTime={reschedule.at}>{adminDate(reschedule.at)}</time>
        </p>
      )}
      {active && (
        <p>
          {reschedule?.accepted ? "Both participants agreed on the time. The return still needs a receipt."
            : reschedule && !reschedule.missed && !reschedule.declined ? `Waiting for the ${approver} to approve the ${proposer}’s proposal.`
            : `The ${proposer} needs to suggest a new return time for the ${approver} to approve.`}
        </p>
      )}
    </div>
  );
}

function Participant({ role, name, checkIn, note }: {
  role: string;
  name: string;
  checkIn: string | null;
  note: string | null;
}) {
  return (
    <div className="min-w-0">
      <p className="font-medium">{role} · <bdi>{name}</bdi></p>
      <p className="mt-1 text-sm text-muted">
        {checkIn ? <>Last check-in attempt · <time dateTime={checkIn}>{adminDate(checkIn)}</time></> : "No check-in attempt recorded"}
      </p>
      <p dir="auto" className="mt-2 whitespace-pre-wrap text-sm">{note || "No statement submitted."}</p>
    </div>
  );
}

function findingLabel(finding?: ReturnFinding | null) {
  if (!finding) return "No confirmation";
  return finding === "DISMISS" ? "Dismiss without a deduction" : missedLabel("RETURN", finding);
}

function InvestigateReturn({ row }: { row: TrustRow }) {
  const statementAt = new Date(Date.parse(row.dueAt) + GRACE_MINUTES * 60_000);
  return (
    <details className="mt-2 text-sm">
      <summary className="cursor-pointer py-3 font-medium text-brand">Investigate return</summary>
      {row.asOf && Date.parse(row.asOf) < statementAt.getTime() && (
        <p className="mb-3">Private statements open at <time dateTime={statementAt.toISOString()}>{adminDate(statementAt)}</time>.</p>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Participant role="Owner" name={row.owner} checkIn={row.ownerCheckIn} note={row.ownerNote} />
        <Participant role="Renter" name={row.renter} checkIn={row.renterCheckIn} note={row.renterNote} />
      </div>
      {row.returnReview && (
        <div className="mt-3 border-t border-line pt-3">
          <p>Owner’s choice · {findingLabel(row.ownerFinding)}</p>
          <p>Renter’s choice · {findingLabel(row.renterFinding)}</p>
          <p className="text-muted">Only matching confirmations for this appointment allow an early decision.</p>
        </div>
      )}
    </details>
  );
}

function useTrustAction({ bookingId, stage }: TrustRow, finish: (message: string) => void) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);

  async function save(fields: Record<string, string | boolean | number>, success: string) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/trust", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(30000),
        body: JSON.stringify({ bookingId, stage, ...fields }),
      });
      if (response.status === 409) {
        finish(`Booking #${bookingId} changed. Review the latest information before deciding.`);
        return;
      }
      const result = await response.json();
      if (response.ok && result.ok === true) {
        finish(`Booking #${bookingId} · ${success}.`);
      } else {
        setError(result.error || "The update could not be saved. Check the booking and try again.");
      }
    } catch {
      finish(`Couldn’t confirm the update for booking #${bookingId}. Check the booking’s review status before trying again.`);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return { save, busy, error, setError };
}

function LateFeeRules() {
  return (
    <p>
      Admin confirmation starts a 24-hour grace period and a 14-day return deadline. After the grace period,
      each hour started adds 1/24 of the daily rate. The late fee cannot exceed the actual deposit. It stops
      at the earliest of the agreed new meetup time, the return receipt or the 14-day deadline.
      An agreed time stops limiting fees only if Admin confirms the renter missed that meetup too.
    </p>
  );
}

type FollowUpAction = "CONTACTED" | "INVESTIGATE" | "REPORTED" | "REPEAT_MISS";
const followUpLabels = {
  REPEAT_MISS: { button: "Review replacement meetup", confirm: "Confirm renter missed replacement", success: "replacement meetup decision saved" },
  CONTACTED: { button: "Record private contact", confirm: "Confirm contact", success: "private contact recorded" },
  INVESTIGATE: { button: "Open investigation", confirm: "Confirm investigation", success: "private investigation opened" },
  REPORTED: { button: "Record police report", confirm: "Save reference", success: "police report reference recorded" },
};

function FollowUpForm({ row, action, cancel, finish }: {
  row: TrustRow;
  action: FollowUpAction;
  cancel: () => void;
  finish: (message: string) => void;
}) {
  const { save, busy, error, setError } = useTrustAction(row, finish);
  const [reference, setReference] = useState("");
  const [reason, setReason] = useState("");
  const [review, setReview] = useState(false);
  const repeat = action === "REPEAT_MISS";
  const reporting = action === "REPORTED";
  const valid = repeat ? review && !!reason.trim() && canReviewReplacement(row)
    : !reporting || /^[A-Za-z0-9][A-Za-z0-9/-]{2,63}$/.test(reference.trim());

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid) return;
    if (repeat && row.reschedule) {
      void save({ decision: action, version: row.reschedule.version, reason: reason.trim(), review: true },
        followUpLabels[action].success);
      return;
    }
    const data: Record<string, string> = { decision: action };
    if (reporting) data.reference = reference.trim();
    void save(data, followUpLabels[action].success);
  }

  return (
    <form onSubmit={submit} className="mt-3 space-y-3 rounded-xl bg-wash p-4">
      {repeat && row.reschedule && (
        <>
          <p className="font-semibold">Replacement meetup · {adminDate(row.reschedule.at)}</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Participant role="Owner" name={row.owner} checkIn={row.ownerCheckIn} note={row.ownerNote} />
            <Participant role="Renter" name={row.renter} checkIn={row.renterCheckIn} note={row.renterNote} />
          </div>
          <p>
            These records may concern the first meetup. Check with both participants about the replacement.
            A missing scan alone cannot establish a no-show. If the evidence is unclear, cancel to keep the agreed fee cutoff.
          </p>
          <p>
            Confirmation lets the renter propose another time. The original late fee continues under the same deposit cap and
            14-day deadline, with no extra points deducted and no new grace period.
          </p>
          <label className="flex items-start gap-3">
            <input type="checkbox" required disabled={busy} checked={review} className="mt-1 size-4 shrink-0"
              onChange={event => setReview(event.target.checked)} />
            I reviewed both sides and confirmed the renter missed the replacement meetup too.
          </label>
          <label className="block">
            Reason
            <textarea required maxLength={500} rows={3} className="mt-2 block w-full rounded-xl border border-line p-3"
              disabled={busy} value={reason} onChange={event => { setReason(event.target.value); setError(""); }} />
          </label>
          <p>Use up to 500 characters. Leave out private details.</p>
        </>
      )}
      {action === "CONTACTED" && (
        <p>Have you already contacted the renter privately? This records your follow-up and sends no message.</p>
      )}
      {action === "INVESTIGATE" && (
        <p>Open a private Admin investigation into the outstanding return? This records no finding of fault and files no police report.</p>
      )}
      {reporting && (
        <div>
          <label className="font-semibold" htmlFor="report-reference">Police report reference</label>
          <p id="report-help">Only enter the reference from a report already filed with police. Leave out names, ID numbers and contact details.</p>
          <input
            id="report-reference" autoComplete="off" required maxLength={64} disabled={busy}
            aria-describedby="report-help report-format" aria-invalid={!!reference && !valid}
            className="my-2 block w-full max-w-md rounded-xl border border-line p-3"
            value={reference} onChange={event => { setReference(event.target.value); setError(""); }}
          />
          <p id="report-format" className={reference && !valid ? "text-danger" : "text-muted"}>
            Use 3–64 letters, numbers, slashes or hyphens. Start with a letter or number.
          </p>
        </div>
      )}
      {error && <p role="alert" className="text-danger">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button className="action-primary" disabled={busy || !valid} type="submit">
          {busy ? "Saving…" : followUpLabels[action].confirm}
        </button>
        <button className="action-secondary" type="button" onClick={cancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
}

function FollowUpHistory({ row, historical = false }: { row: TrustRow; historical?: boolean }) {
  const { followUp } = row;
  if (!followUp?.contactedAt && !followUp?.investigatedAt && !followUp?.reportedAt) return null;
  return (
    <div className="mt-3 space-y-1 text-sm">
      {historical && <h4 className="font-semibold">Private Admin history · Past actions only</h4>}
      {followUp.contactedAt && <p>Private contact recorded · {adminDate(followUp.contactedAt)}</p>}
      {followUp.investigatedAt && <p>Investigation opened · {adminDate(followUp.investigatedAt)}</p>}
      {followUp.reportedAt && (
        <p>Police report recorded · {adminDate(followUp.reportedAt)} · <bdi>{followUp.reference}</bdi></p>
      )}
    </div>
  );
}

function PrivateFollowUp({ row, action, disabled, select, finish }: {
  row: TrustRow;
  action?: FollowUpAction;
  disabled: boolean;
  select: (action?: FollowUpAction) => void;
  finish: (message: string) => void;
}) {
  const { followUp, graceEndsAt, returnLimitAt } = row;
  const { missedMeetup, limitReached } = followUpPriority(row);
  const choices: FollowUpAction[] = [];
  if (canReviewReplacement(row)) choices.push("REPEAT_MISS");
  if (!followUp?.contactedAt) choices.push("CONTACTED");
  if (!followUp?.investigatedAt) choices.push("INVESTIGATE");
  else if (!followUp.reportedAt) choices.push("REPORTED");

  return (
    <section className="mt-4 rounded-xl border border-line p-4 text-sm">
      <h4 className="font-semibold">Private Admin follow-up</h4>
      {!followUp?.contactedAt && row.asOf && graceEndsAt && Date.parse(row.asOf) < Date.parse(graceEndsAt) && (
        <p className="mt-2 font-medium">
          Contact the renter privately during the first 24 hours to arrange a safe return. Record the contact afterward.
          The app sends no automatic message.
        </p>
      )}
      {(missedMeetup || limitReached) && (
        <p className="mt-2 rounded-lg bg-caution-surface p-3 font-medium text-caution">
          {missedMeetup && "The agreed meetup passed without a return receipt. "}
          {limitReached && "The 14-day return limit has passed. "}
          Check the item’s whereabouts with both participants now.
        </p>
      )}
      <div className="mt-2 space-y-1 text-muted">
        {graceEndsAt && <p>Grace period ends · <time dateTime={graceEndsAt}>{adminDate(graceEndsAt)}</time></p>}
        {returnLimitAt && <p>Return limit · <time dateTime={returnLimitAt}>{adminDate(returnLimitAt)}</time></p>}
        <LateFeeRules />
      </div>
      <FollowUpHistory row={row} />
      {action ? (
        <FollowUpForm key={action === "REPEAT_MISS" ? row.reschedule?.version : action} row={row} action={action} cancel={() => select()} finish={finish} />
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          {choices.map(choice => (
            <button type="button" className="action-secondary" key={choice} disabled={disabled}
              aria-describedby={rowId(row)} onClick={() => select(choice)}>
              {followUpLabels[choice].button}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function ReviewForm({ row, cancel, finish }: {
  row: TrustRow;
  cancel: () => void;
  finish: (message: string) => void;
}) {
  const { stage } = row;
  const prior = row.decision === "OWNER" || row.decision === "RENTER" ? row.decision : null;
  const reversing = prior !== null;
  const [decision, setDecision] = useState<TrustRow["decision"]>(reversing ? "REVERSE" : null);
  const [reason, setReason] = useState("");
  const [checked, setChecked] = useState(false);
  const { save, busy, error, setError } = useTrustAction(row, finish);
  const confirming = decision === "OWNER" || decision === "RENTER";
  const early = earlyFinding(row);
  const ready = decision && (!early || early === decision) && reason.trim() && (!confirming || checked);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || !decision) return;
    const data: Record<string, string | number> = { decision, reason: reason.trim() };
    if (!reversing && row.returnReview) data.revision = row.returnReview.revision;
    if (confirming && checked) data.review = `both:${row.ownerNote ? 1 : 0}${row.renterNote ? 1 : 0}`;
    void save(data, `${stage.toLowerCase()} ${reversing ? "decision reversed" : "decision saved"}`);
  }

  return (
    <form onSubmit={submit} className="mt-4 space-y-4 rounded-xl bg-wash p-4 sm:p-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <Participant role="Owner" name={row.owner} checkIn={row.ownerCheckIn} note={row.ownerNote} />
        <Participant role="Renter" name={row.renter} checkIn={row.renterCheckIn} note={row.renterNote} />
      </div>
      {reversing ? (
        <div className="space-y-2">
          <p>Reverse the {prior.toLowerCase()}’s {noShowPoints(stage, prior)}-point deduction? You can reverse this decision only once.</p>
          <p className="text-sm">
            {stage === "RETURN" && prior === "OWNER" && "Reversing removes the cap on hourly charges for this missed return. "}
            If the bill has already been calculated at completion, the amount stays the same.
          </p>
        </div>
      ) : (
        <>
          <p className="text-sm">
            Check both statements and the booking record. A check-in attempt cannot prove attendance. A missing scan alone cannot establish a no-show.
            {" "}If a statement is missing, follow up with both participants before deciding. If the evidence is inconclusive, wait or dismiss the case.
          </p>
          {early && <p className="font-medium">Both participants confirmed “{findingLabel(early)}”. Only this finding is available early. If the evidence differs, wait.</p>}
          <fieldset disabled={busy} className="min-w-0">
            <legend className="font-semibold">What did you establish?</legend>
            {(["OWNER", "RENTER", "DISMISS"] as const).filter(choice => !early || choice === early).map(choice => (
              <label key={choice} className="flex cursor-pointer items-start gap-3 py-2">
                <input
                  type="radio" name="decision" value={choice} required className="mt-1 size-4 shrink-0"
                  checked={decision === choice}
                  onChange={() => { setDecision(choice); setChecked(false); }}
                />
                {choice === "DISMISS" ? "Dismiss · No deduction" :
                  missedLabel(stage, choice)}
              </label>
            ))}
          </fieldset>
          {confirming && stage === "RETURN" && (
            <div className="space-y-1 text-sm" role="status">
              {decision === "OWNER" && (
                <p>Confirming an owner no-show caps hourly billing at the scheduled return time.</p>
              )}
              {decision === "RENTER" && <LateFeeRules />}
              {row.returnOutstanding && (
                <p>The {decision === "OWNER" ? "owner" : "renter"} will need to propose a new return time for the {decision === "OWNER" ? "renter" : "owner"} to approve.</p>
              )}
            </div>
          )}
          {confirming && (
            <label className="flex cursor-pointer items-start gap-3 text-sm">
              <input
                type="checkbox" required disabled={busy} checked={checked} className="mt-1 size-4 shrink-0"
                onChange={event => setChecked(event.target.checked)}
              />
              I reviewed both sides and considered any follow-up with the participants.
            </label>
          )}
        </>
      )}
      <div>
        <label className="font-semibold" htmlFor="review-reason">Reason</label>
        <p className="text-sm text-muted" id="review-reason-help">Use up to 500 characters. Leave out private details.</p>
        <textarea
          className="mt-2 block w-full rounded-xl border border-line p-3" rows={3} required maxLength={500}
          id="review-reason" aria-describedby="review-reason-help" disabled={busy} value={reason}
          onChange={event => { setReason(event.target.value); setError(""); }}
        />
      </div>
      {error && <p role="alert" className="text-danger">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={busy || !ready} className="action-primary">
          {busy ? "Saving…" : reversing ? "Confirm reversal" : "Save decision"}
        </button>
        <button type="button" disabled={busy} className="action-secondary" onClick={cancel}>Cancel</button>
      </div>
    </form>
  );
}

export function TrustReviews({ outstanding = [], pending, reviewed }: {
  outstanding?: TrustRow[];
  pending: TrustRow[];
  reviewed: TrustRow[];
}) {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const [editing, setEditing] = useState<{ id: string; action?: FollowUpAction } | null>(null);
  const [message, setMessage] = useState("");
  const status = useRef<HTMLParagraphElement>(null);
  const reviewing = !!editing && [...outstanding, ...pending, ...reviewed]
    .some(row => canReview(row) && rowId(row) === editing.id &&
      (editing.action !== "REPEAT_MISS" || canReviewReplacement(row)) &&
      (!editing.action || row.returnOutstanding));

  function refresh(message: string) {
    setEditing(null);
    setMessage(message);
    if (message) status.current?.focus();
    startTransition(() => router.refresh());
  }

  return (
    <div className="task-stack [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p ref={status} role="status" tabIndex={-1} className="text-brand">{message}</p>
        <button className="action-secondary" disabled={reviewing || refreshing} onClick={() => refresh("")}>
          {refreshing ? "Refreshing…" : "Refresh reviews"}
        </button>
      </div>
      {[
        {
          title: "Overdue returns", rows: outstanding, empty: "No outstanding returns on this page.",
          guidance: "Open each booking and check the return record. Follow up with both participants to confirm who has the item and arrange its return if needed. An attendance decision leaves the return open until receipt is recorded.",
        },
        { title: "Awaiting review", rows: pending, empty: "No other meetups awaiting review on this page." },
        { title: "Recent decisions", rows: reviewed, empty: "No other decisions on this page." },
      ].map(group => (
        <section key={group.title} className="surface min-w-0">
          <h2 className="section-title">{group.title} ({group.rows.length})</h2>
          {group.guidance && group.rows.length > 0 && (
            <p className="mt-3 max-w-3xl rounded-xl bg-caution-surface p-4 text-sm text-caution">{group.guidance}</p>
          )}
          {!group.rows.length && <p className="mt-3 text-muted">{group.empty}</p>}
          <ol className="divide-y divide-line">
            {group.rows.map(row => {
              const id = rowId(row);
              const reviewAt = decisionTime(row);
              const actionable = canReview(row);
              const early = earlyFinding(row);
              const privateReview = row.stage === "RETURN" && row.decision === "RENTER" && row.returnOutstanding;
              const { missedMeetup, limitReached } = followUpPriority(row);
              const deciding = editing?.id === id && !editing.action;
              return (
                <li className="py-5 last:pb-0" key={id}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-[1_1_20rem]">
                      {row.returnOutstanding && (
                        <p className="mb-1 text-sm font-semibold text-caution">
                          {privateReview && (missedMeetup || limitReached) && "Priority follow-up · "}
                          Return overdue · Awaiting return receipt
                        </p>
                      )}
                      <h3 id={id} className="font-semibold">
                        {row.stage === "PICKUP" ? "Pickup" : "Return"} · <bdi>{row.title}</bdi>
                      </h3>
                      <p className="mt-1 text-sm text-muted">
                        <AdminRecordLink kind="bookings" id={row.bookingId}>Booking #{row.bookingId}</AdminRecordLink>
                        {" · "}Due <time dateTime={row.dueAt}>{adminDate(row.dueAt)}</time>
                      </p>
                      <p className="mt-1 text-sm">Owner · <bdi>{row.owner}</bdi> &nbsp; Renter · <bdi>{row.renter}</bdi></p>
                      {row.openDisputeId != null && (
                        <p className="mt-2 text-sm">
                          <Link className="font-medium text-brand underline" href={`/admin/disputes/${row.openDisputeId}`} prefetch={false}>
                            Open dispute #{row.openDisputeId}
                          </Link>
                          {!row.decision && " · Attendance review is paused until the dispute is resolved."}
                        </p>
                      )}
                      {row.returnOutstanding && !row.decision && !actionable && row.openDisputeId == null && (
                        <p className="mt-2 text-sm text-muted">
                          Investigate now. Refresh reviews at{" "}
                          <time dateTime={new Date(reviewAt).toISOString()}>{adminDate(new Date(reviewAt))}</time>{" "}
                          for a decision{row.returnReview ? " or earlier if both participants confirm the same finding" : ""}.
                        </p>
                      )}
                      {row.returnOutstanding && actionable && !row.decision && (
                        <p className="mt-2 text-sm font-medium">
                          {early ? <>Both confirmed “{findingLabel(early)}”. Early review available.</> : "Awaiting attendance review"}
                        </p>
                      )}
                      {row.decision && (
                        <div className="mt-3 text-sm">
                          <p className="font-medium">{decisionSummary(row)}</p>
                          {row.stage === "RETURN" && row.decision === "OWNER" && (
                            <p>Hourly billing is capped at the scheduled return time.</p>
                          )}
                          <p className="text-muted">Admin reviewed · {adminDate(row.decidedAt)}</p>
                          <p className="mt-1 whitespace-pre-wrap" dir="auto">{row.reason}</p>
                          <ReturnPlan row={row} />
                        </div>
                      )}
                    </div>
                    {actionable && !deciding && (
                      <button
                        className="action-secondary" aria-describedby={id} disabled={reviewing || refreshing}
                        onClick={() => { setEditing({ id }); setMessage(""); }}
                      >
                        {row.decision ? "Reverse decision" : "Review attendance"}
                      </button>
                    )}
                  </div>
                  {row.returnOutstanding && !row.decision && !deciding && <InvestigateReturn row={row} />}
                  {privateReview ? (
                    <PrivateFollowUp
                      row={row} disabled={reviewing || refreshing}
                      action={reviewing && editing?.id === id ? editing.action : undefined}
                      select={action => { setEditing(action ? { id, action } : null); setMessage(""); }}
                      finish={refresh}
                    />
                  ) : row.stage === "RETURN" && <FollowUpHistory row={row} historical />}
                  {actionable && deciding && (
                    <ReviewForm
                      key={`${Number(!!row.ownerNote)}${Number(!!row.renterNote)}`}
                      row={row} cancel={() => setEditing(null)} finish={refresh}
                    />
                  )}
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}
