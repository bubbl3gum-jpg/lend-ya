"use client";
import Link from "next/link";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

const reasons = {
  SAFETY: "Safety concern",
  SCAM: "Scam or fraud",
  HARASSMENT: "Harassment",
  IMPERSONATION: "Impersonation",
  OTHER: "Other concern",
};
const confirmations: Record<string, string> = {
  UPHOLD:
    "I reviewed the evidence and confirm this violation. Send a formal warning to the reported member.",
  FABRICATION:
    "I found clear evidence that the reporter deliberately fabricated this report. Send a formal warning. Missing evidence or an honest mistake is insufficient.",
};
export function ReportForm({
  source = "MEMBER",
  id,
  version = 0,
  options,
}: {
  source?: string;
  id: number;
  version?: number;
  options?: Record<string, string>;
}) {
  const [action, choose] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [saved, setSaved] = useState(false);
  const lock = useRef(false),
    router = useRouter();
  const confirmation = options
    ? confirmations[action]
    : "I confirm these details are accurate to the best of my knowledge.";
  const field = "rounded-xl border border-line bg-surface p-3 w-full min-w-0";
  if (saved)
    return (
      <p role="status">
        {options ? "Decision recorded." : "Report submitted for review."}{" "}
        {!options && (
          <Link className="underline" href="/reports">
            View My reports
          </Link>
        )}
      </p>
    );
  return (
    <form
      className="grid gap-3 text-sm min-w-0 pt-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (lock.current) return;
        const data = new FormData(e.currentTarget);
        lock.current = true;
        setBusy(true);
        setError("");
        try {
          const response = await fetch("/api/reports", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              source,
              ref: id,
              version,
              action,
              reason: data.get("reason"),
              confirmed: data.has("confirm"),
            }),
          });
          const result = await response.json();
          if (!response.ok || !result.saved) {
            setError(result.error || "Check the report and try again.");
            return;
          }
          setSaved(true);
          router.refresh();
        } catch {
          setError(
            "Unable to confirm submission. Check your reports before trying again.",
          );
        } finally {
          lock.current = false;
          setBusy(false);
        }
      }}
    >
      {!options && (
        <p>
          For a specific message or listing, use Report there. For suspected
          theft, use the rental booking. If you are in immediate danger, contact
          local emergency services.
        </p>
      )}
      <label className="grid gap-1">
        {options ? "Review action" : "Reason for reporting"}
        <select
          required
          className={field}
          value={action}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">Choose an option</option>
          {Object.entries(options ?? reasons).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-1">
        {options
          ? "Private reason and evidence reviewed"
          : "What happened? Include dates or booking references. Leave out private contact details."}
        <textarea
          className={field}
          name="reason"
          maxLength={2000}
          required
          rows={3}
        />
      </label>
      {confirmation && (
        <label key={action} className="flex items-start gap-2">
          <input className="mt-1" type="checkbox" name="confirm" required />
          {confirmation}
        </label>
      )}
      {error && (
        <p role="alert">
          {error}{" "}
          {!options && (
            <Link href="/reports" className="underline">
              My reports
            </Link>
          )}
        </p>
      )}
      <button
        className="action-primary justify-self-start"
        disabled={busy || !action}
      >
        {busy ? "Saving…" : options ? "Confirm action" : "Send report"}
      </button>
    </form>
  );
}
