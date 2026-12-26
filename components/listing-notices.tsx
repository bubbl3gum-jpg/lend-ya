"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { useChatPoll } from "@/components/chat/use-chat-poll";
import { useLocale } from "@/components/i18n/locale";
import { formatTime } from "@/lib/i18n/core";
import type { ListingNotice } from "@/lib/listing-notice-types";

type Page = { notices: ListingNotice[]; nextCursor: number | null; pausedUntil: string | null };
type Viewer = { viewer: number };

async function readPage(viewer: number, query: string, signal: AbortSignal): Promise<Page> {
  const response = await fetch("/api/listing-notices" + query, {
    signal, cache: "no-store", headers: { "X-Listing-Viewer": String(viewer) },
  });
  if (!response.ok) throw new Error("Listing notices unavailable");
  return response.json();
}

function Notice({ notice, viewer, onRead, popup = false }: Viewer & {
  notice: ListingNotice;
  onRead: () => void;
  popup?: boolean;
}) {
  const { locale, t } = useLocale();
  const zh = locale === "zh-TW";
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => modal?.close();
  }, []);

  const listing = "/listings/" + notice.listingId;
  async function acknowledge(view = false, dismiss = false) {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    try {
      const response = await fetch("/api/listing-notices/" + notice.id + "/acknowledge", {
        method: "POST", cache: "no-store", keepalive: true, body: "{}",
        headers: { "X-Listing-Viewer": String(viewer), "Content-Type": "application/json" },
      });
      if (!response.ok) throw new Error();
      if (!dismiss) onRead();
      if (view && dialog.current?.open) router.push(listing);
    } catch {
      setFailed(true);
      setSaving(false);
    }
  }

  const category = t(notice.category === "Safety concern" ? "report.safety"
    : notice.category === "Prohibited item" ? "report.prohibited"
    : notice.category === "Inaccurate listing" ? "report.inaccurate" : "report.other");
  const [title, explanation] = {
    OPEN: zh
      ? ["您的刊登正在審查中", "有人檢舉了這項刊登。審查期間暫停接受新的租借申請，您的信用分數不受影響。"]
      : ["Your listing is under review", "Someone reported your listing. New rental requests are paused during review. This report does not affect your trust score."],
    DISMISSED: zh
      ? ["檢舉不成立", "管理員已駁回這次檢舉，不計入違規次數。"]
      : ["Report dismissed", "Admin dismissed this report. It does not count as a violation."],
    RESTRICTED: zh
      ? ["刊登已受限制", "這項刊登暫停接受新申請。請檢查照片、說明和物品安全性。只有管理員能解除限制，請勿重複刊登。"]
      : ["Listing restricted", "New requests are paused. Check your photos, description and item safety. Only Admin can lift this restriction. Do not relist this item."],
    REMOVED: zh
      ? ["刊登已移除", "管理員已下架這項物品。請勿重新刊登違規內容。"]
      : ["Listing removed", "Admin removed this item from the marketplace. Do not repost the content that broke the rules."],
    RESTORED: zh
      ? ["刊登限制已解除", "管理員已解除這項限制。請確認刊登內容正確且安全。"]
      : ["Listing restriction lifted", "Admin lifted this restriction. Check that your listing is accurate and safe."],
  }[notice.kind];
  const number = notice.violationNumber;
  const body = (
    <div className="space-y-4 wrap-anywhere">
      <p className="text-sm text-muted">
        <time dateTime={notice.createdAt}>{formatTime(locale, notice.createdAt)}</time> · {zh ? "台北時間" : "Taipei time"}
      </p>
      <h3 id={"notice-" + notice.id} className="font-[family-name:var(--display)] text-3xl leading-tight">{title}</h3>
      <div id={"notice-text-" + notice.id} className="space-y-2 text-sm leading-relaxed">
        <p><strong>{notice.title}</strong> · {category}</p>
        <p>{explanation}</p>
        {notice.superseded && <p className="text-muted">{zh ? "此事件已有後續通知。" : "There’s a newer notice for this incident."}</p>}
        {number !== null && (
          <p className="rounded-xl bg-caution-surface p-3 font-medium text-caution">
            {zh ? "第 " + number + " 次確認違規" : "Confirmed violation #" + number} · {" "}
            {number === 1 ? (zh ? "正式警告。再次違規將收到最後警告。" : "Formal warning. Another violation brings a final warning.")
              : number === 2 ? (zh ? "最後警告。再次違規將暫停刊登七天。" : "Final warning. Another violation pauses publishing for seven days.")
              : number === 3 ? (zh ? "暫停刊登七天。再次違規將由管理員評估是否停權。" : "Seven-day publishing pause. Another violation triggers an account suspension review.")
              : (zh ? "管理員將評估是否停權。" : "Admin will review your account for possible suspension.")}
          </p>
        )}
        {number === 3 && notice.pausedUntil && (
          <p>{zh ? "暫停刊登期限至 " : "Publishing pause ends "}{formatTime(locale, notice.pausedUntil)} {zh ? "（台北時間）" : "(Taipei time)"}</p>
        )}
        {notice.escalated && <p>{zh ? "此事件已交由管理員優先審查。" : "This incident was escalated for immediate Admin review."}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {!notice.superseded && !notice.acknowledgedAt && (
          <button type="button" className="action-primary min-h-11" disabled={saving} onClick={() => acknowledge()}>
            {zh ? "我知道了" : "Understood"}
          </button>
        )}
        {popup && (failed || saving) && (
          <button type="button" className="action-secondary min-h-11" onClick={onRead}>{zh ? "關閉" : "Close"}</button>
        )}
        {!notice.removed && (popup
          ? <button type="button" className="action-secondary min-h-11" disabled={saving} onClick={() => acknowledge(true)}>{zh ? "查看刊登" : "View listing"}</button>
          : <Link className="action-secondary min-h-11" href={listing} prefetch={false}>{zh ? "查看刊登" : "View listing"}</Link>)}
      </div>
      {failed && <p role="alert" className="text-sm text-danger">{zh ? "無法標為已讀，請重試。" : "Couldn’t mark this as read. Try again."}</p>}
      {popup && <p className="text-xs text-muted">{zh ? "您可隨時在帳戶的「刊登通知」查看此訊息。" : "Find this message again in Account → Listing notices."}</p>}
    </div>
  );
  const panel = "rounded-2xl border border-line bg-surface p-5 text-ink sm:p-7";
  if (!popup) return <article className={panel}>{body}</article>;
  return (
    <dialog ref={dialog} aria-labelledby={"notice-" + notice.id} aria-describedby={"notice-text-" + notice.id}
      className={panel + " m-auto max-h-[90dvh] w-[min(30rem,92vw)] overflow-y-auto shadow-lg backdrop:bg-black/50"}
      onCancel={() => { if (!failed) void acknowledge(false, true); onRead(); }}>
      {body}
    </dialog>
  );
}

function UnreadNotice({ viewer }: Viewer) {
  const [notice, setNotice] = useState<ListingNotice | null>(null);
  const load = useCallback(async (signal: AbortSignal) => {
    if (document.querySelector("dialog[open], [aria-modal=true]")) return;
    const page = await readPage(viewer, "?unread=1", signal);
    if (!page.notices.length || signal.aborted || document.hidden) return;
    if (document.querySelector("dialog[open], [aria-modal=true], input:focus, textarea:focus, select:focus, [contenteditable]:focus")) return;
    setNotice(page.notices[0]);
  }, [viewer]);
  // Keep the refresh timer after dismissal so multiple cases never stack dialogs.
  useChatPoll(load, 60_000);
  return notice && <Notice notice={notice} viewer={viewer} popup onRead={() => setNotice(null)} />;
}

export function ListingNoticePopup({ viewer }: Viewer) {
  const pathname = usePathname();
  // Stay out of handoffs, payments, editors and other time-sensitive flows.
  return ["/", "/dashboard", "/account", "/listings"].includes(pathname)
    ? <UnreadNotice key={pathname} viewer={viewer} /> : null;
}

export function ListingNoticeHistory({ viewer }: Viewer) {
  const { locale } = useLocale();
  const zh = locale === "zh-TW";
  const [page, setPage] = useState<Page | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [request, setRequest] = useState({ query: "" });
  useEffect(() => {
    const controller = new AbortController();
    readPage(viewer, request.query, controller.signal).then(next => {
      if (controller.signal.aborted) return;
      setPage(previous => previous && request.query
        ? { ...next, notices: [...previous.notices, ...next.notices] } : next);
      setLoading(false);
    }).catch(() => {
      if (controller.signal.aborted) return;
      setFailed(true);
      setLoading(false);
    });
    return () => controller.abort();
  }, [viewer, request]);
  return (
    <section className="space-y-5">
      <h2 className="section-title">{zh ? "刊登通知" : "Listing notices"}</h2>
      <p className="text-sm leading-relaxed text-muted">{zh
        ? "每起事件只計一次確認違規。第一次為正式警告，第二次為最後警告，第三次暫停刊登七天，第四次起由管理員評估是否停權。重大違規可立即送審。"
        : "Each confirmed incident counts once. The first brings a formal warning, the second a final warning, the third a seven-day publishing pause and the fourth or later a suspension review. Serious cases can go straight to review."}</p>
      {page?.pausedUntil && <p className="rounded-xl bg-caution-surface p-4 text-caution">
        {zh ? "暫停刊登至 " : "Publishing paused until "}{formatTime(locale, page.pausedUntil)} {zh ? "（台北時間）" : "(Taipei time)"}
      </p>}
      {page?.notices.length === 0 && <p>{zh ? "目前沒有刊登通知。" : "No listing notices yet."}</p>}
      {page?.notices.map(notice => (
        <Notice key={notice.id} viewer={viewer} notice={notice} onRead={() => setPage(previous => previous && ({
          ...previous, notices: previous.notices.map(item => item.id === notice.id ? { ...item, acknowledgedAt: new Date().toISOString() } : item),
        }))} />
      ))}
      {loading && <p role="status">{zh ? "載入中…" : "Loading…"}</p>}
      {failed && <p role="alert">{zh ? "無法載入通知。" : "Couldn’t load notices."}</p>}
      {!loading && (failed || page?.nextCursor) && (
        <button type="button" className="action-secondary min-h-11" onClick={() => {
          setLoading(true);
          setFailed(false);
          setRequest({ query: page?.nextCursor ? "?before=" + page.nextCursor : "" });
        }}>
          {failed ? (zh ? "重試" : "Try again") : (zh ? "載入更多" : "Show older notices")}
        </button>
      )}
    </section>
  );
}
