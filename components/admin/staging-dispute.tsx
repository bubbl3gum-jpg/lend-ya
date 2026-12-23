"use client";

import { useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";

const subscribe = () => () => {};
const input = "min-h-11 min-w-0 max-w-full rounded-lg border bg-surface p-2";
const choice = "flex min-h-11 items-center gap-3";

type Props = {
  id: number;
  revision: string;
  owner: string;
  renter: string;
  outcome: "CONTINUE_RETURN" | "RESUME_INSPECTION" | "CLOSE_RETURNED";
};

const outcomes = {
  CONTINUE_RETURN: "The rental will continue. The renter still needs to return the item.",
  RESUME_INSPECTION: "The return will resume. Complete any outstanding handoff before the owner inspects the item.",
  CLOSE_RETURNED: "The returned rental will close as Admin closed. It won’t count as a successful rental.",
};

export function StagingDispute({ id, revision, owner, renter, outcome }: Props) {
  const router = useRouter();
  const ready = useSyncExternalStore(subscribe, () => true, () => false);
  const [action, setAction] = useState<"DISMISS" | "CONFIRM" | null>(null);
  const [subject, setSubject] = useState<"OWNER" | "RENTER" | null>(null);
  const [points, setPoints] = useState("");
  const [reason, setReason] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [preview, setPreview] = useState(false);
  const [status, setStatus] = useState<"ready" | "saving" | "saved" | "stale">("ready");
  const [error, setError] = useState("");
  const sending = useRef(false);
  const deduction = action === "DISMISS" ? 0 : Number(points);

  async function save() {
    if (sending.current || status !== "ready" || !preview) return;
    sending.current = true;
    setStatus("saving");
    setError("");
    try {
      const response = await fetch(`/api/admin/disputes/${id}/staging-resolution`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(30000),
        body: JSON.stringify({ revision, action, subject, deduction, reason: reason.trim(), reviewed }),
      });
      const data = await response.json();
      if (!response.ok) {
        setStatus(response.status === 409 ? "stale" : "ready");
        setError(data.error || "Unable to save this decision.");
        return;
      }
      setStatus("saved");
      router.refresh();
    } catch {
      setStatus("ready");
      setError("Couldn’t confirm the save. Reload to check the case before retrying.");
    } finally {
      sending.current = false;
    }
  }

  if (status === "saved") return <p role="status" data-motion="confirm">Decision saved. Refreshing the case…</p>;
  return (
    <section id="decide-dispute" className="surface mt-6 scroll-mt-24 break-words">
      <p className="kicker">Private staging · Admin</p>
      <h2 className="section-title my-3">Resolve dispute #{id}</h2>
      {preview ? (
        <div className="grid gap-3">
          <div role="status" data-motion="enter" className="context-panel grid gap-3">
            <h3 className="font-semibold">Review your final decision</h3>
            {action === "DISMISS" ? <p>Dismiss this dispute. No trust points will be deducted.</p> : (
              <p>Confirm responsibility and deduct <strong>{deduction} trust {deduction === 1 ? "point" : "points"}</strong> from
                {" "}{subject === "OWNER" ? <>the owner, <bdi>{owner}</bdi></> : <>the renter, <bdi>{renter}</bdi></>}.
                The score cannot drop below zero.</p>
            )}
            <p>{outcomes[outcome]}</p>
            <p>Wallet balances stay unchanged. Any held deposit stays held for separate settlement.</p>
            <p className="font-medium">Explanation shared with both participants</p>
            <p dir="auto" className="whitespace-pre-wrap">{reason.trim()}</p>
          </div>
          {status === "stale" ? (
            <button type="button" className="action-secondary justify-self-start" onClick={() => router.refresh()}>
              Reload dispute
            </button>
          ) : (
            <>
              <p className="text-sm">Saving closes the dispute and records your Admin decision permanently.</p>
              <div className="flex flex-wrap gap-3">
                <button className="action-primary" type="button" data-motion={status === "saving" ? "progress" : undefined} disabled={status === "saving"} onClick={save}>
                  {status === "saving" ? "Saving…" : "Save final decision"}
                </button>
                <button className="action-secondary" type="button" disabled={status === "saving"}
                  onClick={() => { setPreview(false); setError(""); setReviewed(false); }}>
                  Edit decision
                </button>
              </div>
            </>
          )}
        </div>
      ) : (
        <form method="post" onSubmit={event => {
          event.preventDefault();
          if (!reason.trim()) return setError("Enter an explanation for both participants.");
          setError("");
          setPreview(true);
        }}>
          <fieldset className="grid min-w-0 gap-4" disabled={!ready}>
            <legend className="text-sm text-muted">Review the evidence and hear from both participants before deciding.</legend>
            <div className="mt-3">
              <label className={choice}>
                <input type="radio" name="action" value="DISMISS" required checked={action === "DISMISS"}
                  onChange={() => { setAction("DISMISS"); setSubject(null); setPoints(""); }} />
                Dismiss dispute · no deduction
              </label>
              <label className={choice}>
                <input type="radio" name="action" value="CONFIRM" required checked={action === "CONFIRM"}
                  onChange={() => setAction("CONFIRM")} />
                Confirm responsibility · deduct trust points
              </label>
            </div>
            {action === "CONFIRM" && (
              <div data-motion="replace" className="grid min-w-0 gap-4 border-y py-4 sm:grid-cols-2">
                <fieldset className="min-w-0">
                  <legend className="font-medium">Responsible participant</legend>
                  <label className={choice}>
                    <input type="radio" name="subject" value="OWNER" required checked={subject === "OWNER"}
                      onChange={() => setSubject("OWNER")} />
                    <span className="min-w-0">Owner · <bdi>{owner}</bdi></span>
                  </label>
                  <label className={choice}>
                    <input type="radio" name="subject" value="RENTER" required checked={subject === "RENTER"}
                      onChange={() => setSubject("RENTER")} />
                    <span className="min-w-0">Renter · <bdi>{renter}</bdi></span>
                  </label>
                </fieldset>
                <label className="grid content-start gap-2">
                  Trust points to deduct (1–100)
                  <input className={input} name="deduction" type="number" inputMode="numeric" min={1} max={100}
                    step={1} required value={points} onChange={event => setPoints(event.target.value)} />
                </label>
              </div>
            )}
            <label className="grid gap-2">
              Decision explanation
              <span className="text-sm text-muted">Both participants can read this. Leave out private details. Up to 500 characters.</span>
              <textarea className={input} required maxLength={500} name="reason" rows={3} value={reason}
                onChange={event => setReason(event.target.value)} />
            </label>
            <label className={choice}>
              <input required type="checkbox" name="reviewed" checked={reviewed} onChange={event => setReviewed(event.target.checked)} />
              I have reviewed both sides and the available evidence.
            </label>
            <button type="submit" className="action-primary justify-self-start">Review decision</button>
          </fieldset>
        </form>
      )}
      {error && <p className="mt-3 text-danger" role="alert">{error}</p>}
    </section>
  );
}
