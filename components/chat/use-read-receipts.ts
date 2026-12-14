import { useEffect, useRef, useState, type RefObject } from "react";

type Receipt = { id: number; deliverySequence: number };
type ReadState = { unreadCount: number; contactRestricted: boolean };

// The API saves one cumulative cursor in delivery order. A held message may
// be released much later than its neighbours in the chronological transcript.
export function useReadReceipts(
  log: RefObject<HTMLElement | null>,
  state: ReadState | null,
  unread: Receipt[],
  acknowledge: (id: number) => Promise<void>,
) {
  const seen = useRef(new Set<number>());
  const saving = useRef(false);
  const saved = useRef(0);
  const [offscreen, setOffscreen] = useState<{ id: number; direction: string } | null>(null);

  useEffect(() => {
    const container = log.current;
    if (!container || !state || state.contactRestricted || !state.unreadCount) {
      seen.current.clear();
      return;
    }
    // Do not skip any unread deliveries while catching up across pages.
    if (unread.length !== state.unreadCount) return;
    const observed = seen.current;
    const markers = container.querySelectorAll<HTMLElement>("[data-receipt]");
    const visible = new Set<Element>();
    let timer: number;

    async function check() {
      if (document.hidden || !document.hasFocus() || document.querySelector("dialog[open]")) return;
      const viewport = window.visualViewport;
      for (const marker of markers) {
        if (!visible.has(marker)) continue;
        const bounds = marker.getBoundingClientRect();
        if (viewport && (bounds.bottom > viewport.offsetTop + viewport.height || bounds.top < viewport.offsetTop)) continue;
        observed.add(Number(marker.dataset.receipt));
      }
      if (saving.current) return;
      let through: Receipt | undefined;
      for (const message of unread) {
        if (!observed.has(message.id)) break;
        through = message;
      }
      if (!through || through.deliverySequence <= saved.current) return;
      saving.current = true;
      try {
        await acknowledge(through.id);
        saved.current = through.deliverySequence;
        for (const message of unread) {
          if (message.deliverySequence <= saved.current) observed.delete(message.id);
        }
      } catch {
        // A fresh history poll retries a failed receipt. Never predict read state.
      } finally {
        saving.current = false;
      }
    }

    function schedule() {
      window.clearTimeout(timer);
      timer = window.setTimeout(check, 200);
    }

    // Observe the end of the bubble, including clipping by the scroll container
    // and browser viewport. Scrolling past a message briefly does not count.
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.intersectionRatio >= 0.99) visible.add(entry.target);
        else visible.delete(entry.target);
        const id = Number((entry.target as HTMLElement).dataset.receipt);
        if (id === unread[0].id) {
          const above = entry.boundingClientRect.top < container.getBoundingClientRect().top;
          setOffscreen(visible.has(entry.target) ? null : { id, direction: above ? "↑" : "↓" });
        }
      }
      schedule();
    }, { threshold: 0.99 });
    markers.forEach((marker) => observer.observe(marker));
    window.addEventListener("focus", schedule);
    document.addEventListener("visibilitychange", schedule);
    document.addEventListener("close", schedule, true);
    window.visualViewport?.addEventListener("resize", schedule);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
      window.removeEventListener("focus", schedule);
      document.removeEventListener("visibilitychange", schedule);
      document.removeEventListener("close", schedule, true);
      window.visualViewport?.removeEventListener("resize", schedule);
    };
  }, [log, state, unread, acknowledge]);

  return !state?.contactRestricted && offscreen && offscreen.id === unread[0]?.id
    ? offscreen.direction : null;
}
