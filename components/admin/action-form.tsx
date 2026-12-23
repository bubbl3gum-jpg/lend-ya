"use client";
import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";

const subscribeHydration = () => () => {};
const clientReady = () => true;
const serverNotReady = () => false;
type Option = { value: string; label: string };
export function AdminActionForm({
  endpoint,
  method = "POST",
  title,
  options,
  field = "decision",
  fixed = {},
  dispute = false,
  deletion,
}: {
  endpoint: string;
  method?: "POST" | "PATCH";
  title: string;
  options: Option[];
  field?: string;
  fixed?: Record<string, string | boolean | null>;
  dispute?: boolean;
  deletion?: { kind: "account" | "listing"; id: number; updatedAt: string };
}) {
  const ready = useSyncExternalStore(subscribeHydration, clientReady, serverNotReady);
  const [deleting, setDeleting] = useState(false);
  const phrase = deletion ? `DELETE #${deletion.id}` : "";
  const router = useRouter(),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [error, setError] = useState(false);
  return (
    <section className="mt-6 rounded-2xl border border-amber-200 bg-caution-surface p-5">
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="mt-2 text-sm text-ink">
        {dispute ? "A proposal records the exact finding, outcome and reason for independent review." : "This decision is persisted with your identity, time and required reason."}
        Existing evidence remains intact.
      </p>
      <form
        method="post"
        data-admin-ready={String(ready)}
        aria-busy={!ready || busy}
        className="mt-4 grid min-w-0 gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget),
            selected = String(form.get(field));
          const removal = selected === "DELETE" ? deletion : undefined;
          if (removal && form.get("confirmation") !== phrase) {
            setError(true);
            setMessage(`Type ${phrase} to confirm.`);
            return;
          }
          if (
            !window.confirm(
              removal ? `Permanently delete ${removal.kind} #${removal.id}? You cannot undo this.` :
              `Confirm ${title}: ${selected}? This action will be recorded in the audit log.`,
            )
          )
            return;
          setBusy(true);
          setMessage("");
          setError(false);
          try {
            const body: Record<string, unknown> = removal ? {
              action: "DELETE", confirmation: form.get("confirmation"),
              expectedUpdatedAt: removal.updatedAt, reason: String(form.get("reason")),
            } : {
              ...fixed,
              [field]: field === "restricted" ? selected === "true" : selected,
              reason: String(form.get("reason")),
            };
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
            onChange={event => {
              setDeleting(event.currentTarget.value === "DELETE");
              setMessage("");
            }}
            required
            disabled={busy}
            className="min-w-0 max-w-full rounded-lg border bg-surface p-2"
          >
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
            {deletion && <option value="DELETE">Delete {deletion.kind}</option>}
          </select>
        </label>
        {deleting && deletion && (
          <div className="grid gap-3 border-l-2 border-danger pl-3 text-sm">
            <p className="font-semibold text-danger">Permanent deletion · This cannot be undone.</p>
            <p>{deletion.kind === "account"
              ? "This signs the member out, removes their name, email and private phone from the account, and removes all their listings. They lose access to their wallet. Signup photos follow the existing retention policy."
              : "This removes the listing from the marketplace and the owner’s dashboard."}
              {" "}Rental history, evidence and audit records are retained. Resolve active bookings, bills and cases first.
            </p>
            <label className="grid gap-1">Type {phrase} to confirm
              <input name="confirmation" required autoComplete="off" spellCheck={false}
                className="min-w-0 rounded-lg border border-line bg-surface p-2" />
            </label>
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
          disabled={!ready || busy}
          className="justify-self-start rounded-lg bg-action px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
        >
          {busy ? "Saving…" : deleting && deletion ? `Delete ${deletion.kind}` : dispute ? "Create decision revision" : "Confirm decision"}
        </button>
        </fieldset>
      </form>
      {message ? (
        <p
          role={error ? "alert" : "status"}
          className={`mt-3 break-words text-sm ${error ? "text-danger" : "text-brand"}`}
        >
          {message}
        </p>
      ) : null}
    </section>
  );
}
