"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { formatCredits } from "@/lib/wallet/types";

type Member = { id: number; name: string; email: string };
type Grant = { userId: number; amount: string; reason: string; requestId: string };
type Step =
  | { stage: "edit"; error?: string }
  | { stage: "review" | "pending" | "retry"; grant: Grant }
  | { stage: "done"; amount: string; replayed: boolean };

export function WalletGrant({ member }: { member: Member }) {
  const router = useRouter();
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [step, setStep] = useState<Step>({ stage: "edit" });
  const sending = useRef(false);

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = amount.trim();
    if (!/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(value) || !/[1-9]/.test(value)) {
      setStep({ stage: "edit", error: "Enter 0.01 to 9999999999.99 credits, using up to two decimal places and no commas." });
      return;
    }
    if (!reason.trim()) {
      setStep({ stage: "edit", error: "Enter a reason for this grant." });
      return;
    }
    setStep({
      stage: "review",
      grant: { userId: member.id, amount: value, reason: reason.trim(), requestId: crypto.randomUUID() },
    });
  }

  async function confirm() {
    if (sending.current || (step.stage !== "review" && step.stage !== "retry")) return;
    const { grant } = step;
    sending.current = true;
    setStep({ stage: "pending", grant });
    try {
      const response = await fetch("/api/admin/wallet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(grant),
        signal: AbortSignal.timeout(30000),
      });
      const result = await response.json();
      if (response.status >= 400 && response.status < 500 && typeof result?.error === "string") {
        setStep({ stage: "edit", error: result.error });
        return;
      }
      if (!response.ok || !result?.id || typeof result.replayed !== "boolean") {
        throw new Error("Unconfirmed grant");
      }
      setStep({ stage: "done", amount: grant.amount, replayed: result.replayed });
      setAmount("");
      setReason("");
      router.refresh();
    } catch {
      // A lost response may follow a committed grant. Keep the same payload and ID.
      setStep({ stage: "retry", grant });
    } finally {
      sending.current = false;
    }
  }

  if (step.stage === "done") {
    return (
      <div className="task-stack">
        <div role="status" data-motion={step.replayed ? "notice" : "confirm"}>
          <h2 className="section-title mb-2">Grant confirmed</h2>
          <p>{member.name} received {formatCredits(step.amount)} credits.</p>
          {step.replayed && <p className="text-sm text-muted">This grant was already recorded. No extra credits were added.</p>}
        </div>
        <button type="button" className="action-secondary justify-self-start" onClick={() => setStep({ stage: "edit" })}>
          New grant
        </button>
      </div>
    );
  }

  if (step.stage === "edit") {
    return (
      <form className="task-stack" method="post" onSubmit={review}>
        <h2 className="section-title">Grant credits</h2>
        <label className="grid gap-1 font-medium">
          Amount (credits)
          <input
            name="amount"
            inputMode="decimal"
            autoComplete="off"
            required
            placeholder="0.00"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            className="min-w-0 rounded-xl border border-line p-3 text-xl tabular-nums"
          />
        </label>
        <div>
          <label htmlFor="wallet-reason" className="font-medium">Reason</label>
          <textarea
            id="wallet-reason"
            name="reason"
            rows={2}
            required
            maxLength={300}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            aria-describedby="wallet-reason-hint"
            className="mt-1 block w-full rounded-xl border border-line p-3"
          />
          <p id="wallet-reason-hint" className="mt-1 text-sm text-muted">Recorded in the Admin history. Keep personal details out.</p>
        </div>
        {step.error && <p role="alert" className="text-danger">{step.error}</p>}
        <button className="action-primary justify-self-start">Review grant</button>
      </form>
    );
  }

  const busy = step.stage === "pending";
  return (
    <div className="task-stack">
      <div aria-live="polite" data-motion="replace">
        <h2 className="section-title mb-2">Review grant</h2>
        <p>Add <strong>{formatCredits(step.grant.amount)} credits</strong> to <strong>{member.name}</strong> (#{member.id}).</p>
        <p className="text-sm text-muted">{member.email}</p>
      </div>
      <div className="border-t border-line pt-3">
        <p className="text-sm text-muted">Reason</p>
        <p className="whitespace-pre-wrap">{step.grant.reason}</p>
      </div>
      {step.stage === "retry" && (
        <p role="alert" className="text-caution">
          We couldn’t confirm the grant. Retry this request to check it safely without adding credits twice.
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        {step.stage !== "retry" && (
          <button type="button" className="action-secondary" disabled={busy} onClick={() => setStep({ stage: "edit" })}>
            Edit
          </button>
        )}
        <button
          type="button"
          className="action-primary"
          data-motion={busy ? "progress" : undefined}
          disabled={busy}
          onKeyDown={(event) => {
            if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
          }}
          onClick={(event) => {
            // A second click on Review must never confirm a newly rendered button.
            if (event.detail <= 1) void confirm();
          }}
        >
          {busy ? "Confirming…" : step.stage === "retry" ? "Retry this grant" : "Confirm grant"}
        </button>
      </div>
    </div>
  );
}
