"use client";
import { useHandoffClips } from "./handoff-video";
import { useEffect, useId, useRef, useState } from "react";
import { PreparationCamera } from "./preparation-camera";
import { checklistItems, checklistAnswers } from "@/lib/rental-checklist";

type Props = {
  videosEnabled?: boolean;
  bookingId: number;
  actorId?: number;
  meetupChallengeId?: string | null;
  requirePhysicalReceipt?: boolean;
  action: "handoff" | "return" | "inspection";
  title: string;
  onSaved: (message: string) => void;
  damagePolicy?: boolean;
  ownerPreparation?: boolean;
};
export function RentalEvidenceForm({
  videosEnabled = false,
  bookingId,
  action,
  title,
  onSaved,
  damagePolicy = false,
  ownerPreparation = false,
  actorId,
  meetupChallengeId,
  requirePhysicalReceipt = false,
}: Props) {
  const clips = useHandoffClips(bookingId,
    action === "inspection" ? "INSPECTION_OWNER" : action === "return" ? "RETURN_BORROWER" :
      ownerPreparation ? "HANDOFF_OWNER" : "HANDOFF_BORROWER", videosEnabled);
  const notesId = useId();
  const [physicalReceipt, setPhysicalReceipt] = useState(false);
  const draftKey = `hustlen:condition-draft:${bookingId}:${action}:${actorId ?? "participant"}`;
  const initialized = useRef(false);
  const [notes, setNotes] = useState("");
  const [serial, setSerial] = useState("");
  const [checklist, setChecklist] = useState<Record<string, string>>({});
  const [confirmed, setConfirmed] = useState(false);
  const [requested,setRequested] = useState("");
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
  return (
    <form
      className="space-y-4 rounded-2xl border border-line p-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || clips.blocked) return;
        if (ownerPreparation && !cameraFiles.length) {
          setError("Take at least one preparation photo before submitting.");
          return;
        }
        if (
          !window.confirm(
            `${title}? This condition record will be saved permanently.`,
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
              ...(damagePolicy && decision==="problem" ? {damageRequested:requested} : {}),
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
          clips.append(data);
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
            result.status==="DISPUTED" ? "Damage claim sent. The deposit stays held for Admin review." : result.inspectionAccepted === false
              ? "Inspection concern saved. The booking remains under inspection; open a dispute for administrative review."
              : ownerPreparation
                ? "Owner condition evidence saved. Physical handoff and receipt are not confirmed."
                : "Condition evidence and confirmation saved.",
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
      <h3 data-motion="replace" className="text-lg font-semibold">{title}</h3>
      <p className="text-muted">
        {ownerPreparation
          ? "Photograph the item now, then record its condition for the renter."
          : action === "inspection"
            ? "Compare the item with the saved handoff photos before recording your decision."
            : "Review the saved condition photos and record what you see."}
      </p>
      {requirePhysicalReceipt && (
        <>
          <p>
            Verify the pickup QR first. Your own checklist and acknowledgement
            are still required.
          </p>
          <label className="flex gap-2">
            <input
              type="checkbox"
              checked={physicalReceipt}
              onChange={(e) => setPhysicalReceipt(e.target.checked)}
            />
            I have physically received the equipment after inspecting it.
          </label>
        </>
      )}
      <fieldset disabled={busy} className="space-y-3">
        <legend className="sr-only">Condition checklist</legend>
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
                  <li key={index} data-motion="replace">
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
            Condition photos (optional)
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              onChange={(event) =>
                setFiles(Array.from(event.target.files ?? []))
              }
            />
            <span className="text-muted">
              Up to 8 still photos, 5 MB each, 20 MB total. JPEG, PNG or WebP;
              maximum 4096 × 4096 pixels.
            </span>
          </label>
        )}
        {clips.controls}
        {Object.entries(checklistItems).map(([key, label]) => (
          <label
            key={key}
            className="grid gap-1 text-sm sm:grid-cols-2 sm:items-center"
          >
            <span>{label}</span>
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
              <option value="">Select an answer</option>
              {checklistAnswers.map((answer) => (
                <option key={answer} value={answer}>
                  {answer.replaceAll("_", " ")}
                </option>
              ))}
            </select>
          </label>
        ))}
        <div className="grid gap-1 text-sm">
          <label htmlFor={notesId}>Condition notes</label>
          <textarea
            id={notesId}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            maxLength={2000}
            rows={3}
            className="rounded-xl border p-2"
            placeholder="Describe visible damage, missing accessories or anything that could not be checked."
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
              <option value="acceptable">{damagePolicy ? "Acceptable — send to Admin for payment" : "Acceptable — complete rental"}</option>
              <option value="problem">
                {damagePolicy ? "Problem found — open a damage claim" : "Problem found — keep under inspection"}
              </option>
            </select>
          </label>
        ) : null}
        {damagePolicy && decision==="problem" && (
          <div className="grid gap-3 rounded-xl bg-wash p-4 text-sm">
            <p>Use the condition notes above to describe the damage and identify the pickup and return photos that show what changed. Include repair or replacement evidence. Missing coverage may mean no deduction.</p>
            <label className="grid gap-1">Estimated cost in credits
              <input type="number" inputMode="decimal" min="0.01" max="9999999999.99" step="0.01" required className="rounded-xl border p-2"
                value={requested} onChange={e=>setRequested(e.target.value)}/>
            </label>
            <p>The renter can respond. Admin decides the final amount, capped at the held deposit. You cover any excess.</p>
          </div>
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
                  : "I have reviewed the item and acknowledge the recorded condition and handoff."}
          </span>
        </label>
      </fieldset>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <button
        data-motion={busy ? "progress" : undefined}
        disabled={
          busy || clips.blocked ||
          !confirmed ||
          (ownerPreparation && cameraFiles.length === 0) ||
          (requirePhysicalReceipt &&
            (!meetupChallengeId || !physicalReceipt)) ||
          (damagePolicy && decision==="problem" && (!notes.trim() || !requested)) ||
          (action === "inspection" && !decision)
        }
        className="rounded-xl bg-action px-4 py-2 text-white disabled:opacity-50"
      >
        {busy ? "Saving evidence…" : damagePolicy && decision==="problem" ? "Submit inspection and damage claim" : title}
      </button>
    </form>
  );
}
