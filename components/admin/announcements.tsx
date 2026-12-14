"use client";
import { useRef, useState } from "react";
import Link from "next/link";
import { formatRentalTime, taipeiInputInstant } from "@/lib/booking-time";
type Row = {
  id: string;
  title: string;
  body: string;
  state: string;
  audience: string;
  displayState: string;
  version: number;
  createdAt: string;
  startsAt: string | null;
  expiresAt: string | null;
};
type Event = {
  id: string;
  actorId: number;
  action: string;
  previousVersion: number;
  resultingVersion: number;
  createdAt: string;
};
const box =
  "w-full rounded-lg border border-line bg-surface p-3 focus-visible:outline-2 focus-visible:outline-emerald-600";
const button =
  "rounded-lg bg-action px-4 py-2 text-white disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600";
export function AnnouncementWorkspace({
  rows: initial,
  mode,
}: {
  rows: Row[];
  mode: "development" | "staging" | "read-only";
}) {
  const candidate = mode === "development";
  const staging = mode === "staging";
  const editable = mode !== "read-only";
  const historyRequest = useRef(0);
  const editor = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState(initial),
    [selected, setSelected] = useState<Row | null>(null),
    [title, setTitle] = useState(""),
    [body, setBody] = useState(""),
    [start, setStart] = useState(""),
    [end, setEnd] = useState(""),
    [durationDays, setDurationDays] = useState(7),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [history, setHistory] = useState<Event[]>([]),
    [historyMessage, setHistoryMessage] = useState(""),
    [refreshRequired, setRefreshRequired] = useState(false),
    [filter, setFilter] = useState("ALL"),
    [preview, setPreview] = useState(false);
  // Reuse the exact request only after a transport failure; edits/action changes receive new keys.
  const [retry, setRetry] = useState<{
    signature: string;
    requestId: string;
  } | null>(null);
  const changed =
    title !== (selected?.title ?? "") || body !== (selected?.body ?? "");
  const memberNotice = staging && selected?.audience === "STAGING_MEMBERS";
  const filtered = rows.filter(
    (row) => filter === "ALL" || row.displayState === filter,
  );
  async function select(row: Row | null, saved = false) {
    if (!saved && changed && !window.confirm("Discard your unsaved changes?"))
      return;
    const request = ++historyRequest.current;
    setSelected(row);
    setTitle(row?.title ?? "");
    setBody(row?.body ?? "");
    setPreview(false);
    setStart("");
    setEnd("");
    if (!saved) setDurationDays(7);
    setMessage("");
    setHistory([]);
    setHistoryMessage(row ? "Loading history…" : "");
    setRetry(null);
    if (!saved && editable && (!row || row.state === "DRAFT"))
      requestAnimationFrame(() => editor.current?.focus());
    if (row) {
      try {
        const r = await fetch("/api/admin/announcements?history=" + row.id, {
          cache: "no-store",
        });
        const j = await r.json();
        if (request !== historyRequest.current) return;
        if (!r.ok || !Array.isArray(j.events)) throw Error();
        setHistory(j.events);
        setHistoryMessage(j.events.length ? "" : "No changes recorded.");
      } catch {
        if (request === historyRequest.current)
          setHistoryMessage(
            "Couldn’t load history. Select this notice again to retry.",
          );
      }
    }
  }
  async function command(action: string) {
    if (busy || refreshRequired) return;
    if (staging && action === "PUBLISH") {
      if (selected?.state !== "DRAFT" || changed) return;
      const duration = durationDays === 1 ? "1 day" : `${durationDays} days`;
      if (
        !window.confirm(
          `Publish this announcement to all signed-in staging members for ${duration}? It will appear in the app only. No email will be sent.`,
        )
      ) return;
    }
    const base = {
      action,
      ...(action === "CREATE"
        ? {}
        : { id: selected?.id, version: selected?.version }),
      ...(["CREATE", "EDIT"].includes(action) ? { title, body } : {}),
      ...(action === "PUBLISH"
        ? staging
          ? { audience: "STAGING_MEMBERS", durationDays }
          : {
              startsAt: taipeiInputInstant(start),
              expiresAt: taipeiInputInstant(end),
            }
        : {}),
    };
    const signature = JSON.stringify(base),
      requestId =
        retry?.signature === signature ? retry.requestId : crypto.randomUUID();
    setRetry({ signature, requestId });
    setBusy(true);
    setMessage("");
    let saved = false;
    try {
      const r = await fetch("/api/admin/announcements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...base, requestId }),
      });
      const j = await r.json();
      if (!r.ok) {
        if (r.status < 500) setRetry(null);
        throw Error(j.error ?? "Request failed.");
      }
      saved = true;
      const refreshed = await fetch("/api/admin/announcements", {
        cache: "no-store",
      });
      if (!refreshed.ok) throw Error();
      const data = await refreshed.json();
      const row = data.announcements.find((x: Row) => x.id === j.id);
      if (!row) throw Error();
      setRows(data.announcements);
      setFilter("ALL");
      await select(row, true);
      if (candidate) {
        setMessage(`Recorded version ${j.version}. No notifications sent.`);
      } else if (action === "PUBLISH") {
        setMessage("Published to members. No email was sent.");
      } else if (action === "WITHDRAW") {
        setMessage("Notice withdrawn. Open pages will update on reload.");
      } else if (action === "ARCHIVE") {
        setMessage("Draft archived.");
      } else {
        setMessage("Draft saved. Only Admins can see it.");
      }
    } catch (e) {
      if (saved) {
        setRefreshRequired(true);
        setMessage("Saved. Reload the page to see the updated directory.");
      } else {
        setMessage(
          e instanceof TypeError || e instanceof SyntaxError
            ? "We couldn’t confirm the save. Retry without changing the text."
            : (e as Error).message,
        );
      }
    } finally {
      setBusy(false);
    }
  }
  const locked = busy || refreshRequired;
  return (
    <div className="space-y-6">
      <header>
        <p className="text-sm font-semibold uppercase tracking-wider text-brand">
          Community
        </p>
        <h1 className="text-3xl font-semibold">Announcements</h1>
        <p className="mt-2 text-muted">
          {staging
            ? "Save a private draft first. Publish it when you’re ready to share it with all signed-in staging members."
            : "Review notices and their change history."}
        </p>
      </header>
      {mode !== "staging" && (
        <aside className="rounded-xl border border-amber-300 bg-caution-surface p-4">
          <strong>
            {candidate
              ? "Owned-development informational candidate"
              : "Read-only inventory"}
          </strong>
          <p>
            {candidate
              ? "Only approved test Admins can see published test notices. No email, SMS or push notifications."
              : "Select a notice to read it. Editing and publishing are unavailable here."}
          </p>
          {candidate ? (
            <Link className="underline" href="/dev/announcements">
              Open test audience demonstration
            </Link>
          ) : null}
        </aside>
      )}
      <div className="grid min-w-0 gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <section
          aria-label="Announcement directory"
          className="min-w-0 space-y-4 rounded-xl border bg-surface p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xl font-semibold">Notice directory</h2>
            {editable ? (
              <button
                className={button}
                disabled={locked}
                onClick={() => select(null)}
              >
                New announcement
              </button>
            ) : null}
          </div>
          <label className="block">
            Filter by status
            <select
              className={box}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              {(staging
                ? ["ALL", "DRAFT", "ACTIVE", "EXPIRED", "ARCHIVED"]
                : ["ALL", "DRAFT", "SCHEDULED", "ACTIVE", "EXPIRED", "ARCHIVED"]
              ).map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          {!filtered.length ? (
            <p className="text-muted">
              {rows.length
                ? "No notices match this filter."
                : "No announcements yet."}
            </p>
          ) : (
            filtered.map((r) => (
              <button
                key={r.id}
                disabled={locked}
                onClick={() => select(r)}
                aria-pressed={selected?.id === r.id}
                className="block w-full min-w-0 rounded-lg border p-4 text-left hover:bg-canvas aria-pressed:border-brand aria-pressed:bg-canvas focus-visible:outline-2 focus-visible:outline-emerald-600"
              >
                <span className="block break-words font-semibold">
                  {r.title}
                </span>
                <span className="text-sm">
                  {r.displayState} · v{r.version}
                </span>
                {r.startsAt ? (
                  <span className="block text-xs text-muted">
                    {formatRentalTime(r.startsAt)} →{" "}
                    {formatRentalTime(r.expiresAt!)}
                  </span>
                ) : null}
              </button>
            ))
          )}
        </section>
        <section
          aria-label="Notice editor"
          className="min-w-0 space-y-4 rounded-xl border bg-surface p-5"
        >
          <h2 className="text-xl font-semibold">
            {selected
              ? `Notice · v${selected.version}`
              : editable
                ? "Create a draft"
                : "Notice details"}
          </h2>
          {editable && (!selected || selected.state === "DRAFT") ? (
            <fieldset disabled={locked} className="min-w-0 space-y-4">
              <label className="block">
                Title (120 characters)
                <input
                  ref={editor}
                  className={box}
                  maxLength={120}
                  placeholder="Give your announcement a title"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setMessage("");
                  }}
                />
              </label>
              <label className="block">
                Body (4,000 characters, plain text)
                <textarea
                  className={box + " min-h-40"}
                  maxLength={4000}
                  placeholder="Write your message here"
                  value={body}
                  onChange={(e) => {
                    setBody(e.target.value);
                    setMessage("");
                  }}
                />
              </label>
              <button
                className={button}
                onClick={() => command(selected ? "EDIT" : "CREATE")}
                disabled={!title.trim() || !body.trim() || !changed}
              >
                Save draft
              </button>
            </fieldset>
          ) : selected ? (
            <article className="space-y-2 break-words">
              {memberNotice && selected.state === "PUBLISHED" ? (
                <p className="text-sm text-muted">
                  {selected.displayState === "EXPIRED"
                    ? "Expired on "
                    : "Visible to all signed-in staging members until "}
                  {formatRentalTime(selected.expiresAt)}.
                </p>
              ) : staging && selected.state === "ARCHIVED" ? (
                <p className="text-sm text-muted">Archived · Admins only</p>
              ) : null}
              <h3 className="font-semibold">{selected.title}</h3>
              <p className="whitespace-pre-wrap">{selected.body}</p>
            </article>
          ) : (
            <p className="text-muted">
              Select a notice from the directory to read it here.
            </p>
          )}
          <p
            role="status"
            aria-live="polite"
            className="break-words text-sm empty:hidden"
          >
            {busy ? "Saving…" : message || (changed ? "Unsaved changes" : "")}
          </p>
          {editable &&
            (candidate || !selected || selected.state === "DRAFT") && (
              <>
                <button
                  disabled={!title.trim() && !body.trim()}
                  className="mr-3 rounded-lg border px-4 py-2"
                  onClick={() => setPreview(!preview)}
                  aria-expanded={preview}
                >
                  Preview text
                </button>
                {preview ? (
                  <article
                    aria-label="Text preview"
                    className="rounded-lg bg-canvas p-4"
                  >
                    <p className="text-xs">
                      Preview only. Nothing has been sent.
                    </p>
                    <h3 className="break-words text-xl font-semibold">
                      {title}
                    </h3>
                    <p className="whitespace-pre-wrap break-words">{body}</p>
                  </article>
                ) : null}
              </>
            )}
          {staging && selected?.state === "DRAFT" ? (
            <fieldset
              disabled={locked || changed}
              className="min-w-0 space-y-3 rounded-lg bg-canvas p-4"
            >
              <legend className="sr-only">Publish announcement</legend>
              <p className="text-sm">
                {changed
                  ? "Save your changes before publishing."
                  : "All signed-in staging members will see this in the app. No email will be sent. Once published, you can withdraw the notice at any time."}
              </p>
              <div className="flex flex-wrap items-end gap-3">
                <label className="grid gap-1 text-sm">
                  Show for
                  <select
                    className={box}
                    value={durationDays}
                    onChange={(e) => setDurationDays(Number(e.target.value))}
                  >
                    {[1, 7, 14, 30].map((days) => (
                      <option key={days} value={days}>
                        {days === 1 ? "1 day" : `${days} days`}
                      </option>
                    ))}
                  </select>
                </label>
                <button className={button} onClick={() => command("PUBLISH")}>
                  Publish to members
                </button>
              </div>
            </fieldset>
          ) : null}
          {candidate && selected?.state === "DRAFT" ? (
            <fieldset
              disabled={locked}
              className="min-w-0 space-y-3 border-t pt-4"
            >
              <legend className="font-semibold">
                Test publication window · Asia/Taipei (UTC+08:00)
              </legend>
              <label className="block">
                Publication start
                <input
                  className={box}
                  type="datetime-local"
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                />
              </label>
              <label className="block">
                Expiration
                <input
                  className={box}
                  type="datetime-local"
                  value={end}
                  onChange={(e) => setEnd(e.target.value)}
                />
              </label>
              <p className="text-sm text-muted">
                Maximum 31 days under fixture policy. Save edits before
                publication. Visibility follows the server clock.
              </p>
              <button
                className={button}
                disabled={!start || !end || changed}
                onClick={() => command("PUBLISH")}
              >
                Publish / schedule test notice
              </button>
            </fieldset>
          ) : null}
          {editable &&
          selected &&
          (selected.state === "DRAFT" ||
            (selected.state === "PUBLISHED" &&
              (candidate || (memberNotice && selected.displayState === "ACTIVE")))) ? (
            <button
              className="rounded-lg border border-red-300 px-4 py-2 text-danger"
              disabled={locked || changed}
              onClick={() => {
                if (
                  window.confirm(
                    selected.state === "DRAFT"
                      ? "Archive this draft?"
                      : staging
                        ? "Withdraw this notice from all signed-in staging members? It will be archived for Admins."
                        : "Withdraw this notice from the test audience?",
                  )
                )
                  command(
                    selected.state === "PUBLISHED" ? "WITHDRAW" : "ARCHIVE",
                  );
              }}
            >
              {selected.state === "PUBLISHED"
                ? "Withdraw notice"
                : "Archive draft"}
            </button>
          ) : null}
          {selected && (
            <section aria-label="Change history">
              <h3 className="font-semibold">Change history</h3>
              {history.length ? (
                history.map((e) => (
                  <p className="my-2 text-sm" key={e.id}>
                    {e.action} · v{e.previousVersion} → v{e.resultingVersion} ·
                    Admin #{e.actorId}
                    <br />
                    {formatRentalTime(e.createdAt)}
                  </p>
                ))
              ) : (
                <p className="text-sm text-muted">{historyMessage}</p>
              )}
            </section>
          )}
        </section>
      </div>
    </div>
  );
}
