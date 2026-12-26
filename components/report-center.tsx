import Link from "next/link";
import { formatRentalTime } from "@/lib/booking-time";
import {
  channels,
  reportPage,
  myWarnings,
  type ReportSession,
  type Entry,
} from "@/lib/reporting";
import { ReportForm } from "./report-form";

const plain = (s: string) => s.toLowerCase().replaceAll("_", " ");
const priority = ["", "Urgent", "High", "Standard"];
const outcomes: Record<string, string> = {
  OPEN: "Awaiting review",
  REVIEW: "Under review",
  PAUSED: "New borrowing paused",
  RESOLVED: "Resolved",
  REVIEWED: "Upheld",
  UPHELD: "Upheld",
  DISMISSED: "Dismissed",
  CLOSED: "Closed",
};
function options(row: Entry) {
  const result: Record<string, string> = {};
  if (!row.scoped) return result;
  if (row.pending) {
    if (row.source === "MEMBER") {
      if (row.state === "OPEN") result.REVIEW = "Start review";
      if (row.state === "REVIEW") result.UPHOLD = "Uphold and warn member";
      result.DISMISS = "Dismiss report";
    }
    if (row.priority !== 1) result.URGENT = "Set urgent priority";
    if (!row.safety) {
      if (row.priority !== 2) result.HIGH = "Set high priority";
      if (row.priority !== 3) result.STANDARD = "Set standard priority";
    }
  } else if (
    row.state === "DISMISSED" &&
    !row.warning &&
    ["MEMBER", "LISTING", "THEFT", "CHAT"].includes(row.source)
  ) {
    result.FABRICATION = "Confirm deliberate false reporting";
  }
  return result;
}
function destination(row: Entry, admin: boolean) {
  const n = row.ref;
  if (!admin)
    return row.source === "THEFT"
      ? [`/bookings/${n}#theft-report`, "View booking"]
      : null;
  switch (row.source) {
    case "MEMBER":
      return [`/admin/users/${row.subject}`, "Reported account"];
    case "THEFT":
      return [`/admin/bookings/${n}`, "Review investigation"];
    case "LISTING":
      return [`/admin/reports/${n}`, "Review listing report"];
    case "DISPUTE":
      return [`/admin/disputes/${n}`, "Review dispute"];
    default:
      return row.scoped
        ? [`/admin/chat/${n}`, "Review assigned case"]
        : [
            "/admin/chat",
            row.assigned
              ? "Assigned to another reviewer"
              : "Claim in Chat moderation",
          ];
  }
}
function CaseRow({ row, admin }: { row: Entry; admin: boolean }) {
  const to = destination(row, admin);
  const choices = admin ? options(row) : {};
  return (
    <li className="min-w-0 border-b border-line py-4 grid gap-2 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold">
          {channels[row.source]} #{row.ref}{" "}
          {["MEMBER", "MEETUP", "LISTING"].includes(row.source)
            ? ` · ${plain(row.category)}`
            : ""}
        </h2>
        <span className="text-sm">
          {admin && row.pending && (
            <strong
              className={row.priority === 1 ? "text-danger" : "text-brand"}
            >
              {priority[row.priority]} ·{" "}
            </strong>
          )}
          {outcomes[row.state] ?? plain(row.state)}
        </span>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm text-muted">
        <span>{formatRentalTime(row.filed)}</span>
        {to && (
          <Link prefetch={false} href={to[0]} className="underline">
            {to[1]} →
          </Link>
        )}
      </div>
      {admin && row.source === "MEMBER" && (
        <div className="grid gap-1 rounded-xl bg-wash p-3 text-sm">
          <strong>
            Reporter #{row.reporter} · Reported member #{row.subject}
          </strong>
          <p className="whitespace-pre-wrap">{row.statement}</p>
        </div>
      )}
      {admin && row.warning && (
        <p className="text-sm">
          {row.fabricated
            ? "Deliberate false reporting"
            : "Confirmed conduct violation"}{" "}
          · {row.warning === 1 ? "Formal" : "Final"} warning issued
        </p>
      )}
      {admin && row.strikes != null && row.strikes >= 2 && (
        <p className="rounded-xl border border-line p-3 text-sm">
          <strong>
            Repeated false reporting · {row.strikes} confirmed findings.
          </strong>{" "}
          Review separately before considering suspension.{" "}
          <Link className="underline" href={`/admin/users/${row.reporter}`}>
            Review reporter’s account
          </Link>
        </p>
      )}
      {admin && !!row.history?.length && (
        <details className="disclosure">
          <summary>Decision history ({row.history.length})</summary>
          {row.history.map((step, i) => (
            <div key={i} className="text-sm py-2">
              <strong>
                {plain(step.action)} · Admin #{step.actor}
              </strong>{" "}
              · {formatRentalTime(step.at)}
              <p className="whitespace-pre-wrap">{step.reason}</p>
            </div>
          ))}
        </details>
      )}
      {!!Object.keys(choices).length && (
        <details className="disclosure">
          <summary>
            {!row.pending
              ? "Review possible false reporting"
              : row.source === "MEMBER"
                ? "Review report or change priority"
                : "Change priority"}
          </summary>
          <ReportForm
            key={row.version}
            id={row.ref}
            source={row.source}
            version={row.version}
            options={choices}
          />
        </details>
      )}
    </li>
  );
}
export async function ReportCenter({
  session,
  params,
}: {
  session: ReportSession;
  params: Record<string, string | string[] | undefined>;
}) {
  const { admin } = session;
  const { scope, channel, page, items, more } = await reportPage(
    session,
    params,
  );
  const warnings = admin ? [] : await myWarnings(session);
  const base = admin ? "/admin/reports" : "/reports";
  const link = (p: number) =>
    base + "?" + new URLSearchParams({ scope, channel, p: String(p) });
  return (
    <section className="grid min-w-0 gap-4 pb-10">
      {admin ? (
        <div className="grid gap-1 text-sm">
          <p>
            Urgent safety concerns appear first. Review evidence before taking
            action. A dismissal alone does not count as a false report.
          </p>
          <p>
            <Link href="/admin/chat" className="underline">
              Chat moderation
            </Link>{" "}
            requires reviewer access and assignment for evidence. ·{" "}
            <Link href="/admin/reports?status=OPEN" className="underline">
              Listing report search
            </Link>
          </p>
        </div>
      ) : (
        <p>
          Follow the reports you submitted. Private review notes and other
          members’ account decisions stay confidential.
        </p>
      )}
      {warnings.length > 0 && (
        <aside className="rounded-2xl border border-line bg-wash p-4 grid gap-2">
          <h2 className="font-semibold">Account warnings</h2>
          {warnings.map((w, i) => (
            <p key={i} className="text-sm">
              <strong>{w.number === 1 ? "Formal" : "Final"} warning</strong> ·{" "}
              {w.issue === "DELIBERATELY_FALSE"
                ? "Deliberately false report"
                : "Confirmed violation · " + plain(w.issue)}{" "}
              {w.reference && " · " + w.reference} · {formatRentalTime(w.at)}
            </p>
          ))}
          <p className="text-sm">
            Further confirmed violations may lead to account review.{" "}
            <Link href="/customer-service" className="underline">
              Contact Customer service
            </Link>
          </p>
        </aside>
      )}
      <form
        key={scope + channel}
        className="flex flex-wrap items-end gap-3"
        action={base}
      >
        <label className="grid gap-1 text-sm">
          Report type
          <select
            name="channel"
            defaultValue={channel}
            className="rounded-xl border border-line bg-surface p-3"
          >
            {Object.entries(channels).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          Status
          <select
            name="scope"
            defaultValue={scope}
            className="rounded-xl border border-line bg-surface p-3"
          >
            <option value="ALL">All statuses</option>
            <option value="OPEN">Open</option>
            <option value="CLOSED">Closed</option>
            {admin && <option value="REPEATED">Repeated false reports</option>}
          </select>
        </label>
        <button className="action-primary">Apply filters</button>
        <Link className="underline py-3 text-sm" href={base}>
          Reset
        </Link>
      </form>
      <ul className="border-t border-line min-w-0">
        {items.map((row) => (
          <CaseRow key={row.source + row.ref} row={row} admin={admin} />
        ))}
      </ul>
      {!items.length && <p role="status">No matching reports.</p>}
      <nav className="flex gap-4" aria-label="Report pages">
        {page > 1 && (
          <Link className="underline" href={link(page - 1)}>
            Previous
          </Link>
        )}
        {more && (
          <Link className="underline" href={link(page + 1)}>
            Next
          </Link>
        )}
      </nav>
    </section>
  );
}
