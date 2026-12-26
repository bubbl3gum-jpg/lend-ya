"use client";

import { useHandoffClips } from "./handoff-video";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { formatRentalTime } from "@/lib/booking-time";
import type { DamageStatus } from "@/lib/damage";

const findings = {
  WEAR: "Normal wear and tear",
  EXISTING: "Pre-existing damage",
  INVALID: "Invalid evidence",
  INSUFFICIENT: "Insufficient evidence",
  UNSUPPORTED: "Unsubstantiated claim",
  MINOR: "Minor damage · justified cost",
  ACCESSORY: "Missing accessory · replacement cost",
  REPAIR: "Significant damage · reasonable repair",
  LOSS: "Total loss",
};
const conduct = {
  NONE: "No proven misconduct · 0",
  ACCIDENT: "Accident disclosed honestly · 0",
  MINOR: "Minor negligence · renter −1",
  SIGNIFICANT: "Significant negligence · renter −3",
  SERIOUS: "Serious negligence causing total loss · renter −5",
  FABRICATED: "Renter fabricated evidence · renter −15",
  INTENTIONAL: "Intentional destruction · renter −20",
  FALSE_CLAIM: "Deliberately false claim · owner −15",
  HIDDEN_DAMAGE: "Owner hid prior damage · owner −10",
};
const control = "min-h-11 w-full rounded-xl border border-line bg-surface p-2";
const date = (value: Date) => formatRentalTime(value, "en-US", "second");
const cents = (n: string) => Math.round(Number(n) * 100);
const credits = (n: number) => (n / 100).toFixed(2);

function useSubmission() {
  const router = useRouter(),
    lock = useRef(false);
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  async function send(url: string, body: FormData | object) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(url, {
        method: "POST",
        ...(body instanceof FormData
          ? { body }
          : {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }),
      });
      const data = await response.json();
      if (!response.ok)
        throw Error(data.error || "Refresh and check the latest case details.");
      setMessage("Saved. Updating the case…");
      router.refresh();
    } catch (error) {
      lock.current = false;
      setBusy(false);
      setMessage(
        error instanceof Error
          ? error.message
          : "Refresh to check whether this was saved.",
      );
    }
  }
  return { busy, message, send };
}

function ResponseForm({ id, requested }: { id: number; requested: string }) {
  const { busy, message, send } = useSubmission();
  const clips = useHandoffClips(id,"DAMAGE_RESPONSE");
  const [position, setPosition] = useState("");
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || clips.blocked) return;
        const form = new FormData(e.currentTarget);
        const data = new FormData();
        data.set(
          "payload",
          JSON.stringify({
            position,
            offer: form.get("offer"),
            explanation: form.get("explanation"),
          }),
        );
        clips.append(data);
        for (const file of form.getAll("photos"))
          if (file instanceof File && file.size) data.append("photos", file);
        if (window.confirm("Submit your final response for Admin review?"))
          void send("/api/bookings/" + id + "/damage-response", data);
      }}
    >
      <fieldset disabled={busy} className="grid gap-3">
        <label>
          Your response
          <select
            className={control}
            required
            value={position}
            onChange={(e) => setPosition(e.target.value)}
          >
            <option value="">Choose a response</option>
            <option value="AGREE">Agree with the claim</option>
            <option value="DISAGREE">Disagree with the claim</option>
            <option value="COUNTER">Propose a smaller amount</option>
          </select>
        </label>
        {position === "COUNTER" && (
          <label>
            Proposed credits
            <input
              name="offer"
              required
              className={control}
              type="number"
              min="0"
              max={credits(cents(requested) - 1)}
              step="0.01"
            />
          </label>
        )}
        <label>
          Explain what happened and which photos or videos support your response
          <textarea
            name="explanation"
            required
            maxLength={2000}
            rows={3}
            className={control}
          />
        </label>
        <label>
          Supporting photos (optional) · up to 8, 5 MB each, 20 MB total
          <input
            name="photos"
            type="file"
            multiple
            accept="image/png,image/jpeg,image/webp"
            className={control}
          />
        </label>
        {clips.controls}
        <button disabled={clips.blocked} className="action-primary">Send response to Admin</button>
      </fieldset>
      <p role="status">{message}</p>
    </form>
  );
}

function Decision({
  data,
  revision,
}: {
  data: DamageStatus;
  revision: string;
}) {
  const [finding, setFinding] = useState(""),
    [cost, setCost] = useState(""),
    [behavior, setBehavior] = useState("NONE");
  const [hidden, setHidden] = useState(false),
    [reason, setReason] = useState("");
  const { busy, message, send } = useSubmission();
  const valid = ["MINOR", "ACCESSORY", "REPAIR", "LOSS"].includes(finding);
  const award =
    valid && Number.isFinite(Number(cost))
      ? Math.min(cents(data.deposit), cents(cost))
      : 0;
  const deposit = cents(data.deposit),
    fee = cents(data.fee);
  const summary =
    "Damage " +
    credits(award) +
    " · Refund " +
    credits(deposit - award) +
    " · Owner total " +
    credits(fee + award);
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (
          !window.confirm(
            "Record this final decision? There is no appeal. Payment still requires wallet approval.\n" +
              summary +
              "\n" +
              conduct[behavior as keyof typeof conduct] +
              (hidden ? " · concealment −5" : ""),
          )
        )
          return;
        void send(
          "/api/admin/disputes/" + data.disputeId + "/staging-resolution",
          {
            finding,
            cost: valid ? cost : "0",
            conduct: behavior,
            concealed: hidden,
            reason,
            reviewed: true,
            revision,
          },
        );
      }}
    >
      <fieldset disabled={busy} className="grid gap-3">
        <p>
          Compare the same areas before and after. A missing pickup view,
          silence or disagreement alone cannot establish fault.
        </p>
        <label>
          Damage finding
          <select
            className={control}
            required
            value={finding}
            onChange={(e) => {
              setFinding(e.target.value);
              setCost("");
              setHidden(false);
              setBehavior("NONE");
            }}
          >
            <option value="">Select a finding</option>
            {Object.entries(findings).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {valid && (
          <label>
            Justified cost in credits
            <input
              className={control}
              required
              type="number"
              min="0.01"
              max={data.requested!}
              step="0.01"
              value={cost}
              onChange={(e) => setCost(e.target.value)}
            />
          </label>
        )}
        <label>
          Proven conduct and trust impact
          <select
            className={control}
            value={behavior}
            onChange={(e) => {
              setBehavior(e.target.value);
              setHidden(false);
            }}
          >
            {Object.entries(conduct)
              .filter(
                ([key]) =>
                  ["NONE", "FABRICATED"].includes(key) ||
                  (valid
                    ? !["FALSE_CLAIM", "HIDDEN_DAMAGE"].includes(key) &&
                      (key !== "SERIOUS" || finding === "LOSS")
                    : ["FALSE_CLAIM", "HIDDEN_DAMAGE"].includes(key)),
              )
              .map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
          </select>
        </label>
        {valid && behavior !== "ACCIDENT" && (
          <label>
            <input
              type="checkbox"
              checked={hidden}
              onChange={(e) => setHidden(e.target.checked)}
            />{" "}
            Evidence confirms the renter concealed the damage (additional −5)
          </label>
        )}
        <label>
          Explain the evidence and calculation to both parties. Keep individual
          trust penalties private.
          <textarea
            required
            maxLength={500}
            className={control}
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <div
          className="rounded-xl bg-surface p-3 tabular-nums"
          aria-live="polite"
        >
          <p>
            Deposit {data.deposit} · Rental including late fees {data.fee}{" "}
            credits
          </p>
          <strong>{summary} credits</strong>
          {valid && cents(cost) > deposit && (
            <p>
              Owner absorbs {credits(cents(cost) - deposit)} credits above the
              deposit.
            </p>
          )}
        </div>
        <label>
          <input type="checkbox" required /> I reviewed the condition records
          and both parties’ available evidence.
        </label>
        <button className="action-primary">Confirm final decision</button>
      </fieldset>
      <p role="status">{message}</p>
    </form>
  );
}

export function DamageReview({
  id,
  data,
  renter,
  revision,
  description,
}: {
  id: number;
  data: DamageStatus;
  renter?: boolean;
  revision?: string;
  description?: string;
}) {
  const router = useRouter();
  const admin = revision !== undefined;
  const next = data.finding
    ? null
    : data.disputeId
      ? data.reviewable
        ? data.reviewBy
        : data.respondBy
      : data.inspectBy;
  useEffect(() => {
    if (!next) return;
    const delay = next.getTime() - Date.now();
    if (delay < 0) return;
    const timer = setTimeout(() => router.refresh(), delay + 1000);
    return () => clearTimeout(timer);
  }, [next, router]);
  return (
    <section
      id="damage-review"
      className="space-y-3 rounded-2xl border border-line bg-wash p-4 text-sm"
    >
      <h3 className="text-lg font-semibold">
        {data.finding
          ? "Final damage decision"
          : data.disputeId
            ? "Damage claim"
            : "Return inspection"}
      </h3>
      {data.fast && (
        <p className="font-medium">Developer Mode · Short test deadlines</p>
      )}
      <p>
        Physical return recorded. Billing stopped at receipt.{" "}
        {data.approvedAt
          ? "Payment approved."
          : "Payment awaits Admin approval."}
      </p>
      {!data.disputeId ? (
        <p>
          {data.timedOut
            ? "Inspection time ended without a decision."
            : "Inspect by " +
              date(data.inspectBy) +
              ". If no problem is reported, the bill goes to Admin for approval."}
        </p>
      ) : (
        <>
          <p className="font-semibold">
            Owner requested {data.requested} credits · Deposit {data.deposit}
          </p>
          {description && (
            <p className="whitespace-pre-wrap break-words">{description}</p>
          )}
          <p>
            Claim posted {date(data.deliveredAt!)} · Response due{" "}
            {date(data.respondBy!)}
          </p>
          {data.position ? (
            <div className="rounded-xl bg-surface p-3">
              <strong>
                Renter ·{" "}
                {data.position === "COUNTER"
                  ? "Proposed " + data.offer + " credits"
                  : data.position === "AGREE"
                    ? "Agrees"
                    : "Disagrees"}
              </strong>
              <p>{date(data.repliedAt!)}</p>
              <p className="whitespace-pre-wrap break-words">
                {data.explanation}
              </p>
            </div>
          ) : (
            <p>
              {data.reviewable
                ? "No response by the deadline. This does not establish fault."
                : "Waiting for the renter. Admin will review the evidence even if there is no reply."}
            </p>
          )}
          {data.finding ? (
            <>
              <p>
                {findings[data.finding as keyof typeof findings]} · Justified
                cost {data.cost} credits
              </p>
              <strong>
                Damage {data.award} · Refund{" "}
                {credits(cents(data.deposit) - cents(data.award!))} · Owner
                total {credits(cents(data.fee) + cents(data.award!))} credits
              </strong>
              {admin && (
                <p>
                  {conduct[data.conduct as keyof typeof conduct]}
                  {data.concealed ? " · Additional −5 for concealment" : ""}
                </p>
              )}
              {admin && !data.approvedAt && (
                <a className="action-primary" href="/admin/wallet">
                  Review payment in Wallet
                </a>
              )}
            </>
          ) : data.reviewable ? (
            <>
              <p className="font-semibold">
                {data.overdue
                  ? "Overdue · Admin review needed"
                  : "Admin review target"}{" "}
                · {date(data.reviewBy!)}
              </p>
              {admin && <Decision data={data} revision={revision} />}
            </>
          ) : (
            renter && <ResponseForm id={id} requested={data.requested!} />
          )}
        </>
      )}
      {!data.finding && data.disputeId && (
        <p>
          The deposit remains held. Admin makes the final decision after
          reviewing the evidence. There is no appeal.
        </p>
      )}
      {!data.approvedAt && (
        <button
          type="button"
          className="action-secondary"
          onClick={() => router.refresh()}
        >
          Check for updates
        </button>
      )}
    </section>
  );
}
