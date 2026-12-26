"use client";

import { TrustBadge } from "@/components/trust-badge";
import type { TrustTier } from "@/lib/trust/badge";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { usePreference } from "@/components/heritage/experience";
import type { HandoffPanel } from "@/lib/chat/handoff-types";
import { HandoffTime } from "./handoff-time";
import styles from "./thread.module.css";
import { useReadReceipts } from "./use-read-receipts";
import { useChatPoll } from "./use-chat-poll";

const subscribeHydration = () => () => {};
const clientReady = () => true;
const serverNotReady = () => false;

export async function chatRequest<T>(url: string, body?: object, signal?: AbortSignal, userId?: number): Promise<T> {
  const response = await fetch(url, {
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(userId ? { "X-Chat-Viewer": String(userId) } : {}),
    },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    cache: "no-store", signal,
  });
  const result = await response.json();
  if (userId && (response.status === 401 || result.code === "CHAT_SESSION_CHANGED")) {
    window.location.replace(response.status === 401 ? "/login" : "/messages");
  }
  if (!response.ok) throw new Error(result.error ?? "Request failed.");
  return result;
}

function useMemberRequest(userId: number) {
  return useCallback(<T,>(url: string, body?: object, signal?: AbortSignal) =>
    chatRequest<T>(url, body, signal, userId), [userId]);
}

const button = "action-secondary justify-center text-sm hover:underline";
const input = "block w-full rounded-lg border border-line p-3 text-base";
const link = "text-brand underline hover:text-ink";

type Message = {
  id: number; senderId: number; sequence: number; updatedSequence: number;
  deliverySequence: number | null; body: string; status: string; linkBlocked: boolean;
  bookingId: number | null; createdAt: string;
};
type Person = { id: number; name: string };
type Conversation = {
  peerBadge?: TrustTier;
  id: number; lastActivityAt: string; listing: { id: number; title: string };
  owner: Person; borrower: Person; unreadCount: number;
  lastReadSequence: number; otherReadSequence: number;
  blockedByMe: boolean; contactRestricted: boolean;
  handoffs?: HandoffPanel;
};
type History = { conversation: Conversation; messages: Message[]; cursor: number; nextBefore: number | null; hasMore: boolean };
type OwnCase = {
  id: number; conversationId: number; kind: string; status: string; decision: string | null;
  decisionReason: string | null; parentId: number | null;
};
type Thread = Conversation & { latestMessage: Message | null };
type InboxPage = {
  conversations: Thread[]; nextBefore: string | null; cases: OwnCase[]; nextCaseBefore: number | null;
  notices: { id: number; reason: string; corrected: boolean }[];
};

function otherParty(c: Conversation, userId: number) {
  return c.owner.id === userId ? c.borrower : c.owner;
}

function Time({ iso }: { iso: string }) {
  return <time dateTime={iso}>{new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time>;
}

export function StartConversation({ listingId, userId, returnBookingId, activeBookingId, label, changeTime }: {
  listingId: number; userId: number; returnBookingId?: number; activeBookingId?: number; label?: string; changeTime?: boolean;
}) {
  const requestChat = useMemberRequest(userId);
  const ready = useSyncExternalStore(subscribeHydration, clientReady, serverNotReady);
  const router = useRouter();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function start() {
    setBusy(true);
    setError("");
    try {
      const { conversationId } = await requestChat<{ conversationId: number }>("/api/conversations",
        activeBookingId ? { listingId, activeBookingId } : { listingId, returnBookingId });
      router.push(`/messages/${conversationId}${activeBookingId && changeTime ? `#handoff-${activeBookingId}` : ""}`);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Unable to start chat.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mb-1" data-chat-ready={String(ready)}>
      <button type="button" className={changeTime ? "action-secondary gap-2" : "action-primary gap-2"} disabled={!ready || busy} aria-busy={busy} onClick={start}>
        <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
          <path d="M4 4h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H9l-6 4V5a1 1 0 0 1 1-1Z" />
          <path d="M7 9h10M7 13h6" />
        </svg>
        {busy ? "Opening chat…" : label ?? (returnBookingId ? "Arrange return in chat" : "Chat with Owner")}
      </button>
      {error && <p className="mt-2 text-danger" role="alert" data-motion="notice">{error}</p>}
    </div>
  );
}

function mergeById<T extends { id: number }>(old: T[], incoming: T[]) {
  return [...new Map([...old, ...incoming].map((item) => [item.id, item])).values()];
}

export function Inbox({ userId }: { userId: number }) {
  const requestChat = useMemberRequest(userId);
  const [rows, setRows] = useState<Thread[]>([]);
  const [next, setNext] = useState<string | null>();
  const [cases, setCases] = useState<OwnCase[]>([]);
  const [caseNext, setCaseNext] = useState<number | null>();
  const [notices, setNotices] = useState<InboxPage["notices"]>([]);
  const [reason, setReason] = useState("");
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async (signal?: AbortSignal, before?: string) => {
    const query = before ? `&before=${encodeURIComponent(before)}` : "";
    const page = await requestChat<InboxPage>(`/api/conversations?limit=20${query}`, undefined, signal);
    if (signal?.aborted) return;
    setRows((old) => mergeById(old, page.conversations).sort((a, b) =>
      b.lastActivityAt.localeCompare(a.lastActivityAt) || b.id - a.id));
    setNext((cursor) => before || cursor === undefined ? page.nextBefore : cursor);
    setNotices(page.notices);
    setCases((old) => mergeById(old, page.cases).sort((a, b) => b.id - a.id));
    setCaseNext((cursor) => cursor === undefined ? page.nextCaseBefore : cursor);
  }, [requestChat]);

  const poll = useChatPoll(load, 5000);

  async function perform(action: () => Promise<void>) {
    setError("");
    try { await action(); }
    catch (error) { setError(error instanceof Error ? error.message : "Unable to update inbox."); }
  }

  return (
    <div className="context-grid">
      <section aria-label="Conversations" className="min-w-0">
        {(error || poll.error) && <p role="alert" data-motion="notice" className="text-danger">{error || poll.error}</p>}
        {next === undefined && !poll.error && <p role="status" data-motion="progress">Loading conversations…</p>}
        {next !== undefined && !rows.length && (
          <div className="task-panel space-y-3" data-motion="enter">
            <h2 className="section-title">No conversations yet</h2>
            <p>Open a listing and choose Chat with Owner to ask about dates, pickup or the item.</p>
            <Link href="/listings" className="action-primary">Browse listings</Link>
          </div>
        )}
        <ul className={`${styles.inbox} divide-y divide-line`} data-motion={rows.length ? "enter" : undefined}>
          {rows.map((c) => (
            <li key={c.id}>
              <Link className="block space-y-1 border-l-2 border-transparent p-4 hover:border-brand hover:bg-wash" href={`/messages/${c.id}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold wrap-anywhere"><bdi>{otherParty(c, userId).name}</bdi><TrustBadge tier={c.peerBadge} /></span>
                  {c.unreadCount > 0 && <span key={c.unreadCount} data-motion="replace" className="rounded-full bg-action px-3 py-1 text-xs font-medium text-white tabular-nums">{c.unreadCount} unread</span>}
                </div>
                <p className="text-sm font-medium text-brand wrap-anywhere">{c.listing.title}</p>
                <p className="line-clamp-2 text-ink wrap-anywhere" dir="auto">{c.latestMessage?.body ?? "No messages yet"}</p>
                {c.latestMessage && (
                  <p className="text-xs text-muted">
                    {c.latestMessage.senderId === userId && "You · "}
                    <Time iso={c.latestMessage.createdAt} />
                    {c.latestMessage.deliverySequence === null && " · Not delivered"}
                  </p>
                )}
              </Link>
            </li>
          ))}
        </ul>
        {next && <button className={button} onClick={() => perform(() => load(undefined, next))}>Load older conversations</button>}
      </section>
      <aside className="context-panel task-stack text-sm">
        <h2 className="section-title">Private messages</h2>
        <p>Messages are kept without automatic deletion for rental disputes and safety reviews, including blocked link attempts. Admins can review the full conversation and their access is logged. Assigned reviewers see up to five messages in each case snapshot. Chat is not end-to-end encrypted.</p>
        {(cases.length > 0 || notices.length > 0) && <h3 className="font-semibold">Safety notices and case decisions</h3>}
        {notices.map((n) => <p key={n.id} data-motion="notice">{n.corrected ? "Corrected warning" : "Warning"}: {n.reason}</p>)}
        {cases.some((c) => c.status === "DECIDED" && c.kind !== "APPEAL") && (
          <label>Appeal explanation (visible to the assigned reviewer)
            <textarea className={input} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
        )}
        {cases.map((c) => (
          <div key={c.id} className="space-y-2 border-t border-line pt-3 wrap-anywhere">
            <Link href={`/messages/${c.conversationId}`} className={link}>Case #{c.id}</Link> · {c.kind} · {c.status}
            <p>{c.decision} {c.decisionReason}</p>
            {c.status === "DECIDED" && c.kind !== "APPEAL" && (
              <button className={button} onClick={() => perform(async () => {
                const r = await requestChat<{ caseId: number }>(`/api/chat/cases/${c.id}/appeal`, { reason });
                setFeedback(`Appeal recorded as case #${r.caseId}. A different reviewer is required.`);
                setReason("");
                poll.refresh();
              })}>Appeal or request correction of case #{c.id}</button>
            )}
          </div>
        ))}
        {caseNext && <button className={button} onClick={() => perform(async () => {
          const result = await requestChat<{ cases: OwnCase[]; nextBefore: number | null }>(`/api/chat/cases?limit=20&before=${caseNext}`);
          setCases((old) => mergeById(old, result.cases));
          setCaseNext(result.nextBefore);
        })}>Load older cases</button>}
        {feedback && <p role="status" data-motion="notice">{feedback}</p>}
        <Link href="/customer-service" className={link}>Customer service and rental obligations</Link>
      </aside>
    </div>
  );
}

const linkError = "Remove the web address and send again. Links aren’t allowed in chat.";

// getRandomValues works on local Wi-Fi previews where randomUUID can be unavailable.
function messageKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, "0")).join("");
}

function Receipt({ message, through, latest }: { message: Message; through: number; latest: boolean }) {
  if (message.status === "HELD") return <span>Not delivered — awaiting review</span>;
  if (message.linkBlocked) return <span>Not delivered · Links aren’t allowed</span>;
  if (message.status === "REJECTED") return <span>Not delivered — see the decision in your inbox</span>;
  if (message.deliverySequence === null) return <span>Not delivered</span>;
  return through >= message.deliverySequence ? (
    <svg role="img" data-motion={latest ? "confirm" : undefined} aria-label="Read" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <title>Read</title>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" fill="currentColor" stroke="none" />
    </svg>
  ) : (
    <span title="Sent" data-motion={latest ? "confirm" : undefined}>
      <span className="sr-only">Sent</span>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
        <path d="m4 12 5 5L20 6" />
      </svg>
    </span>
  );
}

function dayLabel(date: Date) {
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return "Today";
  today.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "Yesterday";
  return date.toLocaleDateString(undefined, { dateStyle: "medium" });
}

const chatPalettes = { original: "Original", pastel: "Pink & blue" };

function ChatColors({ value, onChange }: { value: string; onChange: (palette: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button type="button" className={styles.icon} aria-label="Chat colors" title="Chat colors"
        aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
        <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
          <path d="M12 2a10 10 0 1 0 0 20c1.7 0 2.5-1.7 1.6-3.1a2.4 2.4 0 0 1 2-3.7H18c2.4 0 4-1.7 4-4.2 0-5-4.5-9-10-9Z" />
          <g fill="currentColor" stroke="none">
            <circle cx="6.5" cy="12" r="1.4" /><circle cx="9" cy="7.5" r="1.4" />
            <circle cx="14" cy="6.8" r="1.4" /><circle cx="17.5" cy="10.2" r="1.4" />
          </g>
        </svg>
        <span className="hidden text-sm sm:inline">Colors</span>
      </button>
      <dialog ref={dialog} className={`${styles.safety} ${styles.colors}`} aria-labelledby="chat-colors-title">
        <div className="flex items-center justify-between gap-2">
          <h2 id="chat-colors-title" className="section-title">Chat colors</h2>
          <button type="button" className={styles.icon} aria-label="Close" onClick={() => dialog.current?.close()}>✕</button>
        </div>
        {Object.entries(chatPalettes).map(([palette, label]) => (
          <button key={palette} type="button" className={styles.choice} aria-pressed={value === palette}
            onClick={() => { onChange(palette); dialog.current?.close(); }}>
            <span aria-hidden="true" className={styles.swatch} data-palette={palette} />
            {label}
            {value === palette && (
              <svg aria-hidden="true" className="ml-auto text-brand" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
                <path d="m4 12 5 5L20 6" />
              </svg>
            )}
          </button>
        ))}
        <p className="text-sm text-muted">Applies to your chats in this browser. Only you see this choice.</p>
      </dialog>
    </>
  );
}

export function ConversationView({ id, userId }: { id: number; userId: number }) {
  const requestChat = useMemberRequest(userId);
  const [palette, setPalette] = usePreference(`hustlen:chat-colors:${userId}`, "original", Object.keys(chatPalettes));
  const [messages, setMessages] = useState<Message[]>([]);
  const [meta, setMeta] = useState<Conversation | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [content, setContent] = useState("");
  const [booking, setBooking] = useState("");
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const [reportReason, setReportReason] = useState("");
  const [reportId, setReportId] = useState<number | null>(null);
  const reportField = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const draft = useRef<HTMLTextAreaElement>(null);
  const safety = useRef<HTMLDialogElement>(null);
  const positioned = useRef(false);
  const historyAnchor = useRef<{ id: string; offset: number } | null>(null);
  const [showBooking, setShowBooking] = useState(false);
  const [scrolledUp, setScrolledUp] = useState(false);
  const follow = useRef(true);
  const cursor = useRef<number | null>(null);
  const pending = useRef<{ signature: string; key: string } | null>(null);
  const url = `/api/conversations/${id}`;

  const merge = useCallback((incoming: Message[]) => {
    if (!incoming.length) return;
    setMessages((old) => {
      const map = new Map(old.map((m) => [m.id, m]));
      for (const message of incoming) {
        const prior = map.get(message.id);
        if (!prior || prior.updatedSequence < message.updatedSequence) map.set(message.id, message);
      }
      return [...map.values()].sort((a, b) => a.sequence - b.sequence);
    });
  }, []);

  const load = useCallback(async (signal: AbortSignal) => {
    // On reconnect, catch up from the last read receipt if there are older pages.
    // A held message can be released outside the newest page with a new delivery sequence.
    while (!signal.aborted) {
      const initial = cursor.current === null;
      const after = initial ? "" : `&after=${cursor.current}`;
      const r = await requestChat<History>(`${url}/messages?limit=50${after}`, undefined, signal);
      if (signal.aborted) return;
      merge(r.messages);
      setMeta(r.conversation);
      if (initial) setNext(r.nextBefore);
      cursor.current = initial && r.hasMore ? r.conversation.lastReadSequence : r.cursor;
      if (!r.hasMore) break;
    }
  }, [merge, url, requestChat]);

  const poll = useChatPoll(load, 2000);
  const { refresh } = poll;
  const other = meta && otherParty(meta, userId);
  const owner = meta?.owner.id === userId;
  const unread = useMemo(() => messages.flatMap((m) =>
    m.senderId !== userId && m.deliverySequence !== null && m.deliverySequence > (meta?.lastReadSequence ?? 0)
      ? [{ id: m.id, deliverySequence: m.deliverySequence }] : []
  ).sort((a, b) => a.deliverySequence - b.deliverySequence), [messages, meta?.lastReadSequence, userId]);

  const acknowledge = useCallback(async (throughMessageId: number) => {
    await requestChat(`${url}/read`, { throughMessageId });
    window.dispatchEvent(new Event("chat:read"));
    refresh();
  }, [url, refresh, requestChat]);
  const unreadDirection = useReadReceipts(log, meta, unread, acknowledge);

  // Keep the latest message above the composer when the viewport changes
  // or the keyboard opens. Respect a reader who scrolled into the history.
  const loaded = !!meta;
  useLayoutEffect(() => {
    const el = log.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (follow.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [loaded]);

  // Prepending a page can also remove its load button and regroup day labels.
  // Pin the existing row instead of estimating a delta from the scroll height.
  useLayoutEffect(() => {
    const anchor = historyAnchor.current;
    historyAnchor.current = null;
    const el = log.current;
    if (!el || !anchor || follow.current) return;
    const row = el.querySelector<HTMLElement>(`[data-message="${anchor.id}"]`);
    if (row) el.scrollTop = row.offsetTop - anchor.offset;
  }, [messages, next]);

  const latest = messages.at(-1)?.id;
  const firstUnread = unread[0]?.id;
  const caughtUp = loaded && unread.length === meta.unreadCount;
  useLayoutEffect(() => {
    const el = log.current;
    if (!el || !caughtUp) return;
    if (!positioned.current) {
      positioned.current = true;
      const first = el.querySelector<HTMLElement>(`[data-message="${firstUnread}"]`);
      el.scrollTop = first ? first.offsetTop - 28 : el.scrollHeight;
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
    } else if (follow.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [latest, firstUnread, caughtUp]);

  useLayoutEffect(() => {
    const input = draft.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = input.scrollHeight + "px";
  }, [content]);

  function openSafety(messageId: number | null) {
    setReportId(messageId);
    setError("");
    setFeedback("");
    safety.current?.showModal();
    if (messageId) reportField.current?.focus();
  }

  async function perform(action: () => Promise<void>) {
    setError("");
    setFeedback("");
    try { await action(); }
    catch (error) { setError(error instanceof Error ? error.message : "Request failed."); }
  }

  async function send() {
    if (busy || !meta || meta.contactRestricted) return;
    if (!content.trim()) {
      setError("Enter a message before sending.");
      return;
    }
    setBusy(true);
    draft.current?.focus({ preventScroll: true });
    await perform(async () => {
      const signature = JSON.stringify({ content, booking });
      if (pending.current?.signature !== signature) pending.current = { signature, key: messageKey() };
      const { message } = await requestChat<{ message: Message }>(`${url}/messages`, {
        clientMessageId: pending.current.key, body: content, ...(booking ? { bookingId: Number(booking) } : {}),
      });
      follow.current = true;
      merge([message]);
      if (message.linkBlocked) {
        setError(linkError);
        return;
      }
      setContent((current) => current === content ? "" : current);
      pending.current = null;
      if (message.status === "FLAGGED") setFeedback("Message delivered with a safety review flag.");
      if (message.status === "HELD") setFeedback("Message held for review and not delivered.");
    });
    setBusy(false);
  }

  if (!meta || !other) {
    return (
      <div className="task-stack p-5">
        <Link href="/messages" className={link}>← Messages inbox</Link>
        {poll.error ? <p role="alert" data-motion="notice" className="text-danger">{poll.error}</p> : <p role="status" data-motion="progress">Loading conversation…</p>}
      </div>
    );
  }

  const profile = `/profile/${other.id}?role=${owner ? "renter" : "owner"}`;
  return (
    <section aria-label="Conversation" className={styles.thread} data-palette={palette} data-motion="replace">
      <header className={styles.header}>
        <Link href="/messages" className={styles.icon} aria-label="Messages inbox" title="Messages inbox">
          <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 12H4m7-7-7 7 7 7" />
          </svg>
        </Link>
        <div className={styles.avatar} aria-hidden="true">
          {other.name.trim().split(/\s+/).slice(0, 2).map((part) => Array.from(part)[0]).join("").toUpperCase()}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <div className="flex min-w-0 items-center gap-2">
              <h1 className="truncate text-xl font-semibold">
                <Link className="hover:underline" href={profile}><bdi>{other.name}</bdi></Link>
              </h1>
              <span className="shrink-0 text-xs text-muted">{owner ? "Renter" : "Owner"}</span>
            </div>
            <TrustBadge tier={meta.peerBadge} />
          </div>
          <Link href={`/listings/${meta.listing.id}`} className="block truncate text-sm text-brand hover:underline" title={meta.listing.title}>
            <bdi>{meta.listing.title}</bdi>
          </Link>
        </div>
        <ChatColors value={palette} onChange={setPalette} />
        <button className={styles.icon} aria-label="Contact and safety" title="Contact and safety" aria-haspopup="dialog" onClick={() => openSafety(null)}>
          <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
            <path d="m12 2 8 3v6c0 5-4 9-8 11-4-2-8-6-8-11V5Z" />
            <path d="m8 11 3 3 5-5" />
          </svg>
          <span className="hidden text-sm sm:inline">Safety</span>
        </button>
        {meta.handoffs && !meta.contactRestricted && (
          <HandoffTime panel={meta.handoffs} ownerId={meta.owner.id} userId={userId}
            submit={(body) => requestChat(`${url}/handoffs`, body)} refresh={refresh} />
        )}
      </header>
      <div className={styles.canvas}>
        <div
          className={styles.log}
          ref={log}
          tabIndex={0}
          role="region"
          aria-label="Message history"
          onScroll={({ currentTarget: el }) => {
            follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
            setScrolledUp(!follow.current);
          }}
        >
          {next && (
            <button className={styles.older} onClick={() => perform(async () => {
              const r = await requestChat<History>(`${url}/messages?before=${next}&limit=50`);
              const el = log.current;
              const row = el?.querySelector<HTMLElement>("[data-message]");
              if (el && row?.dataset.message) {
                historyAnchor.current = { id: row.dataset.message, offset: row.offsetTop - el.scrollTop };
              }
              follow.current = false;
              merge(r.messages);
              setNext(r.nextBefore);
            })}>Load older messages</button>
          )}
          {!messages.length && !meta.contactRestricted && (
            <div className={styles.empty}>
              <svg aria-hidden="true" width="52" height="52" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round">
                <path d="M17 28H9l-6 5V13a6 6 0 0 1 6-6h16a6 6 0 0 1 6 6v3M10 15h13m-13 6h7" />
                <path d="M24 17h14a6 6 0 0 1 6 6v19l-6-5H24a6 6 0 0 1-6-6v-8a6 6 0 0 1 6-6Z" />
                <path strokeWidth="3" d="M25 27h.1m5.9 0h.1m5.9 0h.1" />
              </svg>
              <h2>Start a conversation</h2>
              <p>{owner ? "Reply here to discuss the listing." : "Ask about available dates, pickup or the condition of this item."}</p>
            </div>
          )}
          <ol aria-label="Conversation messages" aria-live="polite" aria-relevant="additions">
            {messages.map((m, index) => {
              const own = m.senderId === userId;
              const date = new Date(m.createdAt);
              const previous = messages[index - 1];
              const newDay = !previous || date.toDateString() !== new Date(previous.createdAt).toDateString();
              return (
                <li key={m.id}>
                  {newDay && <div className={styles.date}>{dayLabel(date)}</div>}
                  <div className={styles.row} data-message={m.id} data-own={own} data-grouped={!newDay && previous.senderId === m.senderId}>
                    <div className={styles.bubble}>
                      <span className="sr-only">{own ? "You" : other.name}</span>
                      <p className="whitespace-pre-wrap wrap-anywhere" dir="auto">{m.body}</p>
                      {m.bookingId && <Link className="text-sm underline" href={`/bookings/${m.bookingId}`}>Booking #{m.bookingId}</Link>}
                      <div className={styles.stamp}>
                        <time dateTime={m.createdAt} title={date.toLocaleString()}
                          data-receipt={!own && m.deliverySequence !== null && m.deliverySequence > meta.lastReadSequence ? m.id : undefined}>
                          {date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
                        </time>
                        {own && <Receipt message={m} through={meta.otherReadSequence} latest={m.id === latest} />}
                      </div>
                    </div>
                    {!own && (
                      <button type="button" className={styles.flag} aria-label={`Report message #${m.id}`} title="Report message" aria-haspopup="dialog" onClick={() => openSafety(m.id)}>
                        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
                          <path d="M5 22V4c6-5 9 4 15-1v11c-6 5-9-4-15 1" />
                        </svg>
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
        {(scrolledUp || unreadDirection) && (
          <button className={styles.jump} type="button" onClick={() => {
            const el = log.current;
            if (!el) return;
            const first = el.querySelector<HTMLElement>(`[data-message="${firstUnread}"]`);
            if (first && unreadDirection) {
              el.scrollTop = first.offsetTop + first.offsetHeight - el.clientHeight + 28;
            } else {
              el.scrollTop = el.scrollHeight;
            }
          }}>
            <span key={unreadDirection ? meta.unreadCount : 0} className="block tabular-nums" data-motion="replace">
              {unreadDirection ? `${meta.unreadCount} unread ${unreadDirection}` : "Latest ↓"}
            </span>
          </button>
        )}
      </div>

      <footer className={styles.footer} data-development={process.env.NODE_ENV === "development"}>
        <p id="chat-retention" className="px-2 pb-2 text-xs leading-relaxed text-muted">
          Messages are saved. Admins can review the full chat for late returns, missing items or abuse. Access is logged.
        </p>
        {meta.contactRestricted && (
          <p role="status" data-motion="notice" className="px-2 pb-2 text-sm">Free-text contact is restricted. Use <button className={link} onClick={() => openSafety(null)}>Safety options</button> for reports and rental coordination.</p>
        )}
        {(error || poll.error) && <p role="alert" data-motion="notice" className="px-2 pb-2 text-sm text-danger">{error || poll.error}</p>}
        {feedback && <p role="status" data-motion="notice" className="px-2 pb-2 text-sm">{feedback}</p>}
        <form onSubmit={(e) => { e.preventDefault(); void send(); }}>
          {showBooking && (
            <label data-motion="enter" className="mb-2 flex flex-wrap items-center gap-2 text-sm">Optional booking reference
              <input type="number" min="1" className="w-36 rounded-lg border border-line px-3 py-2 text-base"
                value={booking} onChange={(e) => setBooking(e.target.value)} disabled={meta.contactRestricted} />
            </label>
          )}
          <div className={styles.composer}>
            <button type="button" className={styles.icon} aria-expanded={showBooking} disabled={meta.contactRestricted}
              aria-label={showBooking ? "Remove booking reference" : "Add booking reference"}
              title={showBooking ? "Remove booking reference" : "Add booking reference"}
              onClick={() => { setShowBooking(!showBooking); setBooking(""); }}>
              <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M4 12h16M12 4v16" />
              </svg>
            </button>
            <textarea
              ref={draft} aria-label="Message" aria-describedby="chat-retention" rows={1} placeholder="Message" enterKeyHint="send"
              value={content} onChange={(e) => {
                setContent(e.target.value);
                if (error === linkError) setError("");
              }} maxLength={4000}
              required disabled={meta.contactRestricted}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  e.preventDefault();
                  if (!e.repeat && content.trim()) e.currentTarget.form?.requestSubmit();
                }
              }}
            />
            <button className={styles.send} aria-label="Send message" title="Send message" aria-busy={busy} data-motion={busy ? "progress" : undefined} disabled={busy || meta.contactRestricted || !content.trim()}>
              <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round">
                <path d="m3 3 19 9-19 9 3-9Z" /><path d="M6 12h15" />
              </svg>
            </button>
          </div>
        </form>
      </footer>

      <dialog className={styles.safety} aria-labelledby="safety-title" ref={safety}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="section-title" id="safety-title">Contact and safety</h2>
          <button className={styles.icon} aria-label="Close" onClick={() => safety.current?.close()}>✕</button>
        </div>
        {error && <p role="alert" data-motion="notice" className="text-danger">{error}</p>}
        <p>Chat keeps messages and blocked link attempts for safety reviews and rental disputes. Admins can review the full conversation and their access is logged. Assigned reviewers see up to five messages in each case snapshot. Reports and flags do not automatically penalize accounts.</p>
        <button className={button} onClick={() => perform(async () => {
          await requestChat(`${url}/block`, { blocked: !meta.blockedByMe });
          poll.refresh();
        })}>{meta.blockedByMe ? "Unblock contact" : "Block contact"}</button>
        <form className="grid gap-2" onSubmit={(e) => {
          e.preventDefault();
          void perform(async () => {
            const r = await requestChat<{ caseId: number }>(`${url}/report`, { reason: reportReason, ...(reportId ? { messageId: reportId } : {}) });
            setFeedback(`Report saved as case #${r.caseId}.`);
            safety.current?.close();
            setReportReason("");
            setReportId(null);
          });
        }}>
          {reportId && <p>Reporting message #{reportId}</p>}
          <label>Report reason
            <textarea ref={reportField} className={input} value={reportReason} onChange={(e) => setReportReason(e.target.value)} maxLength={1000} required />
          </label>
          <button className={button}>Submit {reportId ? "message" : "conversation"} report</button>
          {reportId && <button type="button" className={link} onClick={() => setReportId(null)}>Report conversation instead</button>}
        </form>
        <form className="grid gap-3 border-t border-line pt-4" onSubmit={(e) => {
          e.preventDefault();
          const reference = new FormData(e.currentTarget).get("booking");
          void perform(async () => {
            const r = await requestChat<{ message: string }>(`${url}/coordination`, { bookingId: Number(reference) });
            setFeedback(r.message);
            safety.current?.close();
          });
        }}>
          <p>Enter the active booking number to ask for help with a return. An assigned reviewer can see up to five of the latest delivered messages tagged with that booking. Use + to attach the booking number when sending a message. No text goes to a blocked participant.</p>
          <label>Booking reference<input type="number" min="1" name="booking" className={input} required /></label>
          <button className={button}>Request rental coordination</button>
        </form>
        <div className="flex flex-wrap gap-4">
          <Link href="/dashboard" className={link}>Existing rentals</Link>
          <Link href="/customer-service" className={link}>Customer service</Link>
        </div>
      </dialog>
    </section>
  );
}
