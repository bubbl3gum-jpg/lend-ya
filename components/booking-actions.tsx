"use client";
import { Disclosure } from "./contextual-ui";
import { useCallback, useState, useSyncExternalStore, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { MeetupVerification } from "@/components/meetup-verification";
import { RentalEvidenceForm } from "@/components/rental-evidence-form";
import { formatCredits } from "@/lib/wallet/types";

const subscribeHydration = () => () => {};
const clientReady = () => true;
const serverNotReady = () => false;

type BookingActionsProps = {
  videosEnabled?: boolean;
  damagePolicy?: boolean;
  expired?: boolean;
  acceptanceDeposit?: { amount: string; held: boolean };
  documentationPilot?: boolean;
  meetupRequired?: boolean;
  automaticMeetup?: boolean;
  bookingId: number;
  currentUserId: number;
  ownerId: number;
  renterId: number;
  status: string;
  physicalStage: string;
  handoffPerformerId?: number | null;
  hasDispute?: boolean;
  inspectionRecorded?: boolean;
};
// Keep the dashboard row consistent with the committed PATCH while Next
// refreshes the server-rendered charges, meetup and status.
export function PendingBookingRow({
  title, children, ...props
}: BookingActionsProps & { title: ReactNode; children: ReactNode }) {
  const [accepted, setAccepted] = useState(false);
  const status = accepted ? "CONFIRMED" : "PENDING";
  return (
    <article aria-label={`Booking #${props.bookingId}: ${status}`} className="rental-row">
      <div className="rental-row-heading">
        {title}
        <span className="rental-state" data-status={status}>{accepted ? "Confirmed" : "Requested"}</span>
      </div>
      {accepted ? (
        <p role="status" className="mt-2 text-sm text-brand">Request accepted. Open the booking to prepare for pickup.</p>
      ) : (
        <>
          {children}
          <div className="mt-3">
            <BookingControls {...props} onAccepted={() => setAccepted(true)} />
          </div>
        </>
      )}
    </article>
  );
}

export function BookingActions(props: BookingActionsProps) {
  return <BookingControls {...props} />;
}

function BookingControls({
  onAccepted,
  videosEnabled = false,
  damagePolicy = false,
  expired = false,
  acceptanceDeposit,
  documentationPilot = false,
  meetupRequired = false,
  automaticMeetup = false,
  bookingId,
  currentUserId,
  ownerId,
  renterId,
  status,
  physicalStage,
  hasDispute = false,
  inspectionRecorded = false,
}: BookingActionsProps & { onAccepted?: () => void }) {
  const ready = useSyncExternalStore(
    subscribeHydration,
    clientReady,
    serverNotReady,
  );
  const router = useRouter();
  const [meetupEnabled, setMeetupEnabled] = useState(meetupRequired),
    [meetupProof, setMeetupProof] = useState<string | null>(null);
  const [evidenceReady, setEvidenceReady] = useState(!automaticMeetup);
  const onMeetup = useCallback(
    (enabled: boolean, proof: string | null, ready = false) => {
      setMeetupEnabled(enabled);
      setMeetupProof(proof);
      setEvidenceReady(ready);
    },
    [],
  );
  const [busy, setBusy] = useState(false);
  const [acceptedId, setAcceptedId] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [reason, setReason] = useState("");
  const [disputeOpen, setDisputeOpen] = useState(false);
  const [disputeReason, setDisputeReason] = useState("");
  const [disputeDescription, setDisputeDescription] = useState("");
  const isOwner = currentUserId === ownerId;
  const isBorrower = currentUserId === renterId;
  const isParticipant = isOwner || isBorrower;
  const saved = (feedback: string) => {
    setMessage(feedback);
    router.refresh();
  };
  async function send(action: string, body: Record<string, unknown> = {}) {
    let confirmation = action === "dispute"
      ? "Open a dispute for administrative review?"
      : `Confirm ${action} booking?`;
    if (action === "accept" && acceptanceDeposit !== undefined) {
      const { amount, held } = acceptanceDeposit;
      const deposit = Number(amount) === 0
        ? "No deposit is required."
        : held
          ? `The renter’s deposit of ${formatCredits(amount)} credits is already held.`
          : `We’ll hold ${formatCredits(amount)} credits from the renter’s wallet when you accept.`;
      confirmation = `Accept this rental? ${deposit} The fee covers verified pickup to return receipt. You receive it after completion and Admin approval.`;
    }
    if (!window.confirm(confirmation)) return false;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(
        action === "dispute"
          ? `/api/bookings/${bookingId}/dispute`
          : `/api/bookings/${bookingId}`,
        {
          method: action === "dispute" ? "POST" : "PATCH",
          headers: {
            "Content-Type": "application/json",
            ...(documentationPilot
              ? { "X-Hustlen-Documentation-Agreement": "1" }
              : {}),
          },
          body: JSON.stringify({ action, ...body }),
        },
      );
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error || "Unable to update booking.");
      if (action === "accept" && result.booking?.id === bookingId && result.booking.status === "CONFIRMED") {
        setAcceptedId(bookingId);
        onAccepted?.();
      }
      window.dispatchEvent(new Event("rentals:changed"));
      saved(
        action === "dispute"
          ? "Dispute saved. Administrative review is required."
          : "Booking updated.",
      );
      return true;
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "Unable to update booking.",
      );
      return false;
    } finally {
      setBusy(false);
    }
  }
  if (status === "PENDING" && acceptedId === bookingId) {
    return <p role="status" className="text-sm text-brand">Request accepted. Preparing pickup details…</p>;
  }
  const buttonClass = "action-secondary justify-center text-sm disabled:opacity-50";
  return (
    <div
      className="space-y-4"
      data-booking-ready={String(ready)}
      aria-busy={!ready}
    >
      <fieldset
        className="rental-actions"
        disabled={!ready}
        aria-label="Rental actions"
      >
        {(status === "PENDING" || status === "CONFIRMED") && isParticipant ? (
          <>
            {status === "PENDING" && isOwner && (
              <button
                disabled={busy}
                onClick={() => send("accept")}
                className="action-primary"
              >
                Accept request
              </button>
            )}
            {status === "PENDING" && !isOwner && (
              <p role="status">Waiting for the owner to review your request.</p>
            )}
            <div className="secondary-actions">
              <Disclosure
                title={
                  isOwner && status === "PENDING"
                    ? "Reject or cancel request"
                    : "Cancellation options"
                }
              >
                <label className="grid gap-1 text-sm">
                  Cancellation or rejection reason (optional)
                  <textarea
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    maxLength={2000}
                    rows={2}
                    className="rounded-xl border p-2"
                  />
                </label>
                <div className="flex flex-wrap gap-3">
                  {status === "PENDING" && isOwner ? (
                    <>
                      <button
                        disabled={busy}
                        onClick={() => send("reject", { reason })}
                        className={buttonClass}
                      >
                        Reject request
                      </button>
                    </>
                  ) : null}
                  <button
                    disabled={busy}
                    onClick={() => send("cancel", { reason })}
                    className={buttonClass}
                  >
                    Cancel booking
                  </button>
                </div>
              </Disclosure>
            </div>
          </>
        ) : null}
        {status === "CONFIRMED" && isOwner ? (
          <RentalEvidenceForm
            videosEnabled={videosEnabled}
            key={bookingId}
            bookingId={bookingId}
            actorId={currentUserId}
            action="handoff"
            title="Submit owner handoff"
            ownerPreparation
            onSaved={saved}
          />
        ) : null}
        {status === "CONFIRMED" && isBorrower ? (
          <p className="text-sm">
            The owner is preparing your pickup. Their condition photos will
            appear here once submitted.
          </p>
        ) : null}
        <MeetupVerification
          videosEnabled={videosEnabled}
          returnCamera={damagePolicy}
          bookingId={bookingId}
          userId={currentUserId}
          isOwner={isOwner}
          bookingStatus={status}
          physicalStage={physicalStage}
          onState={onMeetup}
          required={meetupRequired}
        />
        {status === "HANDOFF_PENDING" && isBorrower ? (
          <RentalEvidenceForm
            videosEnabled={videosEnabled}
            bookingId={bookingId}
            actorId={currentUserId}
            action="handoff"
            title="Confirm receipt as borrower"
            meetupChallengeId={meetupEnabled ? meetupProof : undefined}
            requirePhysicalReceipt={meetupEnabled}
            onSaved={saved}
          />
        ) : null}
        {status === "HANDOFF_PENDING" && isOwner ? (
          <p data-motion="confirm" className="text-sm">
            Owner handoff saved. Waiting for the borrower to review and confirm
            receipt.
          </p>
        ) : null}
        {physicalStage === "IN_USE" && isBorrower ? (
          <fieldset disabled={automaticMeetup && !evidenceReady}>
            <legend className="sr-only">Borrower return evidence</legend>
            <RentalEvidenceForm
              videosEnabled={videosEnabled}
              bookingId={bookingId}
              actorId={currentUserId}
              action="return"
              title="Submit item return"
              onSaved={saved}
            />
          </fieldset>
        ) : null}
        {status === "RETURN_PENDING" && isOwner && !meetupEnabled ? (
          <button
            disabled={busy}
            onClick={() => send("inspect")}
            className="action-primary"
          >
            Begin return inspection
          </button>
        ) : null}
        {physicalStage === "RETURN_PENDING" && isBorrower ? (
          <p data-motion="confirm" className="text-sm">
            Return evidence saved. Waiting for owner physical receipt
            verification, then separate inspection.
          </p>
        ) : null}
        {!expired && status === "INSPECTION" && isOwner && !inspectionRecorded ? (
          <RentalEvidenceForm
            videosEnabled={videosEnabled}
            bookingId={bookingId}
            actorId={currentUserId}
            damagePolicy={damagePolicy}
            action="inspection"
            title="Save owner inspection decision"
            onSaved={saved}
          />
        ) : null}
        {status === "INSPECTION" && inspectionRecorded ? (
          <p className="text-sm text-caution">
            A condition concern was recorded. Completion is blocked; open a
            dispute for administrative review.
          </p>
        ) : null}
        {!expired && status === "INSPECTION" && isBorrower && !inspectionRecorded ? (
          <p data-motion="replace" className="text-sm">The owner is inspecting your return.</p>
        ) : null}
        {!damagePolicy && ["IN_USE", "RETURN_PENDING", "INSPECTION"].includes(status) &&
        isParticipant &&
        !hasDispute ? (
          disputeOpen ? (
            <form
              data-motion="enter"
              id="booking-dispute"
              tabIndex={-1}
              className="space-y-3 rounded-2xl border border-line p-4"
              onSubmit={async (event) => {
                event.preventDefault();
                if (
                  await send("dispute", {
                    reason: disputeReason,
                    description: disputeDescription,
                  })
                )
                  setDisputeOpen(false);
              }}
            >
              <label className="grid gap-1 text-sm">
                Dispute reason
                <input
                  required
                  maxLength={120}
                  value={disputeReason}
                  onChange={(event) => setDisputeReason(event.target.value)}
                  className="rounded-xl border p-2"
                />
              </label>
              <label className="grid gap-1 text-sm">
                Concern details
                <textarea
                  required
                  maxLength={2000}
                  value={disputeDescription}
                  onChange={(event) =>
                    setDisputeDescription(event.target.value)
                  }
                  rows={3}
                  className="rounded-xl border p-2"
                />
              </label>
              <div className="flex flex-wrap gap-3">
                <button disabled={busy} className={buttonClass}>
                  Submit dispute
                </button>
                <button
                  type="button"
                  onClick={() => setDisputeOpen(false)}
                  className={buttonClass}
                >
                  Close form
                </button>
              </div>
            </form>
          ) : (
            <button
              id="booking-dispute"
              className={buttonClass}
              onClick={() => setDisputeOpen(true)}
            >
              Open dispute
            </button>
          )
        ) : null}
        {!damagePolicy && status === "ADMIN_CLOSED" ? (
          <p className="rounded-xl bg-wash p-4 text-sm">
            This rental was closed by an administrator after reviewing the
            recorded inspection. Participant evidence is preserved. This does
            not represent normal completion, verified-review eligibility, or a
            payment settlement.
          </p>
        ) : null}
        {!damagePolicy && status === "DISPUTED" ? (
          <p className="rounded-xl bg-danger-surface p-4 text-sm text-danger">
            Administrative review is required. Condition evidence is preserved.
            Normal rental completion is blocked.
          </p>
        ) : null}
        {busy ? <p data-motion="progress" role="status">Saving booking…</p> : null}
        {message ? (
          <p data-motion="notice" role="status" className="text-sm text-brand">
            {message}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
      </fieldset>
    </div>
  );
}
