"use client";

import { useEffect, useState } from "react";
import { AdminPanel, StatusBadge } from "@/components/admin/ui";
import { formatRentalTime } from "@/lib/booking-time";
import { chatRequest } from "./participant";

type Conversation = {
  id: number; listingId: number; ownerId: number; borrowerId: number;
  listing: { title: string }; owner: { name: string }; borrower: { name: string };
  lastActivityAt: string;
};
type Directory = { conversations: Conversation[]; nextBefore: number | null };
type Transcript = {
  messages: {
    id: number; senderId: number; body: string; status: string;
    bookingId: number | null; createdAt: string;
  }[];
  nextBefore: number | null;
};

const api = "/api/admin/chat/logs";
const field = "mt-1 block w-full rounded-lg border border-line bg-surface p-2 text-base";
const button = "action-secondary justify-center text-sm disabled:opacity-50";

export function ChatLogs({ adminId }: { adminId: number }) {
  const [query, setQuery] = useState(new URLSearchParams());
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [selected, setSelected] = useState<Conversation | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    chatRequest<Directory>(`${api}?${query}`, undefined, signal, adminId)
      .then((page) => { if (!signal.aborted) setDirectory(page); })
      .catch((e) => { if (!signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [adminId, query]);

  function search(params: URLSearchParams) {
    setDirectory(null);
    setError("");
    setSelected(null);
    setQuery(params);
  }

  if (selected) return (
    <TranscriptView adminId={adminId} conversation={selected} close={() => setSelected(null)} />
  );

  return (
    <AdminPanel title="Find a conversation">
      <form key={query.toString()} className="flex flex-wrap items-end gap-3 text-sm" onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const params = new URLSearchParams();
        for (const key of ["bookingId", "conversationId"]) {
          const value = form.get(key);
          if (value) params.set(key, String(value));
        }
        search(params);
      }}>
        <label>Booking number
          <input name="bookingId" type="number" min="1" max="2147483647" defaultValue={query.get("bookingId") ?? ""} className={field} />
        </label>
        <label>Conversation number
          <input name="conversationId" type="number" min="1" max="2147483647" defaultValue={query.get("conversationId") ?? ""} className={field} />
        </label>
        <button className="action-primary">Search</button>
        <button type="reset" className={button} onClick={() => search(new URLSearchParams())}>Show all</button>
      </form>
      <p className="my-3 text-sm text-muted">Booking search shows the full conversation for that item and both participants. It may cover other bookings.</p>
      {error && <p role="alert" className="text-danger">{error}</p>}
      {!directory && !error && <p role="status">Finding conversations…</p>}
      {directory && !directory.conversations.length && <p role="status">No matching conversations.</p>}
      <ul className="divide-y divide-line">
        {directory?.conversations.map(c => (
          <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
            <div className="min-w-0 wrap-anywhere">
              <p className="font-semibold">Chat #{c.id} · {c.listing.title} (listing #{c.listingId})</p>
              <p className="text-sm">Owner {c.owner.name} (#{c.ownerId}) · Renter {c.borrower.name} (#{c.borrowerId})</p>
              <p className="text-sm text-muted">Last activity {formatRentalTime(c.lastActivityAt)}</p>
            </div>
            <button className={button} onClick={() => setSelected(c)}>Review chat #{c.id}</button>
          </li>
        ))}
      </ul>
      {directory?.nextBefore && <button className={button} onClick={() => {
        const params = new URLSearchParams(query);
        params.set("before", String(directory.nextBefore));
        search(params);
      }}>Older conversations</button>}
    </AdminPanel>
  );
}

function TranscriptView({ adminId, conversation, close }: {
  adminId: number; conversation: Conversation; close: () => void;
}) {
  const [purpose, setPurpose] = useState("");
  const [page, setPage] = useState<Transcript | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    // Discard the transcript if the browser parks this document in its back/forward cache.
    window.addEventListener("pagehide", close);
    return () => window.removeEventListener("pagehide", close);
  }, [close]);

  async function read(before?: number) {
    setPage(null);
    setError("");
    setBusy(true);
    try {
      const result = await chatRequest<Transcript>(api, {
        conversationId: conversation.id, purpose, before,
      }, undefined, adminId);
      setPage(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to open the chat log.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AdminPanel title={`Chat #${conversation.id} · ${conversation.listing.title}`}>
      <p className="text-sm wrap-anywhere">
        Owner {conversation.owner.name} (#{conversation.ownerId}) · Renter {conversation.borrower.name} (#{conversation.borrowerId})
      </p>
      <form className="my-4 flex flex-wrap items-end gap-3 text-sm" onSubmit={e => {
        e.preventDefault();
        void read();
      }}>
        <label>Review reason
          <select className={field} required disabled={busy} value={purpose} onChange={e => {
            setPurpose(e.target.value);
            setPage(null);
            setError("");
          }}>
            <option value="">Choose a reason</option>
            <option value="LATE_RETURN">Late return</option>
            <option value="NON_RETURN">Item not returned</option>
            <option value="CHAT_ABUSE">Chat abuse</option>
          </select>
        </label>
        <button className="action-primary disabled:opacity-50" disabled={busy || !purpose}>
          {page ? "Latest messages" : "View messages"}
        </button>
        <button type="button" className={button} onClick={close}>Close chat log</button>
      </form>
      {busy && <p role="status">Opening messages…</p>}
      {error && <p role="alert" className="text-danger">{error}</p>}
      {page && <>
        <p className="mb-3 text-sm text-muted">Messages appear in the order sent. Held and rejected messages were withheld from the recipient.</p>
        {page.nextBefore && <button className={button} onClick={() => void read(page.nextBefore!)}>Older messages</button>}
        {!page.messages.length && <p>No messages recorded.</p>}
        <ol className="divide-y divide-line" aria-label="Chat log">
          {page.messages.map(m => (
            <li key={m.id} className="space-y-2 py-4">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <strong>{m.senderId === conversation.ownerId ? "Owner" : "Renter"} #{m.senderId}</strong>
                <StatusBadge status={m.status} />
                <time dateTime={m.createdAt}>{formatRentalTime(m.createdAt, "en-US", "second")}</time>
                <span>Message #{m.id}{m.bookingId && ` · Booking #${m.bookingId}`}</span>
              </div>
              <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">{m.body}</p>
            </li>
          ))}
        </ol>
      </>}
    </AdminPanel>
  );
}
