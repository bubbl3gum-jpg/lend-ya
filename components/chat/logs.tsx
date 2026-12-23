"use client";

import { useEffect, useRef, useState } from "react";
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

type Review = {
  conversation: Conversation;
  before?: number;
  page?: Transcript;
  error?: string;
};

const api = "/api/admin/chat/logs";
const field = "mt-1 block w-full rounded-lg border border-line bg-surface p-2 text-base";
const button = "action-secondary justify-center text-sm disabled:opacity-50";

export function ChatLogs({ adminId, lookupOnly = false }: { adminId: number; lookupOnly?: boolean }) {
  // Opening the moderation page alone should not fetch a directory of members.
  const [query, setQuery] = useState<URLSearchParams | null>(() => lookupOnly ? null : new URLSearchParams());
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const pending = useRef<AbortController | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    const { signal } = controller;
    chatRequest<Directory>(`${api}?${query}`, undefined, signal, adminId)
      .then((page) => { if (!signal.aborted) setDirectory(page); })
      .catch((e) => { if (!signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [adminId, query]);

  function search(params: URLSearchParams | null) {
    setDirectory(null);
    setError("");
    setQuery(params);
  }

  function close() {
    pending.current?.abort();
    pending.current = null;
    setReview(null);
  }

  useEffect(() => {
    window.addEventListener("pagehide", close);
    return () => {
      window.removeEventListener("pagehide", close);
      pending.current?.abort();
    };
  }, []);

  // Only explicit clicks fetch messages. A render or a directory search must
  // never open a transcript or add an extra audit entry.
  async function read(conversation: Conversation, before?: number) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setReview({ conversation, before });
    try {
      const page = await chatRequest<Transcript>(api, {
        conversationId: conversation.id, before,
      }, controller.signal, adminId);
      if (!controller.signal.aborted) setReview({ conversation, page });
    } catch (e) {
      if (!controller.signal.aborted) setReview({
        conversation, before, error: e instanceof Error ? e.message : "Unable to open the chat log.",
      });
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }

  if (review) return (
    <TranscriptView review={review} read={before => void read(review.conversation, before)} close={close} />
  );

  return (
    <AdminPanel title="Find a conversation">
      {lookupOnly && (
        <p className="mb-4 text-sm text-muted">Enter a booking or conversation number. Only opening a chat reveals its messages. Each page you read is logged. Your own conversations are excluded.</p>
      )}
      <form key={query?.toString() ?? "idle"} className="flex flex-wrap items-end gap-3 text-sm" onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const params = new URLSearchParams();
        for (const key of ["bookingId", "conversationId"]) {
          const value = form.get(key);
          if (value) params.set(key, String(value));
        }
        if (lookupOnly && !params.size) {
          setError("Enter a booking or conversation number.");
          return;
        }
        search(params);
      }}>
        <label>Booking number
          <input name="bookingId" type="number" min="1" max="2147483647" defaultValue={query?.get("bookingId") ?? ""} className={field} />
        </label>
        <label>Conversation number
          <input name="conversationId" type="number" min="1" max="2147483647" defaultValue={query?.get("conversationId") ?? ""} className={field} />
        </label>
        <button className="action-primary">Search</button>
        <button type="reset" className={button} onClick={() => search(lookupOnly ? null : new URLSearchParams())}>
          {lookupOnly ? "Clear" : "Show all"}
        </button>
      </form>
      <p className="my-3 text-sm text-muted">Booking search shows the full conversation for that item and both participants. It may cover other bookings.</p>
      {error && <p role="alert" data-motion="notice" className="text-danger">{error}</p>}
      {query && !directory && !error && <p role="status" data-motion="progress">Finding conversations…</p>}
      {directory && !directory.conversations.length && <p role="status" data-motion="notice">No matching conversations.</p>}
      <ul className="divide-y divide-line">
        {directory?.conversations.map(c => (
          <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
            <div className="min-w-0 wrap-anywhere">
              <p className="font-semibold">Chat #{c.id} · {c.listing.title} (listing #{c.listingId})</p>
              <p className="text-sm">Owner {c.owner.name} (#{c.ownerId}) · Renter {c.borrower.name} (#{c.borrowerId})</p>
              <p className="text-sm text-muted">Last activity {formatRentalTime(c.lastActivityAt)}</p>
            </div>
            <button className={button} onClick={() => void read(c)}>Review chat #{c.id}</button>
          </li>
        ))}
      </ul>
      {directory?.nextBefore && <button className={button} onClick={() => {
        const params = new URLSearchParams(query ?? undefined);
        params.set("before", String(directory.nextBefore));
        search(params);
      }}>Older conversations</button>}
    </AdminPanel>
  );
}

function TranscriptView({ review, read, close }: {
  review: Review; read: (before?: number) => void; close: () => void;
}) {
  const { conversation, page, error } = review;
  return (
    <AdminPanel title={`Chat #${conversation.id} · ${conversation.listing.title}`}>
      <p className="text-sm wrap-anywhere">
        Owner {conversation.owner.name} (#{conversation.ownerId}) · Renter {conversation.borrower.name} (#{conversation.borrowerId})
      </p>
      <div className="my-4 flex flex-wrap items-center gap-3 text-sm">
        <button type="button" className={button} onClick={close}>Close chat log</button>
        {page && <button type="button" className={button} onClick={() => read()}>Latest messages</button>}
        {error && <button type="button" className={button} onClick={() => read(review.before)}>Retry</button>}
      </div>
      {!page && !error && <p role="status" data-motion="progress">Opening messages…</p>}
      {error && <p role="alert" data-motion="notice" className="text-danger">{error}</p>}
      {page && <>
        <p className="mb-3 text-sm text-muted">Messages appear in the order sent. Held and rejected messages were withheld from the recipient.</p>
        {page.nextBefore && <button className={button} onClick={() => read(page.nextBefore!)}>Older messages</button>}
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
