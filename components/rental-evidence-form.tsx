"use client";
import { useEffect, useId, useRef, useState } from "react";
import { message, type Locale } from "@/lib/i18n/core";
import { PreparationCamera } from "./preparation-camera";
import { checklistItems, checklistAnswers } from "@/lib/rental-checklist";

type Props = {
  locale?: Locale;
  canDecline?: boolean;
  declineReady?: boolean;
  bookingId: number;
  actorId?: number;
  meetupChallengeId?: string | null;
  requirePhysicalReceipt?: boolean;
  action: "handoff" | "return" | "inspection";
  title: string;
  onSaved: (message: string) => void;
  ownerPreparation?: boolean;
};
export function RentalEvidenceForm({
  locale = "en",
  canDecline = false,
  declineReady = false,
  bookingId,
  action,
  title,
  onSaved,
  ownerPreparation = false,
  actorId,
  meetupChallengeId,
  requirePhysicalReceipt = false,
}: Props) {
  const pickup = action === "handoff" && !ownerPreparation;
  const notesId = useId();
  const [physicalReceipt, setPhysicalReceipt] = useState(false);
  const draftKey = `hustlen:condition-draft:${bookingId}:${action}:${actorId ?? "participant"}`;
  const initialized = useRef(false);
  const [notes, setNotes] = useState("");
  const [serial, setSerial] = useState("");
  const [checklist, setChecklist] = useState<Record<string, string>>({});
  const [confirmed, setConfirmed] = useState(false);
  const [decision, setDecision] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [cameraFiles, setCameraFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    initialized.current = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      try {
        const saved = sessionStorage.getItem(draftKey);
        if (saved) {
          const draft = JSON.parse(saved);
          if (typeof draft.notes === "string") setNotes(draft.notes);
          if (typeof draft.serial === "string") setSerial(draft.serial);
          if (draft.checklist && typeof draft.checklist === "object")
            setChecklist(draft.checklist);
        }
      } catch {}
      initialized.current = true;
    });
    return () => {
      cancelled = true;
    };
  }, [draftKey]);
  useEffect(() => {
    if (initialized.current) {
      try {
        sessionStorage.setItem(
          draftKey,
          JSON.stringify({ notes, serial, checklist }),
        );
      } catch {}
    }
  }, [draftKey, notes, serial, checklist]);
  async function decline() {
    if (!pickup || !canDecline || !declineReady || busy || !window.confirm(message(locale, "pickup.declineConfirm"))) return;
    setError("");
    setBusy(true);
    try {
      const response = await fetch(`/api/bookings/${bookingId}/meetup/decline`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(notes.trim() && { reason: notes.trim() }),
          ...(meetupChallengeId && { challengeId: meetupChallengeId }),
        }),
        signal: AbortSignal.timeout(30_000),
        redirect: "error",
      });
      if (!response.ok || (await response.json()).status !== "CANCELLED") throw new Error();
      try {
        sessionStorage.removeItem(draftKey);
      } catch {}
      onSaved("");
    } catch {
      setError(message(locale, "pickup.declineError"));
      setBusy(false);
    }
  }

  return (
    <form
      className="space-y-4 rounded-2xl border border-line p-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy) return;
        if (ownerPreparation && !cameraFiles.length) {
          setError("Take at least one preparation photo before submitting.");
          return;
        }
        if (
          !window.confirm(
            pickup ? message(locale, "pickup.acceptConfirm") : `${title}? This condition record will be saved permanently.`,
          )
        )
          return;
        setError("");
        setBusy(true);
        try {
          const data = new FormData();
          data.set(
            "payload",
            JSON.stringify({
              conditionNotes: notes,
              ...(requirePhysicalReceipt
                ? { meetupChallengeId, physicalReceipt }
                : {}),
              ...(ownerPreparation ? { serialNumber: serial } : {}),
              checklist,
              conditionConfirmed: confirmed,
              returnConfirmed: action === "return" && confirmed,
              ...(action === "inspection"
                ? { acceptable: decision === "acceptable" }
                : {}),
            }),
          );
          if (ownerPreparation) {
            data.set("cameraPhoto", cameraFiles[0]);
            for (const extra of cameraFiles.slice(1))
              data.append("photos", extra);
          }
          files.forEach((file) => data.append("photos", file));
          const response = await fetch(`/api/bookings/${bookingId}/${action}`, {
            method: "POST",
            body: data,
          });
          const result = await response.json();
          if (!response.ok)
            throw new Error(
              result.error || "Unable to save condition evidence.",
            );
          try {
            sessionStorage.removeItem(draftKey);
          } catch {}
          onSaved(
            result.inspectionAccepted === false
              ? "Inspection concern saved. The booking remains under inspection; open a dispute for administrative review."
              : ownerPreparation
                ? "Owner condition evidence saved. Physical handoff and receipt are not confirmed."
                : message(locale, "pickup.accepted"),
          );
        } catch (error) {
          setError(
            error instanceof Error ? error.message : "Unable to save evidence.",
          );
        } finally {
          setBusy(false);
        }
      }}
    >
      <h3 className="text-lg font-semibold">{title}</h3>
      <p className="text-muted">
        {ownerPreparation
          ? "Photograph the item now, then record its condition for the renter."
          : action === "inspection"
            ? "Compare the item with the saved handoff photos before recording your decision."
            : pickup ? message(locale, "pickup.inspect") : "Review the saved condition photos and record what you see."}
      </p>
      {canDecline && <p className="text-sm">{message(locale, "pickup.declineInfo")}</p>}
      {requirePhysicalReceipt && <p>{message(locale, "pickup.receipt")}</p>}
      <fieldset disabled={busy} className="space-y-3">
        <legend className="sr-only">{message(locale, "pickup.checklist")}</legend>
        {ownerPreparation ? (
          <>
            <PreparationCamera
              files={cameraFiles}
              maxFiles={8 - files.length}
              onChange={setCameraFiles}
            />
            <label className="grid gap-1 text-sm">
              Additional photos from your device (optional)
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                onChange={(event) => {
                  const added = Array.from(event.currentTarget.files ?? []);
                  event.currentTarget.value = "";
                  if (
                    files.length +
                      added.length +
                      Math.max(cameraFiles.length, 1) >
                    8
                  ) {
                    setError(
                      "Use up to eight photos total, including the required camera photo.",
                    );
                    return;
                  }
                  setFiles([...files, ...added]);
                  setError("");
                }}
              />
              <span>
                Include a scratch, an accessory, or another detail. Up to eight
                photos total, including the required camera photo.
              </span>
            </label>
            {files.length > 0 && (
              <ul className="space-y-1 text-sm">
                {files.map((file, index) => (
                  <li key={index}>
                    {file.name}{" "}
                    <button
                      type="button"
                      className="underline"
                      onClick={() =>
                        setFiles(files.filter((_, i) => i !== index))
                      }
                    >
                      Remove attachment {index + 1}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <label className="grid gap-1 text-sm">
            {message(locale, "pickup.photos")}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              onChange={(event) =>
                setFiles(Array.from(event.target.files ?? []))
              }
            />
            <span className="text-muted">
              {message(locale, "pickup.limits")}
            </span>
          </label>
        )}
        {(Object.keys(checklistItems) as (keyof typeof checklistItems)[]).map((key) => (
          <label
            key={key}
            className="grid gap-1 text-sm sm:grid-cols-2 sm:items-center"
          >
            <span>{locale === "en" ? checklistItems[key] : message(locale, `pickup.${key}`)}</span>
            <select
              required
              value={checklist[key] ?? ""}
              onChange={(event) =>
                setChecklist((previous) => ({
                  ...previous,
                  [key]: event.target.value,
                }))
              }
              className="rounded-xl border p-2"
            >
              <option value="">{message(locale, "pickup.select")}</option>
              {checklistAnswers.map((answer) => (
                <option key={answer} value={answer}>
                  {message(locale, `pickup.${answer}`)}
                </option>
              ))}
            </select>
          </label>
        ))}
        <div className="grid gap-1 text-sm">
          <label htmlFor={notesId}>{message(locale, "pickup.notes")}</label>
          <textarea
            id={notesId}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            maxLength={2000}
            rows={3}
            className="rounded-xl border p-2"
            placeholder={message(locale, "pickup.placeholder")}
          />
        </div>
        {ownerPreparation ? (
          <label className="grid gap-1 text-sm">
            Serial number (optional)
            <input
              value={serial}
              onChange={(event) => setSerial(event.target.value)}
              maxLength={120}
              className="rounded-xl border p-2"
            />
          </label>
        ) : null}
        {action === "inspection" ? (
          <label className="grid gap-1 text-sm">
            Inspection decision
            <select
              required
              value={decision}
              onChange={(event) => setDecision(event.target.value)}
              className="rounded-xl border p-2"
            >
              <option value="">Select a decision</option>
              <option value="acceptable">Acceptable — complete rental</option>
              <option value="problem">
                Problem found — keep under inspection
              </option>
            </select>
          </label>
        ) : null}
        {requirePhysicalReceipt && (
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              required
              checked={physicalReceipt}
              onChange={(e) => setPhysicalReceipt(e.target.checked)}
              className="mt-1"
            />
            {message(locale, "pickup.received")}
          </label>
        )}
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            required
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
            className="mt-1"
          />
          <span>
            {action === "return"
              ? "I am returning the item and acknowledge the recorded return condition."
              : action === "inspection"
                ? "I have inspected the returned item and acknowledge this decision and condition record."
                : ownerPreparation
                  ? "I have reviewed the item and acknowledge the recorded condition. This does not confirm physical handoff or receipt."
                  : message(locale, "pickup.ack")}
          </span>
        </label>
      </fieldset>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={
            busy ||
            !confirmed ||
            (ownerPreparation && cameraFiles.length === 0) ||
            (requirePhysicalReceipt &&
              (!meetupChallengeId || !physicalReceipt)) ||
            (action === "inspection" && !decision)
          }
          className={pickup ? "action-primary" : "rounded-xl bg-action px-4 py-2 text-white disabled:opacity-50"}
        >
          {busy ? message(locale, "pickup.saving") : pickup ? message(locale, "pickup.accept") : title}
        </button>
        {pickup && canDecline && (
          <button type="button" className="action-secondary" disabled={busy || !declineReady}
            onClick={decline}>{message(locale, "pickup.decline")}</button>
        )}
      </div>
    </form>
  );
}
