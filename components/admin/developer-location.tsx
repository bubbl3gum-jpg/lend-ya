"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { GRACE_MINUTES, TEST_PICKUP_MINUTES, TEST_RETURN_MINUTES, TEST_RECOVERY_MINUTES } from "@/lib/trust/policy";
import type { LocationMode } from "@/lib/professor-workspace";

export function DeveloperLocation({ initial, staging, timing }: { initial: LocationMode; staging?: boolean; timing?: boolean }) {
  const [mode, setMode] = useState<LocationMode | null>(initial);
  const [busy, setBusy] = useState(false);
  const changing = useRef(false);
  const requestId = useRef(0);
  const sync = useCallback(async (previous?: LocationMode) => {
    if (changing.current) return;
    const id = ++requestId.current;
    if (previous) {
      changing.current = true;
      setBusy(true);
    }
    try {
      const response = await fetch("/api/admin/locations/developer-mode", {
        cache: "no-store",
        ...(previous && {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Demo-Location": "1" },
          body: JSON.stringify({ enabled: !previous.enabled, revision: previous.revision }),
        }),
      });
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (id === requestId.current) setMode(result);
    } catch {
      if (id === requestId.current) setMode(null);
    } finally {
      if (previous) {
        changing.current = false;
        setBusy(false);
      }
    }
  }, []);

  useEffect(() => {
    const refresh = () => void sync();
    void Promise.resolve().then(refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
    };
  }, [sync]);

  return (
    <section aria-label="Developer Mode" className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-line bg-surface p-5 sm:p-6">
      <div className="max-w-xl">
        <p className="text-xs font-semibold uppercase tracking-widest text-muted">{staging ? "Private staging" : "Professor demo"} · Meetup location{timing && " and timing"}</p>
        <h2 className="my-1 text-xl font-semibold">Developer Mode</h2>
        <p id="developer-location-info" role="status" className="text-sm leading-6">
          {!mode ? "Couldn’t confirm the setting. Refresh before continuing."
            : mode.enabled
              ? "Either participant can set a temporary meeting point at pickup or return. Switching off clears all test locations and requires fresh check-ins at the agreed stations."
              : "Bookings use their agreed MRT stations. Switch on to let participants test handoffs where they are. Both check-ins and the QR scan are still required."}
          {timing && mode && (
            <>
              <span className="mt-2 block font-medium">
                New pickups keep the {GRACE_MINUTES}-minute check-in deadline even in Developer Mode.
                Simulated check-ins don’t count as verified arrivals for automatic cancellation.
              </span>
              <span className="mt-2 block">{mode.enabled
                ? `Older pickup reviews open after ${TEST_PICKUP_MINUTES} minute. Return reports, new return chats and Admin review open after ${TEST_RETURN_MINUTES} minutes. After a confirmed renter no-show, simulated late fees start in ${TEST_RECOVERY_MINUTES} minutes.`
                : `Older pickup reviews and return reviews open after ${GRACE_MINUTES} minutes. Switching on shortens these waits and the late-fee grace period for new decisions.`}
                {" "}Saved decisions keep their original deadlines.
              </span>
            </>
          )}
        </p>
      </div>
      {mode ? (
        <button type="button" role="switch" aria-label="Developer Mode" aria-checked={mode.enabled}
          aria-describedby="developer-location-info" disabled={busy} onClick={() => void sync(mode)}
          className={`flex min-h-12 min-w-28 items-center justify-center gap-3 rounded-full border px-4 font-semibold disabled:opacity-70 ${mode.enabled ? "border-transparent bg-action text-white" : "border-line bg-canvas text-ink"}`}>
          <span aria-hidden="true" className={`flex h-6 w-10 rounded-full p-1 ${mode.enabled ? "justify-end bg-white/30" : "bg-current/20"}`}>
            <span className="size-4 rounded-full bg-current" />
          </span>
          {busy ? "Saving…" : mode.enabled ? "ON" : "OFF"}
        </button>
      ) : <button type="button" className="action-secondary" onClick={() => void sync()}>Refresh</button>}
    </section>
  );
}
