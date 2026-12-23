"use client";

import { useEffect, useEffectEvent, useState, type RefObject } from "react";
import { CameraHold, maxDetectorMs, sampleIntervalMs } from "@/lib/identity/camera-hold";
import { captureReferenceFrame, clearFrame } from "@/lib/identity/practice-camera-frames";

export type GuideStep = "card" | "selfie" | "left" | "right";
export type GuideSource = {
  aligned: (video: HTMLVideoElement) => boolean;
  pixels: (video: HTMLVideoElement | HTMLCanvasElement, follow: boolean) => ImageData[];
};
const results = ["missing", "multiple", "too-close", "center-left", "center-right", "move", "recenter", "ready"] as const;
type Position = typeof results[number] | "unavailable" | "checking";
type Guidance = { step: GuideStep; aligned: boolean | null; position: Position; progress: number };

// One sample at a time. The detector never receives an account identifier.
// A hint can trigger the shutter, but never replaces the capture checks.
export function useCameraGuidance(
  preview: RefObject<HTMLVideoElement | null>, running: boolean, step: GuideStep,
  aligned: GuideSource["aligned"], pixels: GuideSource["pixels"],
  onReady: (step: GuideStep, frame: HTMLCanvasElement) => void,
) {
  const [hint, setHint] = useState<Guidance | null>(null);
  const shutter = useEffectEvent(onReady);

  useEffect(() => {
    const video = preview.current;
    if (!running || !video) return;
    const frameNumber = () => video.getVideoPlaybackQuality?.().totalVideoFrames || video.currentTime;
    const track = (video.srcObject as MediaStream | null)?.getVideoTracks()[0];
    const hold = new CameraHold();
    const movement = step === "left" || step === "right";
    let follow = false;
    let disposed = false;
    let stalled = 0;
    let worker: Worker | null = null;
    let timer: number | undefined;
    let manualTimer: number | undefined;
    let timeout: number | undefined;
    let pending: { sampled: number; frame: number; aligned: boolean } | null = null;
    let candidate: HTMLCanvasElement | null = null;

    function reset() {
      hold.reset();
      clearFrame(candidate);
      candidate = null;
      if (pending) pending.aligned = false;
      stalled = 0;
      setHint(null);
    }
    function stop() {
      window.clearTimeout(timer);
      window.clearInterval(manualTimer);
      window.clearTimeout(timeout);
      worker?.terminate();
      worker = null;
      follow = false;
      pending = null;
      clearFrame(candidate);
      candidate = null;
      hold.reset();
    }
    function failed() {
      stop();
      // Document alignment can still guide a manual shot if the detector fails.
      function manual() {
        if (!video || !live()) return;
        let inFrame = false;
        try { inFrame = aligned(video); } catch { /* Await a readable frame. */ }
        setHint(last => last?.step === step && last.position === "unavailable" && last.aligned === inFrame
          ? last : { step, aligned: inFrame, position: "unavailable", progress: 0 });
      }
      manualTimer = window.setInterval(manual, 400);
      manual();
    }
    function live() {
      return !document.hidden && video && !video.paused && !video.ended &&
        video.readyState >= video.HAVE_CURRENT_DATA && track?.readyState === "live" && track.enabled && !track.muted;
    }
    function sample() {
      if (disposed || !worker || !video) return;
      timer = window.setTimeout(sample, sampleIntervalMs);
      if (!live()) return reset();
      if (pending) {
        if (performance.now() - pending.sampled > maxDetectorMs) {
          hold.reset();
          clearFrame(candidate);
          candidate = null;
          setHint(null);
        }
        return;
      }
      let images: ImageData[] = [];
      try {
        const sampled = performance.now();
        const frame = frameNumber();
        if (hold.waitingForFrame(sampled, frame)) return;
        const inFrame = aligned(video);
        if (!inFrame) hold.reset();
        // Framing is available before a cold detector finishes loading.
        setHint(last => last?.step === step && last.aligned === inFrame
          ? last : { step, aligned: inFrame, position: "checking", progress: 0 });
        // Check the exact still that will be passed to the shutter. Never
        // grab a different frame after waiting for the detector to respond.
        if (inFrame && hold.due(sampled)) candidate = captureReferenceFrame(video);
        images = pixels(candidate ?? video, follow);
        pending = { sampled, frame, aligned: inFrame };
        timeout = window.setTimeout(failed, 15000);
        worker.postMessage({
          mode: "guide", step: follow ? "follow" : movement ? "movement" : step,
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
      setHint(null);
      stalled = 0;
      try {
        const current = new Worker("/practice-face/worker.mjs", { type: "module", name: "camera-position" });
        worker = current;
        current.onmessage = ({ data }) => {
          if (current !== worker || disposed || !pending) return;
          if (!results.includes(data)) return failed();
          window.clearTimeout(timeout);
          const shot = pending;
          pending = null;
          if (!live()) return reset();
          // Each new step, retake or resumed tab has its own worker and
          // must provide the starting selfie again before following motion.
          follow = movement && data !== "recenter";
          const now = performance.now();
          // When inference takes longer than a poll, sample again immediately.
          if (now - shot.sampled >= sampleIntervalMs) {
            window.clearTimeout(timer);
            timer = window.setTimeout(sample, 0);
          }
          const progress = hold.observe(shot.sampled, now, shot.frame, shot.aligned && data === "ready", frameNumber());
          // A slow phone may recognize the pose but never receive fresh
          // samples fast enough. Offer manual capture instead of looping.
          stalled = data === "ready" && shot.aligned && progress === 0 ? stalled + 1 : 0;
          if (stalled >= 4) return failed();
          if (candidate && progress === 1) {
            const frame = candidate;
            candidate = null;
            // The next step or busy state will stop this worker. Reset
            // here as well if the capture is synchronously rejected.
            reset();
            shutter(step, frame);
            return;
          }
          clearFrame(candidate);
          candidate = null;
          setHint(last => last?.step === step && last.position === data && last.aligned === shot.aligned &&
            last.progress === progress ? last : { step, position: data, aligned: shot.aligned, progress });
        };
        current.onerror = () => { if (current === worker) failed(); };
      } catch { return failed(); }
      sample();
    }
    function visibility() {
      stop();
      setHint(null);
      start();
    }
    video.addEventListener("pause", reset);
    track?.addEventListener("mute", reset);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", stop);
    queueMicrotask(start);
    return () => {
      disposed = true;
      stop();
      video.removeEventListener("pause", reset);
      track?.removeEventListener("mute", reset);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", stop);
    };
  }, [preview, running, step, aligned, pixels]);

  return running && hint?.step === step ? hint : { step, position: "checking" as const, aligned: null, progress: 0 };
}
