"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useLocale } from "@/components/i18n/locale";
import { LivePracticeCamera } from "./live-practice-camera";
import { PracticeSampleCard } from "./practice-sample-card";
import { checkPracticeCardFrames, newPracticeCardMarker } from "@/lib/practice-sample-card";
import { samplePortraitText } from "@/lib/i18n/sample-portrait-practice";
import {
  captureReferenceFrame, cardRect, clearFrame, cropPracticeFrame, faceRect, heldRect,
  portraitPixels, portraitRect, type FrameRect,
} from "@/lib/identity/practice-camera-frames";

type Stage = "idle" | "consent" | "card" | "selfie-ready" | "selfie" | "review" | "complete";
type Direction = "left" | "right";
type Feedback = keyof ReturnType<typeof samplePortraitText>;

function CameraGuide({ rect, label }: { rect: FrameRect; label?: string }) {
  return <span aria-hidden="true" className="pointer-events-none absolute rounded border-2 border-white outline outline-1 outline-black"
    style={{ left: `${rect.x / 8}%`, top: `${rect.y / 6}%`, width: `${rect.w / 8}%`, height: `${rect.h / 6}%` }}>
    {label && <span className="absolute bottom-full left-0 whitespace-nowrap rounded-sm bg-black px-1 text-xs text-white">{label}</span>}
  </span>;
}
function PracticePreview({ frame, label }: { frame: RefObject<HTMLCanvasElement | null>; label: string }) {
  const dest = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = dest.current!;
    const source = frame.current;
    if (!source) return;
    canvas.width = source.width;
    canvas.height = source.height;
    canvas.getContext("2d")?.drawImage(source, 0, 0);
    return () => clearFrame(canvas);
  }, [frame]);
  return <figure className="min-w-0"><canvas ref={dest} aria-label={label} role="img" className="w-full rounded-lg" />
    <figcaption>{label}</figcaption></figure>;
}
async function cardPresent(first: HTMLCanvasElement, held: HTMLCanvasElement | null, marker: string) {
  const originalCrop = cropPracticeFrame(first, cardRect);
  const heldCrop = held ? cropPracticeFrame(held, heldRect) : originalCrop;
  try { return await checkPracticeCardFrames(originalCrop, heldCrop, marker); }
  finally {
    clearFrame(originalCrop);
    if (heldCrop !== originalCrop) clearFrame(heldCrop);
  }
}
function releasePixels(pixels: ImageData) {
  // A worker may already have taken ownership of the underlying buffer.
  if (pixels.data.byteLength) pixels.data.fill(0);
}

export function SamplePortraitPractice({ onboardingStep }: { onboardingStep?: string }) {
  const [progress, setProgress] = useState<"saving" | "saved" | "retry" | null>(null);
  async function rememberStep() {
    setProgress("saving");
    try {
      const response = await fetch("/api/account/portrait-practice", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ step: onboardingStep }),
      });
      setProgress(response.status === 204 ? "saved" : "retry");
    } catch {
      setProgress("retry");
    }
  }
  const { locale } = useLocale();
  const t = samplePortraitText(locale);
  const [stage, setStage] = useState<Stage>("idle");
  const [consent, setConsent] = useState(false);
  const [marker, setMarker] = useState("");
  const [direction, setDirection] = useState<Direction | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [busy, setBusy] = useState<"motionBusy" | "comparing" | null>(null);
  const card = useRef<HTMLCanvasElement | null>(null);
  const selfie = useRef<HTMLCanvasElement | null>(null);
  const center = useRef<HTMLCanvasElement | null>(null);
  const operation = useRef<AbortController | null>(null);

  const cancelOperation = useCallback(() => {
    operation.current?.abort();
    operation.current = null;
  }, []);
  const interrupt = useCallback(() => {
    cancelOperation();
    clearFrame(center.current);
    center.current = null;
    setDirection(null);
    setBusy(null);
  }, [cancelOperation]);
  const clearCaptures = useCallback(() => {
    cancelOperation();
    for (const ref of [card, selfie, center]) { clearFrame(ref.current); ref.current = null; }
  }, [cancelOperation]);
  const leave = useCallback((next: "idle" | "complete") => {
    clearCaptures();
    setConsent(false);
    setMarker("");
    setBusy(null);
    setFeedback(null);
    setDirection(null);
    setStage(next);
  }, [clearCaptures]);
  useEffect(() => {
    const exit = () => leave("idle");
    window.addEventListener("pagehide", exit);
    return () => { window.removeEventListener("pagehide", exit); clearCaptures(); };
  }, [leave, clearCaptures]);

  function beginCapture(next: "card" | "selfie") {
    interrupt();
    setFeedback(null);
    setStage(next);
  }
  function cancelCapture() {
    interrupt();
    setFeedback(null);
    setStage(card.current && selfie.current ? "review" : card.current ? "selfie-ready" : "consent");
  }
  async function capture(video: HTMLVideoElement, active: () => boolean) {
    if (!consent || !marker) return;
    const controller = new AbortController();
    cancelOperation();
    operation.current = controller;
    const current = () => active() && !controller.signal.aborted;
    let frame: HTMLCanvasElement | null = captureReferenceFrame(video);
    setFeedback(null);
    try {
      if (stage === "card") {
        if (!await cardPresent(frame, null, marker)) {
          if (current()) setFeedback("firstCardRetry");
          return;
        }
        if (!current()) return;
        clearFrame(card.current);
        card.current = frame;
        frame = null;
        setStage(selfie.current ? "review" : "selfie-ready");
        return;
      }
      if (stage !== "selfie" || !card.current) return;
      if (!await cardPresent(card.current, frame, marker)) {
        if (current()) { interrupt(); setFeedback("sameCardRetry"); }
        return;
      }
      if (!current()) return;
      const { evaluatePracticeChallenge, randomPracticeDirection } = await import("@/lib/identity/practice-face-comparison");
      if (!current()) return;
      if (!direction || !center.current) {
        clearFrame(center.current);
        center.current = frame;
        frame = null;
        setDirection(randomPracticeDirection());
        return;
      }
      setBusy("motionBusy");
      const before = portraitPixels(center.current, faceRect);
      const after = portraitPixels(frame, faceRect);
      let observed;
      try { observed = await evaluatePracticeChallenge(before, after, direction, controller.signal); }
      finally { releasePixels(before); releasePixels(after); }
      if (!current()) return;
      clearFrame(center.current);
      center.current = null;
      setDirection(null);
      if (observed !== "moved") { setFeedback("motionRetry"); return; }
      clearFrame(selfie.current);
      selfie.current = frame;
      frame = null;
      setStage("review");
    } catch {
      if (current()) { interrupt(); setFeedback("unavailable"); }
    } finally {
      clearFrame(frame);
      if (operation.current === controller) { operation.current = null; setBusy(null); }
    }
  }
  async function compare() {
    if (!consent || !card.current || !selfie.current || busy || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy("comparing");
    setFeedback(null);
    const inputs: ImageData[] = [];
    try {
      const { comparePracticePortraits } = await import("@/lib/identity/practice-face-comparison");
      if (controller.signal.aborted) return;
      inputs.push(portraitPixels(card.current, portraitRect(cardRect)));
      inputs.push(portraitPixels(selfie.current, faceRect));
      inputs.push(portraitPixels(selfie.current, portraitRect(heldRect)));
      const verdict = await comparePracticePortraits(inputs[0], inputs[1], controller.signal, inputs[2]);
      if (controller.signal.aborted) return;
      if (verdict === "similar") {
        leave("complete");
        if (onboardingStep) await rememberStep();
      }
      else setFeedback(verdict);
    } catch { if (!controller.signal.aborted) setFeedback("unavailable"); }
    finally {
      inputs.forEach(releasePixels);
      if (operation.current === controller) { operation.current = null; setBusy(null); }
    }
  }

  return <section data-testid="portrait-practice" lang={locale} aria-labelledby="sample-portrait-title" className="context-panel mb-6 grid gap-4">
    <h2 id="sample-portrait-title" className="section-title">{stage === "complete" ? t.done : t.title}</h2>
    {(stage === "idle" || stage === "consent") && <p>{t.intro}</p>}
    {stage === "idle" && <p>{t.limits}</p>}
    {stage === "complete" && <p role="status">{t.success}</p>}
    {stage === "complete" && onboardingStep && <>
      {progress === "saving" && <p role="status">{locale === "zh-TW" ? "儲存中…" : "Saving your progress…"}</p>}
      {progress === "retry" && <div role="alert">
        <p>{locale === "zh-TW" ? "無法儲存進度，請重試或重新登入。" : "Couldn’t save your progress. Try again or sign back in."}</p>
        <button type="button" className="action-secondary" onClick={rememberStep}>{locale === "zh-TW" ? "重試" : "Retry"}</button>
      </div>}
      {progress === "saved" && <button type="button" className="action-primary justify-self-start"
        onClick={() => window.location.reload()}>{locale === "zh-TW" ? "繼續" : "Continue"}</button>}
    </>}
    {(stage === "idle" || (stage === "complete" && !onboardingStep)) && <button type="button" className={onboardingStep ? "action-primary justify-self-start" : "action-secondary justify-self-start"} onClick={() => {
      setMarker(newPracticeCardMarker()); setStage("consent");
    }}>{t.open}</button>}
    {stage === "consent" && <>
      <PracticeSampleCard marker={marker} />
      <label className="flex items-start gap-2"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />{t.consent}</label>
      <button type="button" className="action-primary justify-self-start" disabled={!consent} onClick={() => beginCapture("card")}>{t.cardOpen}</button>
    </>}
    {stage === "selfie-ready" && <>
      <div className="max-w-sm"><PracticePreview frame={card} label={t.card} /></div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="action-primary" onClick={() => beginCapture("selfie")}>{t.selfieOpen}</button>
        <button type="button" className="action-secondary" onClick={() => beginCapture("card")}>{t.retakeCard}</button>
      </div>
    </>}
    {(stage === "card" || stage === "selfie") && <div data-direction={direction ?? undefined}>
      <LivePracticeCamera key={stage} shot={stage} onInterrupt={interrupt} cancel={cancelCapture} onCapture={capture}
        guide={stage === "card" ? t.cardGuide : direction ? t[direction] : t.selfieGuide}
        action={stage === "card" ? t.cardTake : direction ? t.move : t.neutral}>
        {stage === "card" ? <><CameraGuide rect={cardRect} label={t.card} /><CameraGuide rect={portraitRect(cardRect)} /></> :
          <><CameraGuide rect={faceRect} label={t.person} /><CameraGuide rect={heldRect} label={t.held} /><CameraGuide rect={portraitRect(heldRect)} /></>}
      </LivePracticeCamera>
    </div>}
    {stage === "review" && <>
      <p>{t.review}</p>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <PracticePreview frame={card} label={t.card} /><PracticePreview frame={selfie} label={t.held} />
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="action-primary" disabled={!!busy} onClick={compare}>{t.compare}</button>
        <button type="button" className="action-secondary" disabled={!!busy} onClick={() => beginCapture("card")}>{t.retakeCard}</button>
        <button type="button" className="action-secondary" disabled={!!busy} onClick={() => beginCapture("selfie")}>{t.retakeSelfie}</button>
      </div>
    </>}
    {busy && <p role="status">{t[busy]}</p>}
    {feedback && <p role="alert">{t[feedback]}</p>}
    {stage !== "idle" && stage !== "complete" && <button type="button" className="action-secondary justify-self-start" onClick={() => leave("idle")}>{t.exit}</button>}
  </section>;
}
