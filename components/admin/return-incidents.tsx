"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import type { ReturnIncident } from "@/lib/return-policy/admin-queue";
import { adminDate, AdminRecordLink, DetailFields } from "./ui";

const incidentLabels = {
  OWNER_SILENCE: "No owner response at escalation",
  RENTER_SILENCE: "No renter response at escalation",
  NEITHER: "Neither arrival verified at escalation",
};

function IncidentReview({ row, finish }: {
  row: ReturnIncident;
  finish: (message: string) => void;
}) {
  const sending = useRef(false);
  const [reason, setReason] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { bookingId, revision } = row;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || !reviewed || !reason.trim()) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/trust", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(30_000),
        body: JSON.stringify({
          bookingId, stage: "RETURN", decision: "CLEAR_RETURN_INCIDENT", revision, reviewed, reason: reason.trim(),
        }),
      });
      const result = await response.json();
      if (response.ok && result.ok === true) {
        finish(`Booking #${bookingId} · Review closed. No funds moved.`);
        return;
      }
      if (response.status === 409) {
        setReviewed(false);
        finish(`Booking #${bookingId} changed. Review its latest details before deciding.`);
      } else {
        setError(result.error || "The review could not be saved.");
      }
    } catch {
      setError("Couldn’t confirm the change. Refresh reviews and check the booking before retrying.");
    }
    sending.current = false;
    setBusy(false);
  }

  return (
    <details className="mt-2">
      <summary className="py-3 font-medium text-brand">Review escalation for booking #{bookingId}</summary>
      <form method="post" onSubmit={submit} className="grid gap-3 bg-wash p-4 text-sm">
        <p>
          Close this escalation and lift its temporary restrictions only. The usual deposit and settlement rules
          still apply. This leaves custody, disputes, trust scores and other restrictions unchanged.
        </p>
        <label className="grid gap-1">
          Private review reason
          <textarea required maxLength={500} value={reason} onChange={event => setReason(event.target.value)}
            disabled={busy} className="min-w-0 rounded-lg border border-line p-3" />
        </label>
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1 size-4 shrink-0" required disabled={busy}
            checked={reviewed} onChange={event => setReviewed(event.target.checked)} />
          I reviewed both sides and the booking record. Save my reason in the audit log.
        </label>
        {error && <p role="alert" className="text-danger">{error}</p>}
        <button className="action-primary justify-self-start" disabled={busy || !reviewed || !reason.trim()}>
          {busy ? "Saving…" : "Clear restrictions after review"}
        </button>
      </form>
    </details>
  );
}

export function ReturnIncidents({ rows }: { rows: ReturnIncident[] }) {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const [message, setMessage] = useState("");
  const status = useRef<HTMLParagraphElement>(null);

  function finish(text: string) {
    setMessage(text);
    status.current?.focus();
    startTransition(() => router.refresh());
  }

  return (
    <section className="surface mb-6 min-w-0" aria-busy={refreshing}>
      <h2 className="section-title">Return follow-up ({rows.length})</h2>
      <p ref={status} role="status" tabIndex={-1} className="text-brand">{message}</p>
      {!rows.length ? <p className="mt-2 text-muted">No new return cases on this page.</p> : (
        <p className="mt-2 max-w-3xl text-sm text-muted">
          Check the booking and contact both participants. A missed handoff alone does not establish fault or theft.
          First arrivals stay recorded when GPS checks expire.
        </p>
      )}
      <ol className="divide-y divide-line">
        {rows.map(row => (
          <li className="py-5 last:pb-0" key={`${row.bookingId}-${row.revision}`}>
            <h3 className="mb-3 font-semibold">
              <AdminRecordLink kind="bookings" id={row.bookingId}>Booking #{row.bookingId}</AdminRecordLink>
              {" · "}{row.resolvedAt ? "Reviewed · Awaiting return receipt"
                : row.incident ? incidentLabels[row.incident]
                : row.reportedAt ? "Missed handoff reported" : "Overdue · Awaiting return receipt"}
            </h3>
            {!row.resolvedAt && row.incident === "RENTER_SILENCE" && (
              <p className="mb-3 bg-caution-surface p-3 text-sm text-caution">
                Deposit frozen. New rentals are temporarily restricted for the renter.
              </p>
            )}
            <DetailFields fields={[
              ["Original return", adminDate(row.originalDueAt)],
              ["Agreed return", adminDate(row.dueAt)],
              ["Appointment under review", adminDate(row.incidentDueAt ?? null)],
              ["Owner’s first verified arrival", adminDate(row.ownerAt)],
              ["Renter’s first verified arrival", adminDate(row.renterAt)],
              ["Missed handoff reported", adminDate(row.reportedAt)],
              ["Escalated for review", adminDate(row.escalatedAt)],
              ["Arrivals for this appointment", row.ownerPresent
                ? (row.renterPresent ? "Both participants" : "Owner only")
                : (row.renterPresent ? "Renter only" : "Neither verified")],
              ["Physical return receipt", adminDate(row.receivedAt)],
            ]} />
            <details className="mt-2 text-sm">
              <summary className="py-3 font-medium text-brand">Private return statements</summary>
              <DetailFields fields={[
                ["Owner", <bdi key="owner">{row.ownerNote || "No statement submitted."}</bdi>],
                ["Renter", <bdi key="renter">{row.renterNote || "No statement submitted."}</bdi>],
              ]} />
            </details>
            {!row.resolvedAt && row.incident && row.escalatedAt && <IncidentReview row={row} finish={finish} />}
          </li>
        ))}
      </ol>
    </section>
  );
}
