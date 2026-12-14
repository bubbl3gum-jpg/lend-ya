"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import { noShowPoints, type Stage, type TrustRow } from "@/lib/trust/policy";
import { AdminRecordLink, adminDate } from "./ui";

function rowId(row: TrustRow) {
  return `${row.bookingId}-${row.stage}-${row.decision}`;
}

function canReview(row: TrustRow) {
  if (row.decision) return row.decision === "OWNER" || row.decision === "RENTER";
  return row.openDisputeId == null;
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

function ReturnPlan({ row }: { row: TrustRow }) {
  const { decision, reschedule } = row;
  if (row.stage !== "RETURN" || (decision !== "OWNER" && decision !== "RENTER")) return null;
  const proposer = decision === "OWNER" ? "owner" : "renter";
  const approver = decision === "OWNER" ? "renter" : "owner";
  const active = row.returnOutstanding && row.openDisputeId == null;
  if (!reschedule && !active) return null;
  return (
    <div className="mt-3 rounded-xl bg-wash p-3 text-sm">
      {reschedule && (
        <p>
          <strong>Return proposal #{reschedule.version}</strong> · {reschedule.accepted ? "Accepted" : reschedule.declined ? "Declined" : "Proposed"}
          <time className="block" dateTime={reschedule.at}>{adminDate(reschedule.at)}</time>
        </p>
      )}
      {active && (
        <p>
          {reschedule?.accepted ? "Both participants agreed on the time. The return still needs a receipt."
            : reschedule && !reschedule.declined ? `Waiting for the ${approver} to approve the ${proposer}’s proposal.`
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

function ReviewForm({ row, cancel, finish }: {
  row: TrustRow;
  cancel: () => void;
  finish: (message: string) => void;
}) {
  const { bookingId, stage } = row;
  const prior = row.decision === "OWNER" || row.decision === "RENTER" ? row.decision : null;
  const reversing = prior !== null;
  const [decision, setDecision] = useState<TrustRow["decision"]>(reversing ? "REVERSE" : null);
  const [reason, setReason] = useState("");
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const confirming = decision === "OWNER" || decision === "RENTER";
  const ready = decision && reason.trim() && (!confirming || checked);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/trust", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(30000),
        body: JSON.stringify({
          bookingId, stage, decision, reason: reason.trim(),
          ...(confirming && checked ? { review: `both:${row.ownerNote ? 1 : 0}${row.renterNote ? 1 : 0}` } : {}),
        }),
      });
      if (response.status === 409) {
        finish(`Booking #${bookingId} changed. Review the latest information before deciding.`);
        return;
      }
      const result = await response.json();
      if (response.ok && result.ok === true) {
        finish(`Booking #${bookingId} · ${stage.toLowerCase()} ${reversing ? "decision reversed" : "decision saved"}.`);
      } else {
        setError(result.error || "The decision could not be saved. Check the booking and try again.");
      }
    } catch {
      finish(`Couldn’t confirm the update for booking #${bookingId}. Check the booking’s review status before trying again.`);
    } finally {
      sending.current = false;
      setBusy(false);
    }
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
          <fieldset disabled={busy} className="min-w-0">
            <legend className="font-semibold">What did you establish?</legend>
            {(["OWNER", "RENTER", "DISMISS"] as const).map(choice => (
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
  const [editing, setEditing] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const status = useRef<HTMLParagraphElement>(null);
  const reviewing = !!editing && [...outstanding, ...pending, ...reviewed]
    .some(row => canReview(row) && rowId(row) === editing);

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
              const actionable = canReview(row);
              return (
                <li className="py-5 last:pb-0" key={id}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-[1_1_20rem]">
                      {row.returnOutstanding && (
                        <p className="mb-1 text-sm font-semibold text-caution">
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
                      {row.returnOutstanding && actionable && !row.decision && (
                        <p className="mt-2 text-sm font-medium">Awaiting attendance review</p>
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
                    {actionable && editing !== id && (
                      <button
                        className="action-secondary" aria-describedby={id} disabled={reviewing || refreshing}
                        onClick={() => { setEditing(id); setMessage(""); }}
                      >
                        {row.decision ? "Reverse decision" : "Review attendance"}
                      </button>
                    )}
                  </div>
                  {actionable && editing === id && (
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
