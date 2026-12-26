"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import {
  attendanceReviewAt, GRACE_MINUTES, TEST_RECOVERY_MINUTES, noShowPoints, returnUpdateText,
  type ReturnUpdateCode, type Stage, type TrustRow,
} from "@/lib/trust/policy";
import { AdminRecordLink, adminDate } from "./ui";

function rowId(row: TrustRow) {
  return `${row.bookingId}-${row.stage}-${row.decision}`;
}

function canReview(row: TrustRow, reviewAt = attendanceReviewAt(row.stage, Date.parse(row.dueAt), row.reviewMinutes)) {
  if (row.decision) return row.decision === "OWNER" || row.decision === "RENTER";
  return row.openDisputeId == null && !!row.asOf && Date.parse(row.asOf) >= reviewAt;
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

function LateFeeRules({ fast }: { fast?: boolean }) {
  return (
    <p>
      Admin confirmation starts a {fast ? `${TEST_RECOVERY_MINUTES}-minute Developer Mode` : "24-hour"} grace period and a 14-day return deadline. After the grace period,
      each hour started adds 1/24 of the daily rate. The late fee cannot exceed the actual deposit. It stops
      at the earliest of the agreed new meetup time, the return receipt or the 14-day deadline.
      An agreed time stops limiting fees only if Admin confirms the renter missed that meetup too.
    </p>
  );
}

type FollowUpAction = "CONTACTED" | "INVESTIGATE" | "REPORTED" | "REPEAT_MISS";
type CaseAction = FollowUpAction | "OWNER_UPDATE";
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
    <form data-motion="enter" onSubmit={submit} className="mt-3 space-y-3 rounded-xl bg-wash p-4">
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
        <button className="action-primary" data-motion={busy ? "progress" : undefined} disabled={busy || !valid} type="submit">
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

const updateOptions = Object.entries(returnUpdateText) as [ReturnUpdateCode, string][];
const updateLabels: Record<ReturnUpdateCode, string> = {
  REVIEWING: "Reviewing the case",
  CONTACTING: "Contacting the renter",
  ARRANGE_RETURN: "Check the proposed return time",
  SUPPORT: "Contact customer service",
  OUTSTANDING: "Return still outstanding",
};

function needsOwnerUpdate({ returnCase: details }: TrustRow) {
  const { requestedAt, update } = details ?? {};
  return !!requestedAt && (!update || Date.parse(requestedAt) >= Date.parse(update.at));
}

function OwnerUpdateForm({ row, cancel, finish }: {
  row: TrustRow;
  cancel: () => void;
  finish: (message: string) => void;
}) {
  const { save, busy, error, setError } = useTrustAction(row, finish);
  const [code, setCode] = useState("");
  const preview = updateOptions.find(([key]) => key === code)?.[1];
  const unchanged = code === row.returnCase?.update?.code && !needsOwnerUpdate(row);

  function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preview || unchanged || !row.returnCase) return;
    void save({ decision: "OWNER_UPDATE", update: code, previous: row.returnCase.update?.at ?? "" },
      "update published to the owner’s booking");
  }

  return (
    <form data-motion="enter" className="mt-3 space-y-3" onSubmit={publish} aria-busy={busy}>
      <label className="block font-semibold">
        Choose an update for <bdi>{row.owner}</bdi>
        <select required value={code} disabled={busy} className="mt-2 block min-h-11 w-full max-w-md rounded-xl border border-line px-3"
          onChange={event => { setCode(event.target.value); setError(""); }}>
          <option value="">Select an update</option>
          {updateOptions.map(([key]) => (
            <option key={key} value={key}>{updateLabels[key]}</option>
          ))}
        </select>
      </label>
      <div role="status" className="rounded-lg bg-surface p-3">
        <p className="font-semibold">Owner preview · Booking #{row.bookingId}</p>
        <p className="mt-1">{preview ?? "Select an update to preview the exact wording."}</p>
        {unchanged && <p className="mt-1 font-semibold">This update is already on the booking.</p>}
      </div>
      <p>Only the owner sees this update on the booking. The audit log records who published it and when.</p>
      {error && <p role="alert" className="text-danger">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button type="submit" data-motion={busy ? "progress" : undefined} className="action-primary" disabled={busy || !preview || unchanged}>
          {busy ? "Publishing…" : "Publish to owner’s booking"}
        </button>
        <button type="button" className="action-secondary" onClick={cancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
}

function ReturnCaseActions({ row, action, disabled, select, finish }: {
  row: TrustRow;
  action?: CaseAction;
  disabled: boolean;
  select: (action?: CaseAction) => void;
  finish: (message: string) => void;
}) {
  const { followUp, graceEndsAt, returnLimitAt } = row;
  const { requestedAt, update } = row.returnCase ?? {};
  const needsUpdate = needsOwnerUpdate(row);
  const { missedMeetup, limitReached } = followUpPriority(row);
  const choices: FollowUpAction[] = [];
  if (canReviewReplacement(row)) choices.push("REPEAT_MISS");
  if (!followUp?.contactedAt) choices.push("CONTACTED");
  if (!followUp?.investigatedAt) choices.push("INVESTIGATE");
  else if (!followUp.reportedAt) choices.push("REPORTED");

  return (
    <div className="mt-4 space-y-4 text-sm">
      {row.returnCase && (
        <section className="rounded-xl bg-wash p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-[1_1_20rem] space-y-1">
              <h4 className="font-semibold">Owner updates</h4>
              {requestedAt && (
                <p className={needsUpdate ? "inline-block rounded-lg bg-caution-surface px-3 py-2 font-semibold text-caution" : "text-muted"}>
                  Owner requested follow-up · <time dateTime={requestedAt}>{adminDate(requestedAt)}</time>
                  {needsUpdate && " · Update needed"}
                </p>
              )}
              {update ? (
                <>
                  <p className="text-muted">Published · <time dateTime={update.at}>{adminDate(update.at)}</time></p>
                  <p>{returnUpdateText[update.code]}</p>
                </>
              ) : <p className="text-muted">No update published yet.</p>}
            </div>
            {action !== "OWNER_UPDATE" && (
              <button type="button" className="action-primary" aria-describedby={rowId(row)}
                disabled={disabled} onClick={() => select("OWNER_UPDATE")}>
                Update owner
              </button>
            )}
          </div>
          {action === "OWNER_UPDATE" && (
            <OwnerUpdateForm key={update?.at} row={row} cancel={() => select()} finish={finish} />
          )}
        </section>
      )}
      <section className="rounded-xl border border-line p-4">
        <h4 className="font-semibold">Private Admin follow-up</h4>
        {row.returnCase && (
          <p className="mt-1">
            The owner sees the status and time of contact, investigation and police report entries.
            Private notes and report references stay with Admin.
          </p>
        )}
        {!followUp?.contactedAt && row.asOf && graceEndsAt && Date.parse(row.asOf) < Date.parse(graceEndsAt) && (
          <p className="mt-2 font-medium">
            Contact the renter privately before the grace period ends to arrange a safe return. Record the contact afterward.
            Recording contact does not send a message to the renter.
          </p>
        )}
        {row.fastRecovery && !row.reschedule && graceEndsAt && row.asOf && Date.parse(row.asOf) >= Date.parse(graceEndsAt) && (
          <p className="mt-2 font-medium text-caution">The grace period ended. No new return time is recorded. Check for replies and contact both people before investigating.</p>
        )}
        {(missedMeetup || limitReached) && (
          <p className="mt-2 rounded-lg bg-caution-surface p-3 font-medium text-caution">
            {missedMeetup && "The agreed meetup passed without a return receipt. "}
            {limitReached && "The 14-day return limit has passed. "}
            Check the item’s whereabouts with both participants now.
          </p>
        )}
        <FollowUpHistory row={row} />
        {action && action !== "OWNER_UPDATE" ? (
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
        {!followUp?.investigatedAt && (
          <p className="mt-2 text-muted">After opening an investigation, you can record a report already filed with police.</p>
        )}
        <div className="mt-3 space-y-1 text-muted">
          {graceEndsAt && <p>Grace period ends · <time dateTime={graceEndsAt}>{adminDate(graceEndsAt)}</time></p>}
          {returnLimitAt && <p>Return limit · <time dateTime={returnLimitAt}>{adminDate(returnLimitAt)}</time></p>}
          <details className="disclosure">
            <summary>How late fees work</summary>
            <LateFeeRules fast={row.fastRecovery} />
          </details>
        </div>
      </section>
    </div>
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
  const ready = decision && reason.trim() && (!confirming || checked);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || !decision) return;
    const data: Record<string, string> = { decision, reason: reason.trim() };
    if (confirming && checked) data.review = `both:${row.ownerNote ? 1 : 0}${row.renterNote ? 1 : 0}${(row.reviewMinutes ?? GRACE_MINUTES) < GRACE_MINUTES ? ":test" : ""}`;
    void save(data, `${stage.toLowerCase()} ${reversing ? "decision reversed" : "decision saved"}`);
  }

  return (
    <form data-motion="enter" onSubmit={submit} className="mt-4 space-y-4 rounded-xl bg-wash p-4 sm:p-5">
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
              {decision === "RENTER" && <LateFeeRules fast={(row.reviewMinutes ?? GRACE_MINUTES) < GRACE_MINUTES} />}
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
        <button type="submit" data-motion={busy ? "progress" : undefined} disabled={busy || !ready} className="action-primary">
          {busy ? "Saving…" : reversing ? "Confirm reversal" : "Save decision"}
        </button>
        <button type="button" disabled={busy} className="action-secondary" onClick={cancel}>Cancel</button>
      </div>
    </form>
  );
}

function useReviewRefresh(clearEditing: () => void) {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const [message, setMessage] = useState("");
  const status = useRef<HTMLParagraphElement>(null);

  function refresh(message: string) {
    clearEditing();
    setMessage(message);
    if (message) status.current?.focus();
    startTransition(() => router.refresh());
  }

  return { refresh, refreshing, message, setMessage, status };
}

export function BookingReturnCase({ row }: { row: TrustRow }) {
  const [action, setAction] = useState<CaseAction>();
  const { refresh, refreshing, message, setMessage, status } = useReviewRefresh(() => setAction(undefined));
  if (!row.returnCase || !row.returnOutstanding || row.stage !== "RETURN" || row.decision !== "RENTER") return null;
  return (
    <section className="surface mb-6 min-w-0 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="section-title">Overdue return</h2>
        <button type="button" className="action-secondary" disabled={!!action || refreshing} onClick={() => refresh("")}>
          {refreshing ? "Refreshing…" : "Refresh case"}
        </button>
      </div>
      <p ref={status} role="status" tabIndex={-1} className="text-brand">{message}</p>
      <h3 id={rowId(row)} className="mt-3 font-semibold">
        Renter missed return · Confirmed <time dateTime={row.returnCase.confirmedAt}>{adminDate(row.returnCase.confirmedAt)}</time>
      </h3>
      <p className="mt-1 text-sm">Owner · <bdi>{row.owner}</bdi> &nbsp; Renter · <bdi>{row.renter}</bdi></p>
      <div className="mt-2 flex flex-wrap gap-3 text-sm font-medium text-brand">
        <Link className="underline" href="/admin/trust" prefetch={false}>Trust reviews</Link>
        {row.openDisputeId != null && (
          <Link className="underline" href={`/admin/disputes/${row.openDisputeId}`} prefetch={false}>
            Open dispute #{row.openDisputeId}
          </Link>
        )}
      </div>
      <ReturnPlan row={row} />
      <ReturnCaseActions row={row} action={action} disabled={!!action || refreshing}
        select={choice => { setAction(choice); setMessage(""); }} finish={refresh} />
    </section>
  );
}

export function TrustReviews({ outstanding = [], pending, reviewed }: {
  outstanding?: TrustRow[];
  pending: TrustRow[];
  reviewed: TrustRow[];
}) {
  const [editing, setEditing] = useState<{ id: string; action?: CaseAction } | null>(null);
  const { refresh, refreshing, message, setMessage, status } = useReviewRefresh(() => setEditing(null));
  const reviewing = !!editing && [...outstanding, ...pending, ...reviewed]
    .some(row => canReview(row) && rowId(row) === editing.id &&
      (editing.action !== "OWNER_UPDATE" || row.returnCase) &&
      (editing.action !== "REPEAT_MISS" || canReviewReplacement(row)) &&
      (!editing.action || row.returnOutstanding));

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
              const reviewAt = attendanceReviewAt(row.stage, Date.parse(row.dueAt), row.reviewMinutes);
              const actionable = canReview(row, reviewAt);
              const returnReview = row.stage === "RETURN" && row.decision === "RENTER" && row.returnOutstanding;
              const { missedMeetup, limitReached } = followUpPriority(row);
              const deciding = editing?.id === id && !editing.action;
              return (
                <li className="py-5 last:pb-0" key={id}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-[1_1_20rem]">
                      {row.returnOutstanding && (
                        <p className="mb-1 text-sm font-semibold text-caution">
                          {returnReview && (missedMeetup || limitReached || needsOwnerUpdate(row)) && "Priority follow-up · "}
                          Return overdue · Awaiting return receipt
                        </p>
                      )}
                      <h3 id={id} className="font-semibold">
                        {row.stage === "PICKUP" ? "Pickup" : "Return"} · <bdi>{row.title}</bdi>
                      </h3>
                      <p className="mt-1 text-sm text-muted">
                        <AdminRecordLink kind="bookings" id={row.bookingId}>Booking #{row.bookingId}</AdminRecordLink>
                        {" · "}<Link prefetch={false} className="font-semibold text-brand underline" href={`/admin/bookings/${row.bookingId}#meetup-activity`}>View meetup activity</Link>
                        {" · "}Due <time dateTime={row.dueAt}>{adminDate(row.dueAt)}</time>
                      </p>
                      <p className="mt-1 text-sm">Owner · <bdi>{row.owner}</bdi> &nbsp; Renter · <bdi>{row.renter}</bdi></p>
                      {!row.decision && (row.reviewMinutes ?? GRACE_MINUTES) < GRACE_MINUTES && (
                        <p className="mt-1 text-sm font-medium text-caution">Developer Mode · Review opened after {row.reviewMinutes} {row.reviewMinutes === 1 ? "minute" : "minutes"}.</p>
                      )}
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
                          Both people have time to explain the delay. Refresh reviews at{" "}
                          <time dateTime={new Date(reviewAt).toISOString()}>{adminDate(new Date(reviewAt))}</time>{" "}
                          to review attendance.
                        </p>
                      )}
                      {row.returnOutstanding && actionable && !row.decision && (
                        <p className="mt-2 text-sm font-medium">
                          {row.checkOn === "BOTH"
                            ? "Check on both participants. Neither has a verified return arrival or recent booking-linked message."
                            : row.checkOn
                              ? `Check on the ${row.checkOn === "OWNER" ? "owner" : "renter"}. No verified return arrival or recent booking-linked message.`
                              : "Awaiting attendance review"}
                          {row.checkOn && " Check for other replies and location issues before deciding. Simulated check-ins do not verify attendance."}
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
                  {returnReview ? (
                    <ReturnCaseActions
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
