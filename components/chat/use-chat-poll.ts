import { useCallback, useEffect, useState } from "react";

// One in-flight read per view. Refresh on return, and stop on navigation.
export function useChatPoll(load: (signal: AbortSignal) => Promise<void>, delay: number, enabled = true) {
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    let pending = false;
    let timer: number | undefined;
    let retryDelay = delay;
    async function update() {
      window.clearTimeout(timer);
      if (signal.aborted || pending || document.hidden) return;
      pending = true;
      try {
        await load(signal);
        retryDelay = delay;
        if (!signal.aborted) setError("");
      } catch (error) {
        if (!signal.aborted) {
          retryDelay = Math.min(30_000, retryDelay * 2);
          setError(error instanceof Error ? error.message : "Unable to refresh messages.");
        }
      } finally {
        pending = false;
        // Leave room for other requests on a slow connection. On visibility
        // return the event below refreshes immediately, even during backoff.
        if (!signal.aborted && !document.hidden) {
          timer = window.setTimeout(update, retryDelay);
        }
      }
    }
    void update();
    document.addEventListener("visibilitychange", update);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [load, delay, revision, enabled]);

  return { error, refresh };
}
