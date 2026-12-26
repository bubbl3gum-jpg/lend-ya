import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { MeetupCountdown } from "../meetup-countdown";
import { useLocale } from "@/components/i18n/locale";
import { taipeiInputInstant } from "@/lib/booking-time";
import type { HandoffPanel } from "@/lib/chat/handoff-types";
import { formatTime } from "@/lib/i18n/core";
import styles from "./thread.module.css";

type Appointment = HandoffPanel["bookings"][number];
type Request = HandoffPanel["requests"][number];
type Props = {
  panel: HandoffPanel;
  ownerId: number;
  userId: number;
  submit: (body: object) => Promise<{ ok: true }>;
  refresh: () => void;
};

function useLabels() {
  const { locale } = useLocale();
  const zh = locale === "zh-TW";
  return {
    locale, zh,
    stage: { PICKUP: zh ? "取件" : "Pickup", RETURN: zh ? "歸還" : "Return" },
    kind: { EXTEND: zh ? "延後" : "Extension", RESCHEDULE: zh ? "改期" : "Reschedule" },
    status: {
      PENDING: zh ? "等待同意" : "Pending", ACCEPTED: zh ? "已同意" : "Agreed",
      DECLINED: zh ? "已拒絕" : "Declined", WITHDRAWN: zh ? "已撤回" : "Withdrawn",
      EXPIRED: zh ? "已失效" : "Expired",
    },
    owner: zh ? "物主" : "Owner", renter: zh ? "承租人" : "Renter",
    zone: zh ? "台北時間" : "Taipei time",
    current: zh ? "原訂時間" : "Scheduled",
    proposed: zh ? "提議時間" : "Proposed time",
    extend: zh ? "申請延後" : "Request extension",
  };
}

function RequestRecord({ entry, ownerId }: { entry: Request; ownerId: number }) {
  const t = useLabels();
  return (
    <div className="grid gap-1 text-sm">
      <p className="font-semibold">#{entry.bookingId} · {t.stage[entry.stage]} · {t.kind[entry.kind]} · {t.status[entry.status]}</p>
      <p>{formatTime(t.locale, entry.currentAt)} → {formatTime(t.locale, entry.proposedAt)}</p>
      <p className="text-muted">
        {entry.requesterId === ownerId ? t.owner : t.renter} {t.zh ? "提出於" : "requested on"} {formatTime(t.locale, entry.createdAt)}
      </p>
    </div>
  );
}

function Proposal({ booking, owner, busy, send }: {
  booking: Appointment; owner: boolean; busy: boolean; send: (body: object) => void;
}) {
  const t = useLabels();
  const [kind, setKind] = useState<Request["kind"]>("EXTEND");
  const [draft, setDraft] = useState("");
  const proposedAt = taipeiInputInstant(draft);
  const { bookingId, stage, currentAt, returnAt } = booking;
  let invalid = "";
  if (!proposedAt || proposedAt === currentAt || (kind === "EXTEND" && proposedAt < currentAt)) {
    invalid = kind === "EXTEND"
      ? t.zh ? "請選擇比原約定更晚的時間。" : "Choose a time later than the scheduled handoff."
      : t.zh ? "請選擇其他時間。" : "Choose a different time.";
  } else if (stage === "PICKUP" && proposedAt >= returnAt) {
    invalid = t.zh ? "取件時間必須早於歸還時間。" : "Pickup must be before return.";
  }
  return (
    <form data-motion="replace" className="grid min-w-0 gap-3" onSubmit={(event) => {
      event.preventDefault();
      if (!invalid) send({ action: "PROPOSE", bookingId, stage, kind, currentAt, proposedAt });
    }}>
      {owner && (
        <fieldset className="flex flex-wrap gap-2" disabled={busy}>
          <legend className="sr-only">{t.zh ? "變更類型" : "Type of change"}</legend>
          {(["EXTEND", "RESCHEDULE"] as const).map((value) => (
            <label key={value} className="flex min-h-11 flex-auto items-center gap-2 rounded-lg border border-line px-3 has-checked:border-brand has-checked:bg-wash">
              <input type="radio" name="change" checked={kind === value} onChange={() => setKind(value)} />
              {value === "EXTEND" ? t.extend : t.kind[value]}
            </label>
          ))}
        </fieldset>
      )}
      <p key={kind} data-motion="replace">{kind === "EXTEND"
        ? t.zh ? "延後這次交接的時間。" : "Move this handoff later."
        : t.zh ? "選擇新的交接時間。" : "Choose a new handoff time."}</p>
      <label>{t.proposed} (Asia/Taipei)
        <input type="datetime-local" required className={styles.timeField} value={draft}
          aria-invalid={!!(draft && invalid)} aria-describedby={draft && invalid ? "handoff-invalid" : undefined}
          disabled={busy} onChange={(e) => setDraft(e.target.value)} />
      </label>
      {draft && invalid && <p id="handoff-invalid" role="alert" data-motion="notice" className="text-danger">{invalid}</p>}
      <p className="text-sm text-muted">{t.zh
        ? "送出即表示你同意。對方需在兩個時間中較早者之前、且雙方皆未報到時同意，才會更新交接時間。"
        : "Sending confirms your agreement. The other person must agree before either time passes or anyone checks in."}</p>
      <button className="action-primary" disabled={busy || !!invalid}>{t.zh ? "送出申請" : "Send request"}</button>
    </form>
  );
}

export function HandoffTime({ panel: { bookings, requests, unavailable, asOf }, ownerId, userId, submit, refresh }: Props) {
  const t = useLabels();
  const owner = userId === ownerId;
  const dialog = useRef<HTMLDialogElement>(null);
  function snapshot(slot?: Appointment) {
    if (!slot) return;
    const request = requests.find((r) => r.bookingId === slot.bookingId && r.stage === slot.stage && r.status === "PENDING");
    return { ...slot, request };
  }
  // Only select appointments returned for these two participants and this listing.
  const appointments = [...bookings, ...unavailable];
  function choose(id: number) {
    return snapshot(bookings.find((b) => b.bookingId === id)) ?? unavailable.find((b) => b.bookingId === id);
  }
  const [linked] = useState(() => {
    const slot = appointments.find((b) =>
      typeof window !== "undefined" && `#handoff-${b.bookingId}` === window.location.hash);
    return slot && choose(slot.bookingId);
  });
  const [target, select] = useState(linked);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (linked) dialog.current?.showModal();
  }, [linked]);

  if (!appointments.length && !requests.length) return null;
  const featured = requests.find((r) => r.status === "PENDING" && r.requesterId !== userId)
    ?? requests.find((r) => r.status === "PENDING") ?? requests[0];
  // Never replace terms underneath an open confirmation, even when a
  // withdrawal and a replacement request arrive in the same poll.
  const latest = snapshot(bookings.find((b) => b.bookingId === target?.bookingId));
  const closed = unavailable.find((b) => b.bookingId === target?.bookingId);
  const booking = latest && target && !("overdue" in target) && latest.stage === target.stage && latest.currentAt === target.currentAt &&
    latest.returnAt === target.returnAt && latest.request?.id === target.request?.id &&
    latest.request?.proposedAt === target.request?.proposedAt ? target : undefined;
  const pending = booking?.request;
  const history = requests.filter((r) => r.id !== pending?.id);
  const title = t.zh ? "交接時間" : "Handoff time";
  const action = !appointments.length ? title : owner
    ? t.zh ? "改期或延後" : "Reschedule / Extend"
    : t.zh ? "延後" : "Extend";

  function open() {
    const first = appointments.find((b) => b.bookingId === featured?.bookingId && featured.status === "PENDING") ?? appointments[0];
    select(first && choose(first.bookingId));
    setError("");
    dialog.current?.showModal();
  }

  async function send(body: object) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await submit(body);
      window.dispatchEvent(new Event("rentals:changed"));
      dialog.current?.close();
    } catch (e) {
      setError(t.zh ? "無法確認變更，請檢查最新時間及申請狀態。" : e instanceof Error ? e.message : "Check the latest handoff time and request status.");
    } finally {
      refresh();
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className={`${styles.icon} ${styles.handoff}`} lang={t.locale}
        aria-label={action} title={action} aria-haspopup="dialog" onClick={open}>
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <rect x="3" y="5" width="18" height="16" rx="3" /><path d="M7 3v4m10-4v4M3 10h18m-9 3v5m-2.5-2.5h5" />
        </svg>
        <span>{action}</span>
      </button>
      {featured && (
        <button type="button" lang={t.locale} className={styles.update} aria-haspopup="dialog" onClick={open}>
          <span aria-live="polite">
            <strong key={`${featured.id}-${featured.status}`} className="inline-block" data-motion={featured.status === "ACCEPTED" ? "confirm" : "replace"}>#{featured.bookingId} · {t.stage[featured.stage]} · {t.status[featured.status]}</strong>
            <span className="block">{featured.requesterId === ownerId ? t.owner : t.renter} · {t.kind[featured.kind]} · {formatTime(t.locale, featured.proposedAt)} ({t.zone})</span>
          </span>
          <span className="shrink-0 font-semibold text-brand underline">{featured.status === "PENDING" && featured.requesterId !== userId
            ? t.zh ? "審閱" : "Review" : t.zh ? "查看" : "View"}</span>
        </button>
      )}
      <dialog lang={t.locale} ref={dialog} className={`${styles.safety} ${styles.times}`} aria-labelledby="handoff-title">
        <div className="flex items-center justify-between gap-2">
          <h2 className="section-title" id="handoff-title">{title}</h2>
          <button className={styles.icon} aria-label={t.zh ? "關閉" : "Close"} onClick={() => dialog.current?.close()}>✕</button>
        </div>
        {appointments.length > 1 && (
          <label>{t.zh ? "選擇訂單" : "Choose booking"}
            <select value={booking?.bookingId ?? closed?.bookingId ?? ""} className={styles.timeField} disabled={busy} onChange={(e) => {
              select(choose(Number(e.target.value)));
              setError("");
            }}>
              {!booking && !closed && <option value="" disabled>—</option>}
              {appointments.map((b) => <option key={b.bookingId} value={b.bookingId}>
                #{b.bookingId} · {t.stage[b.stage]} · {formatTime(t.locale, b.currentAt)}
              </option>)}
            </select>
          </label>
        )}
        {closed && (
          <div className="grid gap-2 border-t border-line pt-3">
            <p className="font-semibold">#{closed.bookingId} · {t.stage[closed.stage]} · {formatTime(t.locale, closed.currentAt)} ({t.zone})</p>
            <MeetupCountdown compact appointment={{stage:closed.stage,at:closed.currentAt}} asOf={asOf}/>
            <p role="status" data-motion="notice">{closed.overdue
              ? t.zh ? "已過原訂交接時間。請傳訊息聯絡對方，並到訂單查看後續步驟。" : "The scheduled time has passed. Message each other here and open the booking for next steps."
              : t.zh ? "這次交接目前無法變更時間。請到訂單確認交接或審查進度。" : "Time changes are unavailable for this handoff. Open the booking to check the handoff or review status."}</p>
            <Link href={`/bookings/${closed.bookingId}`} prefetch={false} className="action-secondary justify-center">
              {t.zh ? "查看訂單" : "Open booking"} #{closed.bookingId}
            </Link>
          </div>
        )}
        {target && !booking && !closed && (
          <div className="grid gap-2">
            <p role="status" data-motion="notice">{t.zh ? "交接資料已變更，請再次確認。" : "The handoff changed. Review it again."}</p>
            {latest && <button className="action-secondary justify-center" onClick={() => {
              select(latest);
              setError("");
            }}>{t.zh ? "查看最新資訊" : "Review latest details"}</button>}
          </div>
        )}
        {booking && (
          <>
            <div className="grid gap-1 border-y border-line py-3">
              <Link href={`/bookings/${booking.bookingId}`} prefetch={false} className="font-semibold text-brand underline">
                {t.zh ? "訂單" : "Booking"} #{booking.bookingId} · {t.stage[booking.stage]}
              </Link>
              <p>{t.current} · {formatTime(t.locale, booking.currentAt)} ({t.zone})</p>
              <MeetupCountdown compact appointment={{ stage: booking.stage, at: booking.currentAt }} asOf={asOf} />
              {booking.stage === "PICKUP" && <p>{t.zh ? "歸還時間不變" : "Return stays at"} · {formatTime(t.locale, booking.returnAt)}</p>}
              <p className="text-sm text-muted">{t.zh ? "原每小時租金及押金規則仍適用。" : "The same hourly rate and deposit rules apply."}</p>
            </div>
            {pending ? (
              <div key={pending.id} data-motion="replace" className="grid gap-3">
                <RequestRecord entry={pending} ownerId={ownerId} />
                {pending.requesterId === userId ? (
                  <>
                    <p>{t.zh ? "等待對方同意。原時間仍有效。" : "Waiting for agreement. The current time still applies."}</p>
                    <button className="action-secondary min-h-11 justify-center" disabled={busy}
                      onClick={() => send({ action: "WITHDRAW", requestId: pending.id })}>{t.zh ? "撤回申請" : "Withdraw request"}</button>
                  </>
                ) : (
                  <>
                    <p>{t.zh ? "同意後會立即更新這次交接時間。" : "Agreeing updates this handoff immediately."}</p>
                    <div className="flex flex-wrap gap-2">
                      <button disabled={busy} className="action-primary grow"
                        onClick={() => send({ action: "ACCEPT", requestId: pending.id })}>{t.zh ? "同意新時間" : "Agree to new time"}</button>
                      <button disabled={busy} className="action-secondary min-h-11 justify-center"
                        onClick={() => send({ action: "DECLINE", requestId: pending.id })}>{t.zh ? "拒絕" : "Decline"}</button>
                    </div>
                  </>
                )}
              </div>
            ) : <Proposal key={booking.bookingId} booking={booking} owner={owner} busy={busy} send={send} />}
          </>
        )}
        {busy && <p role="status" data-motion="progress">{t.zh ? "儲存中…" : "Saving…"}</p>}
        {error && <p className="text-danger" role="alert" data-motion="notice">{error}</p>}
        {!!history.length && (
          <details open={!booking} className="border-t border-line">
            <summary className="py-3 font-semibold">{t.zh ? "近期申請" : "Recent requests"} · {t.zone}</summary>
            <ol className="divide-y divide-line">
              {history.map((entry) => <li className="py-2" key={entry.id}><RequestRecord entry={entry} ownerId={ownerId} /></li>)}
            </ol>
          </details>
        )}
      </dialog>
    </>
  );
}
