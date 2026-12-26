"use client";
import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";

const subscribeHydration = () => () => {};
const clientReady = () => true;
const serverNotReady = () => false;
type Option = {
  value: string;
  label: string;
  warning?: string;
  confirmation?: string;
  extra?: Record<string, string>;
};
export function AdminActionForm({
  endpoint,
  method = "POST",
  title,
  options,
  field = "decision",
  fixed = {},
  dispute = false,
  allowEscalation = false,
}: {
  endpoint: string;
  method?: "POST" | "PATCH";
  title: string;
  options: Option[];
  field?: string;
  fixed?: Record<string, string | boolean | null>;
  dispute?: boolean;
  allowEscalation?: boolean;
}) {
  const ready = useSyncExternalStore(subscribeHydration, clientReady, serverNotReady);
  const router = useRouter(),
    [selection, setSelection] = useState(options[0]?.value),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [error, setError] = useState(false);
  const warning = options.find((option) => option.value === selection)?.warning;
  return (
    <section className="mt-6 rounded-2xl border border-amber-200 bg-caution-surface p-5">
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="mt-2 text-sm text-ink">
        {dispute ? "A proposal records the exact finding, outcome and reason for independent review." : "This decision is persisted with your identity, time and required reason."}
        {" "}Existing evidence remains intact.
      </p>
      <form
        method="post"
        data-admin-ready={String(ready)}
        aria-busy={!ready || busy}
        className="mt-4 grid min-w-0 gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget),
            selected = String(form.get(field)),
            option = options.find((entry) => entry.value === selected);
          if (!selected || !option || busy || !ready) return;
          const escalate = allowEscalation && (selected === "UPHOLD" || selected === "REMOVE") && form.has("escalate");
          if (
            !window.confirm(
              (option.confirmation ?? `Confirm ${title}: ${selected}? This action will be recorded in the audit log.`) +
              (escalate ? " Also escalate for immediate account review?" : ""),
            )
          )
            return;
          setBusy(true);
          setMessage("");
          setError(false);
          try {
            const body: Record<string, unknown> = {
              ...fixed,
              ...option.extra,
              [field]: field === "restricted" ? selected === "true" : selected,
              reason: String(form.get("reason")),
            };
            if (escalate) body.escalate = true;
            if (dispute) {
              body.outcome = String(form.get("outcome"));
              body.adminNotes = String(form.get("adminNotes"));
            }
            const response = await fetch(endpoint, {
                method,
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
              }),
              data = await response.json();
            if (!response.ok)
              throw new Error(data.error || "Administrative action failed.");
            setMessage(dispute ? "Proposal recorded. Both founders must explicitly review this revision." : "Decision saved and audit record created.");
            router.refresh();
          } catch (err) {
            setError(true);
            setMessage(
              err instanceof Error
                ? err.message
                : "Administrative action failed.",
            );
          } finally {
            setBusy(false);
          }
        }}
      >
        <fieldset disabled={!ready || busy} className="contents" aria-label={title}>
        <label className="grid gap-1 text-sm">
          Decision
          <select
            name={field}
            onChange={(event) => setSelection(event.target.value)}
            required
            disabled={busy}
            className="min-w-0 max-w-full rounded-lg border bg-surface p-2"
          >
            {options.map((o) => (
              <option key={o.value} value={o.value} disabled={!o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        {warning && <p role="status" className="text-sm font-medium">{warning}</p>}
        {allowEscalation && (selection === "UPHOLD" || selection === "REMOVE") && (
          <div className="grid gap-3 text-sm">
            <p>
              Overlapping reports count as one confirmed incident. The first triggers a formal warning, the second a final warning,
              the third a seven-day publishing pause and the fourth or later an account suspension review.
            </p>
            <label key={selection} className="flex items-center gap-3 font-medium">
              <input type="checkbox" name="escalate" className="size-5" />
              Escalate for immediate account review
            </label>
            <p>Use this for serious violations. An administrator decides separately whether to suspend the account.</p>
          </div>
        )}
        {dispute ? (
          <>
            <label className="grid gap-1 text-sm">
              Booking consequence
              <select
                name="outcome"
                required
                className="min-w-0 max-w-full rounded-lg border bg-surface p-2"
              >
                <option value="CONTINUE_RETURN">
                  Await return · no return record exists
                </option>
                <option value="RESUME_INSPECTION">
                  Resume owner inspection · not yet inspected
                </option>
                <option value="CLOSE_RETURNED">
                  Close returned rental · owner inspection required
                </option>
              </select>
            </label>
            <p className="text-sm">
              Administrative closure is separate from normal completion and does
              not enable reviews or move funds. Missing return or inspection
              evidence cannot be fabricated.
            </p>
            <label className="grid gap-1 text-sm">
              Confidential internal notes
              <textarea
                name="adminNotes"
                maxLength={2000}
                className="min-w-0 rounded-lg border bg-surface p-2"
              />
            </label>
          </>
        ) : null}
        <label className="grid gap-1 text-sm">
          {dispute
            ? "Participant-visible decision explanation"
            : "Required administrative reason"}
          <textarea
            name="reason"
            required
            minLength={1}
            maxLength={2000}
            className="min-w-0 rounded-lg border bg-surface p-2"
          />
        </label>
        <button
          data-motion={busy ? "progress" : undefined}
          disabled={!ready || busy}
          className="justify-self-start rounded-lg bg-action px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
        >
          {busy ? "Saving…" : dispute ? "Create decision revision" : "Confirm decision"}
        </button>
        </fieldset>
      </form>
      {message ? (
        <p
          role={error ? "alert" : "status"}
          data-motion={error ? undefined : "confirm"}
          className={`mt-3 break-words text-sm ${error ? "text-danger" : "text-brand"}`}
        >
          {message}
        </p>
      ) : null}
    </section>
  );
}
