"use client";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

export function TheftAction({
  booking,
  revision,
  choices,
}: {
  booking: number;
  revision: number;
  choices: Record<string, string>;
}) {
  const router = useRouter();
  const pending = useRef(false);
  const [action, setAction] = useState(
    Object.keys(choices).length === 1 ? Object.keys(choices)[0] : "",
  );
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const reporting = action === "REPORT";
  const field = "rounded-xl border border-line bg-surface p-3 w-full";
  if (saved) return <p role="status">Saved. Updating the case…</p>;
  return (
    <form
      className="grid min-w-0 gap-3 text-sm"
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending.current) return;
        const data = new FormData(event.currentTarget);
        pending.current = true;
        setBusy(true);
        setError("");
        try {
          const payload = JSON.stringify({
            action,
            booking,
            revision,
            note: data.get("note"),
            contact: data.get("contact") ?? "",
            confirmed: data.has("confirm"),
          });
          const files = data
            .getAll("photos")
            .filter((f): f is File => f instanceof File && !!f.name);
          if (files.length > 3 || files.some((f) => f.size > 5242880))
            throw new Error("Choose up to three photos of at most 5 MB each.");
          const form = new FormData();
          form.set("payload", payload);
          files.forEach((f) => form.append("photos", f));
          const result = await fetch("/api/theft-reports", {
            method: "POST",
            ...(files.length
              ? { body: form }
              : {
                  headers: { "Content-Type": "application/json" },
                  body: payload,
                }),
          });
          const response = await result.json();
          if (!result.ok || !response.saved)
            throw new Error(response.error || "Unable to save.");
          setSaved(true);
          router.refresh();
        } catch (e) {
          pending.current = false;
          setBusy(false);
          setError(
            e instanceof Error
              ? e.message
              : "Check your connection and try again.",
          );
        }
      }}
    >
      {Object.keys(choices).length > 1 && (
        <label className="grid gap-1">
          Review action
          <select
            className={field}
            required
            value={action}
            onChange={(e) => setAction(e.target.value)}
          >
            <option value="">Choose an action</option>
            {Object.entries(choices).map(([key, text]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
          </select>
        </label>
      )}
      {reporting && (
        <p>
          Use this if you have specific reasons to suspect theft. A delay alone
          can be reported through meetup help. Admin will review the booking
          records. Filing this report does not penalize the renter or file a
          police report.
        </p>
      )}
      <label className="grid gap-1">
        {reporting
          ? "What happened? Include dates and evidence Admin should check."
          : action === "RESPOND"
            ? "Tell Admin what happened and how you plan to return the item."
            : action === "UPDATE"
              ? "Add information for Admin"
              : "Private reason and evidence reviewed"}
        <textarea
          className={field}
          required
          rows={3}
          maxLength={2000}
          name="note"
        />
      </label>
      {reporting && (
        <label className="grid gap-1">
          How have you tried to reach the renter? If you haven’t, explain why.
          <textarea
            className={field}
            rows={2}
            name="contact"
            required
            maxLength={1000}
          />
        </label>
      )}
      {["REPORT", "UPDATE", "RESPOND"].includes(action) && (
        <label className="grid gap-2">
          Evidence photos (optional)
          <input
            name="photos"
            className="w-full min-w-0"
            type="file"
            multiple
            accept="image/jpeg,image/webp,image/png"
          />
          <span className="text-muted">
            Up to 3 photos per submission, 5 MB each, 8 per person per case.
            Only you and authorized Admins can view them. Leave out IDs and
            contact details.
          </span>
        </label>
      )}
      {(reporting || action === "PAUSE") && (
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1" name="confirm" required />
          {reporting
            ? "I confirm this report is accurate to the best of my knowledge."
            : "I reviewed the evidence and found credible grounds to temporarily block new borrowing, including acceptance of pending requests."}
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      <button
        className="action-primary justify-self-start"
        disabled={!action || busy}
      >
        {busy ? "Saving…" : choices[action] || "Save decision"}
      </button>
    </form>
  );
}
