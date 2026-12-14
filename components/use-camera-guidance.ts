"use client";

import { useEffect, useState, type RefObject } from "react";

export type GuideStep = "card" | "selfie" | "left" | "right";
export type GuideSource = {
  aligned: (video: HTMLVideoElement) => boolean;
  pixels: (video: HTMLVideoElement) => ImageData[];
};
const results = ["missing", "multiple", "too-close", "center-left", "center-right", "move", "recenter", "ready"] as const;
type Position = typeof results[number] | "unavailable" | "checking";
type Guidance = { step: GuideStep; aligned: boolean | null; position: Position };

// Hints are disposable. A capture always checks the clicked frame independently.
// The detector sees one sample at a time and never receives an account identifier.
export function useCameraGuidance(
  preview: RefObject<HTMLVideoElement | null>, running: boolean, step: GuideStep,
  aligned: GuideSource["aligned"], pixels: GuideSource["pixels"],
) {
  const [hint, setHint] = useState<Guidance | null>(null);

  useEffect(() => {
    const video = preview.current;
    if (!running || !video) return;
    let disposed = false;
    let worker: Worker | null = null;
    let timer: number | undefined;
    let timeout: number | undefined;
    let waiting = false;
    let position: Position = "checking";

    function stop() {
      window.clearInterval(timer);
      window.clearTimeout(timeout);
      worker?.terminate();
      worker = null;
      waiting = false;
    }
    function failed() {
      window.clearTimeout(timeout);
      worker?.terminate();
      worker = null;
      waiting = false;
      position = "unavailable";
    }
    function sample() {
      if (disposed || document.hidden || !video || video.readyState < video.HAVE_CURRENT_DATA) return;
      let inFrame = false;
      try { inFrame = aligned(video); } catch { /* Camera may be switching. */ }
      setHint(last => last?.step === step && last.position === position && last.aligned === inFrame
        ? last : { step, position, aligned: inFrame });
      if (!worker || waiting) return;
      let images: ImageData[] = [];
      try {
        images = pixels(video);
        const movement = step === "left" || step === "right";
        waiting = true;
        timeout = window.setTimeout(failed, 15000);
        worker.postMessage({
          mode: "guide", step: movement ? "movement" : step,
          direction: movement ? step : undefined, images,
        }, images.map(image => image.data.buffer));
      } catch {
        failed();
      } finally {
        for (const image of images) if (image.data.byteLength) image.data.fill(0);
      }
    }
    function start() {
      if (disposed || document.hidden) return;
      position = "checking";
      try {
        const current = new Worker("/practice-face/worker.mjs", { type: "module", name: "camera-position" });
        worker = current;
        current.onmessage = ({ data }) => {
          if (current !== worker || disposed) return;
          if (!results.includes(data)) return failed();
          window.clearTimeout(timeout);
          position = data;
          waiting = false;
          setHint(last => last?.step === step && last.position !== position ? { ...last, position } : last);
        };
        current.onerror = () => { if (current === worker) failed(); };
      } catch { failed(); }
      sample();
      timer = window.setInterval(sample, 400);
    }
    function visibility() {
      stop();
      setHint(null);
      start();
    }
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", stop);
    queueMicrotask(start);
    return () => {
      disposed = true;
      stop();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", stop);
    };
  }, [preview, running, step, aligned, pixels]);

  return running && hint?.step === step ? hint : { step, position: "checking" as const, aligned: null };
}
