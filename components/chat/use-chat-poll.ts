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
    async function update() {
      if (pending || document.hidden) return;
      pending = true;
      try {
        await load(signal);
        if (!signal.aborted) setError("");
      } catch (error) {
        if (!signal.aborted) {
          setError(error instanceof Error ? error.message : "Unable to refresh messages.");
        }
      } finally {
        pending = false;
      }
    }
    void update();
    const timer = window.setInterval(update, delay);
    document.addEventListener("visibilitychange", update);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [load, delay, revision, enabled]);

  return { error, refresh };
}
