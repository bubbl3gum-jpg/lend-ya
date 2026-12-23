"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { formatRentalTime } from "@/lib/booking-time";
import { returnUpdateText, type MemberHandoff } from "@/lib/trust/policy";

type ReturnCaseProps = Pick<MemberHandoff,
  "bookingId" | "asOf" | "dueAt" | "reschedule" | "graceEndsAt" | "returnLimitAt" | "returnOutstanding" | "disputeOpen"
> & {
  details: NonNullable<MemberHandoff["returnCase"]>;
  scheduledPickupAt: string;
  pickupAt: string | null;
  receivedAt: string | null;
};

const safety = "You can report the incident directly to police. The app won’t file a report for you. Don’t try to locate or confront the renter.";
const privacy = "This summary makes no finding of theft. It excludes identity and contact details. Admin investigation notes stay private. Only authorized staff handle verified lawful requests for private records.";

function nextStep({ receivedAt, returnOutstanding, disputeOpen, reschedule, returnLimitAt, asOf }: ReturnCaseProps) {
  if (receivedAt) return "Return receipt recorded. Check the booking for inspection and dispute status.";
  if (!returnOutstanding) return "Ask customer service to check the receipt status before taking further steps.";
  if (disputeOpen) return "Follow the open dispute for help. Confirm receipt only once you have the item.";
  const now = Date.parse(asOf);
  if (returnLimitAt && now >= Date.parse(returnLimitAt))
    return "The rescheduling window has closed. Use the booking dispute or contact customer service for help.";
  if (reschedule?.accepted) return now < Date.parse(reschedule.at)
    ? "Meet at the agreed time and station. Confirm receipt only once you have the item."
    : "If the renter missed the new time, contact support for a review.";
  if (reschedule && !reschedule.declined && !reschedule.missed && now < Date.parse(reschedule.at))
    return "Review the renter’s proposed time above. Confirm it if you can meet, or decline to ask for another time.";
  return "Check for a new return proposal from the renter. Use the booking dispute if you need help recovering the item.";
}

function downloadSummary(bookingId: number, lines: string[]) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(new Blob([lines.join("\r\n")], { type: "text/plain;charset=utf-8" }));
  try {
    link.href = url;
    link.download = `return-incident-${bookingId}.txt`;
    link.click();
  } finally {
    // Let the browser start the download before releasing its source.
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function ReturnCase(props: ReturnCaseProps) {
  const { bookingId, asOf, details, reschedule, receivedAt, returnOutstanding } = props;
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [request, setRequest] = useState<"ready" | "confirm" | "sending" | "sent">("ready");
  const [error, setError] = useState("");
  const submitting = useRef(false);
  const busy = request === "sending" || refreshing;
  const canRequest = details.canRequest && !details.requestedAt && returnOutstanding && !receivedAt && request !== "sent";
  const refresh = () => startRefresh(() => router.refresh());

  // Share an explicit set of facts between the panel and download. Never export
  // the booking object, private statement, unaccepted proposal or page content.
  const dates = [
    { label: "Scheduled pickup", at: props.scheduledPickupAt },
    { label: "Original return due", at: props.dueAt },
    { label: "Pickup receipt", at: props.pickupAt, fallback: "No receipt recorded" },
    { label: "Renter response deadline", at: props.graceEndsAt },
    { label: "Rescheduling deadline", at: props.returnLimitAt },
    { label: reschedule?.missed ? "Missed replacement return" : "Confirmed new return time",
      at: reschedule?.accepted || reschedule?.missed ? reschedule.at : null, fallback: "No new time confirmed" },
    { label: "Return receipt", at: receivedAt, fallback: "No receipt recorded" },
  ];
  const progress = [{ label: "Admin confirmed the renter missed the return", at: details.confirmedAt }];
  if (details.requestedAt) progress.push({ label: "Owner requested Admin follow-up", at: details.requestedAt });
  if (details.contactedAt) progress.push({ label: "Admin recorded private contact", at: details.contactedAt });
  if (details.investigatedAt) progress.push({ label: "Admin opened an investigation", at: details.investigatedAt });
  if (details.reportedAt) progress.push({ label: "Admin logged an existing police report", at: details.reportedAt });
  if (details.update && Object.hasOwn(returnUpdateText, details.update.code)) {
    progress.push({ label: `Admin update · ${returnUpdateText[details.update.code]}`, at: details.update.at });
  }
  progress.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  function download() {
    setError("");
    try {
      downloadSummary(bookingId, [
        "Hustlen’ · Return incident summary",
        `Booking #${bookingId}`,
        `As of ${formatRentalTime(asOf, "en-GB", "second")}`,
        "",
        ...dates.map(({ label, at, fallback }) =>
          `${label} · ${at ? formatRentalTime(at, "en-GB", "second") : fallback ?? "Time unavailable"}`),
        "",
        "Case progress",
        ...progress.map(({ label, at }) => `${formatRentalTime(at, "en-GB", "second")} · ${label}`),
        "",
        privacy,
        safety,
        "",
      ]);
    } catch {
      setError("The summary couldn’t be downloaded. Check your browser’s download settings and try again.");
    }
  }

  async function requestHelp() {
    if (!canRequest || busy || submitting.current || request !== "confirm") return;
    submitting.current = true;
    setRequest("sending");
    setError("");
    try {
      const response = await fetch(`/api/bookings/${bookingId}/attendance`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "REQUEST_HELP" }),
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) {
        setRequest("ready");
        if (response.status === 409) {
          setError("This return changed. Check the latest case details before trying again.");
          refresh();
        } else if (response.status === 401 || response.status === 403) {
          setError("Sign in with the active owner account to request follow-up.");
        } else {
          setError("We couldn’t record your request. Refresh the case and try again.");
        }
        return;
      }
      setRequest("sent");
      refresh();
    } catch {
      setRequest("ready");
      setError("We couldn’t confirm your request. Refresh the case before trying again.");
    } finally {
      submitting.current = false;
    }
  }

  return (
    <section id="return-case" aria-labelledby="return-case-heading" aria-busy={busy}
      className="scroll-mt-24 space-y-4 border-y-4 border-double border-line py-4 text-ink">
      <header className="flex flex-wrap items-center justify-between gap-x-4">
        <div>
          <p className="kicker">Booking #{bookingId}</p>
          <h4 id="return-case-heading" className="font-serif text-2xl">Return case</h4>
        </div>
        <button type="button" disabled={busy} className="min-h-11 text-brand underline"
          onClick={() => { setError(""); refresh(); }}>
          {refreshing ? "Refreshing…" : "Refresh case"}
        </button>
      </header>

      <div className="space-y-1 border-l-2 border-brand bg-wash p-3">
        <p><strong>Next step</strong> · {nextStep(props)}</p>
        {returnOutstanding && !receivedAt && !details.requestedAt && !details.canRequest && (
          <p>Refresh after the response deadline and any agreed meetup to check your follow-up options.</p>
        )}
      </div>
      <div>
        <h5 className="font-semibold">Case progress</h5>
        <ol role="list" aria-live="polite" className="mt-2 space-y-3 border-l border-line pl-3">
          {progress.map(({ label, at }) => (
            <li key={label}>
              <p className="font-medium">{label}</p>
              <time dateTime={at} className="text-muted">{formatRentalTime(at)}</time>
            </li>
          ))}
        </ol>
      </div>
      {canRequest && (
        <div className="space-y-3">
          <button type="button" disabled={busy} className="action-primary"
            aria-expanded={request !== "ready"}
            onClick={() => { setError(""); setRequest(request === "ready" ? "confirm" : "ready"); }}>
            Request Admin follow-up
          </button>
          {request !== "ready" && (
            <div data-motion="enter" className="space-y-2" role="group" aria-labelledby="return-case-confirm">
              <p id="return-case-confirm">Ask Admin to follow up on this booking? This records one request. It won’t open a dispute or file a police report.</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy} className="action-primary" onClick={() => void requestHelp()}>
                  {request === "sending" ? "Sending…" : "Confirm request"}
                </button>
                <button type="button" disabled={busy} className="action-secondary min-h-11"
                  onClick={() => setRequest("ready")}>Cancel</button>
              </div>
            </div>
          )}
        </div>
      )}
      {request === "sent" && !details.requestedAt && !receivedAt && (
        <p data-motion="confirm" role="status">Admin follow-up requested. Refresh for the latest progress.</p>
      )}
      {error && <p role="alert" className="text-danger">{error}</p>}

      <dl className="divide-y divide-line border-y border-line">
        {dates.map(({ label, at, fallback }) => (
          <div key={label} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2">
            <dt className="font-medium">{label}</dt>
            <dd className="text-muted">{at ? <time dateTime={at}>{formatRentalTime(at)}</time> : fallback ?? "Time unavailable"}</dd>
          </div>
        ))}
      </dl>
      <div className="space-y-2">
        <button type="button" onClick={download} disabled={busy} className="action-secondary min-h-11">
          Download incident summary (.txt)
        </button>
        <p className="text-muted">{privacy}</p>
        <p>{safety}</p>
      </div>
    </section>
  );
}
