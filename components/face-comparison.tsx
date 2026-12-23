"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useLocale } from "@/components/i18n/locale";
import { FaceCheckDetails } from "./face-check-details";
import { LivePracticeCamera } from "./live-practice-camera";
import { documentInFrame } from "@/lib/identity/document-continuity";
import { comparisonText } from "@/lib/i18n/face-comparison";
import {
  clearFrame, cropFrame, faceRect, guides, heldPortraitRect, jpegPhoto, photoDocuments,
  portraitPixels, type PhotoDocument,
} from "@/lib/identity/practice-camera-frames";

type Stage = "idle" | "consent" | "card" | "selfie-ready" | "selfie" | "review" | "complete";
type Direction = "left" | "right";
type Feedback = keyof ReturnType<typeof comparisonText>;

function PhotoPreview({ frame, label }: { frame: RefObject<HTMLCanvasElement | null>; label: string }) {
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
  return <figure className="min-w-0"><canvas ref={dest} aria-label={label} role="img" className="w-full transform-none scale-none rounded-lg" />
    <figcaption>{label}</figcaption></figure>;
}
function inFrame(first: HTMLCanvasElement, held: HTMLCanvasElement | HTMLVideoElement | null, boxes: ReturnType<typeof guides>) {
  const original = cropFrame(first, boxes.card);
  let second: HTMLCanvasElement | undefined;
  try {
    if (held) second = cropFrame(held, boxes.held);
    return documentInFrame(original, second);
  } finally { clearFrame(original); clearFrame(second ?? null); }
}
function releasePixels(pixels: ImageData) {
  // A worker may already have taken ownership of the underlying buffer.
  if (pixels.data.byteLength) pixels.data.fill(0);
}

export function FaceComparison({ onboardingStep, savePhotosAvailable = false, accountPhotos, registration }: {
  onboardingStep?: string;
  savePhotosAvailable?: boolean;
  accountPhotos?: "saved" | { step: string };
  registration?: {
    submit: (body: FormData, signal: AbortSignal) => Promise<Response>;
    back: () => void;
  };
}) {
  const [optIn, setOptIn] = useState(false);
  const [progress, setProgress] = useState<"saving" | "saved" | "photosSaved" | "retry" | null>(null);
  const [savedHere, setSavedHere] = useState(false);
  const alreadySaved = accountPhotos === "saved" || savedHere;
  const redo = typeof accountPhotos === "object" && !alreadySaved;
  const uploadStep = savePhotosAvailable && !alreadySaved
    ? onboardingStep ?? (redo ? accountPhotos.step : undefined) : undefined;
  const requiredStorage = !!registration || !!(onboardingStep && uploadStep);
  const savePhotos = requiredStorage || (!!uploadStep && optIn);
  const initialStage = registration ? "consent" : "idle";
  async function rememberStep() {
    setProgress("saving");
    try {
      const response = await fetch("/api/account/photo-onboarding", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ step: onboardingStep }),
      });
      setProgress(response.status === 204 ? "saved" : "retry");
    } catch {
      setProgress("retry");
    }
  }
  const { locale } = useLocale();
  const t = comparisonText(locale);
  const [stage, setStage] = useState<Stage>(initialStage);
  const [consent, setConsent] = useState(false);
  const [kind, setKind] = useState<PhotoDocument | null>(null);
  const [mirrorSelfie, setMirrorSelfie] = useState(true);
  const [vertical, setVertical] = useState(false);
  const boxes = guides(kind ?? "national", vertical);
  const [direction, setDirection] = useState<Direction | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  // A server or registration failure must not overwrite what the device actually checked.
  const [localResult, setLocalResult] = useState<Feedback | null>(null);
  const [busy, setBusy] = useState<"checking" | "checkingHeld" | "motionBusy" | "comparing" | "uploading" | null>(null);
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
    setLocalResult(null);
    setConsent(false);
    setOptIn(false);
    setKind(null);
    setVertical(false);
    setBusy(null);
    setFeedback(null);
    setDirection(null);
    setStage(next === "idle" ? initialStage : next);
  }, [clearCaptures, initialStage]);
  useEffect(() => {
    const exit = () => leave("idle");
    window.addEventListener("pagehide", exit);
    return () => { window.removeEventListener("pagehide", exit); clearCaptures(); };
  }, [leave, clearCaptures]);

  // Both automatic and manual shots must pass the same document checks.
  const checkFraming = useCallback((video: HTMLVideoElement) => {
    if (!kind) return false;
    // Only the frontal selfie is kept. Once it contains the same ID, the
    // disposable movement frame just needs to show the same person moving.
    if (direction) return true;
    const rects = guides(kind, vertical);
    if (stage === "card") {
      const crop = cropFrame(video, rects.card);
      try { return documentInFrame(crop); }
      finally { clearFrame(crop); }
    }
    const aligned = !!card.current && inFrame(card.current, video, rects);
    if (aligned) setFeedback(previous => previous === "sameCardRetry" ? null : previous);
    return aligned;
  }, [kind, vertical, stage, direction]);

  const previewPixels = useCallback((video: HTMLVideoElement | HTMLCanvasElement, follow: boolean) => {
    if (stage === "card" && kind) return [portraitPixels(video, guides(kind, vertical).card)];
    if (!direction || !center.current || follow) return [portraitPixels(video, faceRect)];
    const before = portraitPixels(center.current, faceRect);
    try { return [before, portraitPixels(video, faceRect)]; }
    catch (error) { releasePixels(before); throw error; }
  }, [stage, kind, vertical, direction]);

  function beginCapture(next: "card" | "selfie") {
    interrupt();
    setLocalResult(null);
    setFeedback(null);
    setStage(next);
  }
  function cancelCapture() {
    interrupt();
    setFeedback(null);
    setStage(card.current && selfie.current ? "review" : card.current ? "selfie-ready" : "consent");
  }
  async function capture(shot: HTMLCanvasElement, active: () => boolean) {
    if (!consent || !kind || operation.current) { clearFrame(shot); return; }
    const controller = new AbortController();
    cancelOperation();
    operation.current = controller;
    const current = () => active() && !controller.signal.aborted;
    let frame: HTMLCanvasElement | null = shot;
    setFeedback(null);
    try {
      if (stage === "card") {
        if (!inFrame(frame, null, boxes)) {
          if (current()) setFeedback("firstCardRetry");
          return;
        }
        setBusy("checking");
        const { checkDocumentPortrait } = await import("@/lib/identity/practice-face-comparison");
        if (!current()) return;
        const image = portraitPixels(frame, boxes.card);
        let portrait;
        try { portrait = await checkDocumentPortrait(image, controller.signal); }
        finally { releasePixels(image); }
        if (!current()) return;
        if (portrait !== "portrait") { setFeedback(portrait); return; }
        clearFrame(card.current);
        card.current = frame;
        frame = null;
        setStage(selfie.current ? "review" : "selfie-ready");
        return;
      }
      if (stage !== "selfie" || !card.current) return;
      if ((!direction || !center.current) && !inFrame(card.current, frame, boxes)) {
        if (current()) { interrupt(); setFeedback("sameCardRetry"); }
        return;
      }
      if (!current()) return;
      const { checkHeldPortrait, evaluatePracticeChallenge, randomPracticeDirection } =
        await import("@/lib/identity/practice-face-comparison");
      if (!current()) return;
      if (!direction || !center.current) {
        // Check the actual selfie before asking for movement, even on a manual shot.
        setBusy("checkingHeld");
        const image = portraitPixels(frame, heldPortraitRect(boxes.held));
        let portrait;
        try { portrait = await checkHeldPortrait(image, controller.signal); }
        finally { releasePixels(image); }
        if (!current()) return;
        if (portrait !== "portrait") { setFeedback(portrait); return; }
        clearFrame(center.current);
        center.current = frame;
        frame = null;
        setDirection(randomPracticeDirection());
        return;
      }
      setBusy("motionBusy");
      const inputs: ImageData[] = [];
      let observed;
      try {
        inputs.push(portraitPixels(center.current, faceRect));
        inputs.push(portraitPixels(frame, faceRect));
        observed = await evaluatePracticeChallenge(inputs[0], inputs[1], direction, controller.signal);
      } finally { inputs.forEach(releasePixels); }
      if (!current()) return;
      if (observed !== "moved") { interrupt(); setFeedback("motionRetry"); return; }
      // Compare and display the front-facing selfie. The movement frame is discarded.
      clearFrame(selfie.current);
      selfie.current = center.current;
      center.current = null;
      setDirection(null);
      setStage("review");
    } catch {
      if (current()) { interrupt(); setFeedback("unavailable"); }
    } finally {
      clearFrame(frame);
      if (operation.current === controller) { operation.current = null; setBusy(null); }
    }
  }
  async function compare() {
    if (!consent || !kind || !card.current || !selfie.current || busy || operation.current) return;
    // A retaken ID must still correspond to the one in the retained selfie.
    if (!inFrame(card.current, selfie.current, boxes)) { setFeedback("sameCardRetry"); return; }
    const controller = new AbortController();
    operation.current = controller;
    setBusy("comparing");
    setLocalResult(null);
    setFeedback(null);
    const inputs: ImageData[] = [];
    try {
      const { comparePracticePortraits } = await import("@/lib/identity/practice-face-comparison");
      if (controller.signal.aborted) return;
      inputs.push(portraitPixels(card.current, boxes.card));
      inputs.push(portraitPixels(selfie.current, faceRect));
      inputs.push(portraitPixels(selfie.current, heldPortraitRect(boxes.held)));
      const verdict = await comparePracticePortraits(inputs[0], inputs[1], controller.signal, inputs[2], savePhotos);
      inputs.splice(0).forEach(releasePixels);
      if (controller.signal.aborted) return;
      setLocalResult(verdict);
      if (verdict !== "similar") { setFeedback(verdict); return; }
      if (savePhotos) {
        const failed = registration ? "registrationFailed" : "photoFailed";
        // A stalled upload must not trap the user on the review screen.
        const timeout = window.setTimeout(() => {
          if (!controller.signal.aborted) {
            controller.abort();
            setFeedback(failed);
            setBusy(null);
            operation.current = null;
          }
        }, 60_000);
        try {
          const [idPhoto, selfiePhoto] = await Promise.all([
            jpegPhoto(card.current, controller.signal), jpegPhoto(selfie.current, controller.signal),
          ]);
          if (controller.signal.aborted) return;
          const body = new FormData();
          body.append("consent", registration ? "signup-required-v1" : "account-lifetime-v1");
          body.append("kind", kind);
          body.append("vertical", String(vertical));
          body.append("idPhoto", idPhoto, "id.jpg");
          body.append("selfie", selfiePhoto, "selfie.jpg");
          setBusy("uploading");
          if (!registration && uploadStep) body.append("step", uploadStep);
          const response = registration ? await registration.submit(body, controller.signal) : await fetch("/api/account/photo-onboarding", {
            method: "POST", body, signal: controller.signal, redirect: "error", credentials: "same-origin",
          });
          if (controller.signal.aborted) return;
          if (response.status !== (registration ? 201 : 204)) {
            if (response.status === 403 || response.status === 401) setFeedback("photoExpired");
            else if (response.status === 429) setFeedback("photoLimit");
            else if (registration && response.status === 503) setFeedback("unavailable");
            else if (response.status === 409) setFeedback(registration ? "emailTaken" : "alreadyComplete");
            else setFeedback(response.status === 422 ? "photoRetake" : failed);
            return;
          }
          setSavedHere(true);
          setProgress("photosSaved");
          leave("complete");
          if (registration) window.location.replace("/dashboard");
        } catch {
          if (!controller.signal.aborted) setFeedback(failed);
        } finally {
          window.clearTimeout(timeout);
        }
        return;
      }
      setProgress(null);
      leave("complete");
      if (onboardingStep) await rememberStep();
    } catch {
      if (!controller.signal.aborted) {
        setFeedback("unavailable");
        setLocalResult("unavailable");
      }
    }
    finally {
      inputs.forEach(releasePixels);
      if (operation.current === controller) { operation.current = null; setBusy(null); }
    }
  }

  const step = stage === "review" ? 4 : direction ? 3 : stage === "selfie" || stage === "selfie-ready" ? 2 : 1;
  const title = stage === "complete" ? t.done : stage === "card" ? t.cardTitle : stage === "selfie-ready" ? t.cardCaptured :
    stage === "selfie" ? direction ? t.moveTitle : t.selfieTitle : stage === "review" ? t.reviewTitle : t.title;
  const usingCamera = stage === "card" || stage === "selfie";
  return <section data-testid="face-comparison" lang={locale} aria-labelledby="face-check-title"
    className="context-panel @container mb-6 grid min-w-0 gap-4">
    {stage !== "idle" && stage !== "complete" &&
      <ol className="face-steps grid grid-cols-4 gap-2" aria-label={t.steps}>
        {[t.stepId, t.stepSelfie, t.stepMove, t.stepReview].map((label, index) =>
          <li key={label} aria-current={index + 1 === step ? "step" : undefined}
            className={"border-t-[3px] pt-1.5 text-xs @min-[28rem]:text-sm " +
              (index + 1 === step ? "border-brand font-bold text-brand" : index < step ? "border-brand text-brand" : "border-line text-muted")}>
            <span aria-hidden="true">{index + 1 < step ? "✓" : index + 1} </span>{label}
          </li>)}
      </ol>}
    <div className="flex flex-wrap items-center justify-between gap-x-4">
      <h2 id="face-check-title" className="section-title" aria-live="polite">{title}</h2>
      {stage === "selfie" && <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm font-semibold">
        <input type="checkbox" checked={mirrorSelfie} onChange={e => setMirrorSelfie(e.target.checked)} />
        {t.mirror}
      </label>}
    </div>
    {stage === "idle" && <>
      {alreadySaved && <div className="border-l-2 border-brand pl-3">
        <p className="font-semibold">{t.savedTitle}</p>
        <p className="text-sm">{t.savedNote}</p>
      </div>}
      {redo && <p>{t.redoIntro}</p>}
      <p>{t.intro}</p>
      {onboardingStep && uploadStep && <p>{t.storageIntro}</p>}
      <p className="text-sm text-[var(--muted-ink)]">{t.limits}</p>
    </>}
    {stage === "complete" && <>
      <p role="status" data-motion="confirm">{progress === "photosSaved" ? t.photosSaved : redo ? t.deviceOnly : t.success}</p>
      <FaceCheckDetails t={t} result="similar" />
    </>}
    {stage === "complete" && onboardingStep && <>
      {progress === "saving" && <p role="status">{locale === "zh-TW" ? "儲存中…" : "Saving your progress…"}</p>}
      {progress === "retry" && <div role="alert">
        <p>{locale === "zh-TW" ? "無法儲存進度，請重試或重新登入。" : "Couldn’t save your progress. Try again or sign back in."}</p>
        <button type="button" className="action-secondary" onClick={rememberStep}>{locale === "zh-TW" ? "重試" : "Retry"}</button>
      </div>}
      {(progress === "saved" || progress === "photosSaved") && <button type="button" className="action-primary justify-self-start"
        onClick={() => window.location.reload()}>{locale === "zh-TW" ? "繼續" : "Continue"}</button>}
    </>}
    {(stage === "idle" || (stage === "complete" && !onboardingStep && !registration)) &&
      <button type="button" className="action-primary justify-self-start" onClick={() => setStage("consent")}>
        {redo ? t.redo : alreadySaved ? t.localOnly : t.open}
      </button>}
    {stage === "consent" && <>
      {requiredStorage && <div id="signup-photo-notice" className="space-y-2 border-l-2 border-brand pl-3">
        <p className="font-semibold">{registration ? t.signupStorageIntro : t.storageIntro}</p>
        <p className="text-sm">{t.storageTerms}</p>
      </div>}
      {registration && <p className="text-sm">{t.intro}</p>}
      <fieldset className="face-documents grid gap-3 sm:grid-cols-2">
        <legend className="mb-3 font-semibold">{t.choose}</legend>
        {photoDocuments.map(id => <label key={id}
          className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-[var(--rule)] bg-[var(--sheet)] px-4 py-3 has-checked:border-[var(--accent)]">
          <input type="radio" name="document" value={id} checked={kind === id} onChange={() => {
            setKind(id); setVertical(false);
          }} />{t[id]}
        </label>)}
      </fieldset>
      {kind === "student" && <label className="flex items-center gap-2">
        <input type="checkbox" checked={vertical} onChange={e => setVertical(e.target.checked)} />{t.vertical}
      </label>}
      <label className="flex items-start gap-3">
        <input type="checkbox" className="mt-1" autoComplete="off" required checked={consent}
          aria-describedby={requiredStorage ? "signup-photo-notice" : undefined} onChange={e => setConsent(e.target.checked)} />
        <span>{requiredStorage ? t.requiredConsent : uploadStep ? t.deviceConsent : t.consent} {onboardingStep && t.recorded}</span>
      </label>
      {uploadStep && !requiredStorage && <label className="flex items-start gap-3 rounded-xl border border-line p-4">
        <input type="checkbox" autoComplete="off" className="mt-1" checked={optIn} onChange={e => setOptIn(e.target.checked)} />
        <span>
          <strong className="block">{t.storageConsent}</strong>
          <span className="text-sm text-[var(--muted-ink)]">{t.storageTerms}</span>
        </span>
      </label>}
      <button type="button" className="action-primary justify-self-start disabled:opacity-60"
        disabled={!kind || !consent} onClick={() => beginCapture("card")}>{t.cardOpen}</button>
    </>}
    {stage === "selfie-ready" && <>
      <p data-motion="replace">{t.nextSelfie}</p>
      <div className="max-w-sm"><PhotoPreview frame={card} label={t.card} /></div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="action-primary" onClick={() => beginCapture("selfie")}>{t.selfieOpen}</button>
        <button type="button" className="action-secondary" onClick={() => beginCapture("card")}>{t.retakeCard}</button>
      </div>
    </>}
    {usingCamera && <div data-direction={direction ?? undefined}>
      <LivePracticeCamera key={stage} shot={stage} mirrored={stage === "selfie" && mirrorSelfie} onInterrupt={interrupt} cancel={cancelCapture} onCapture={capture}
        direction={direction} idBox={stage === "card" ? boxes.card : boxes.held}
        checkFraming={checkFraming} pixels={previewPixels} restart={() => beginCapture("selfie")}
        busy={busy && t[busy]} feedback={feedback && t[feedback]} manualOnly={feedback === "unavailable"}
        guide={stage === "card" ? (kind === "passport" ? t.passportGuide : t.cardGuide) : direction ? t.moveGuide : mirrorSelfie ? t.mirroredSelfie : t.selfieGuide}
        action={stage === "card" ? t.cardTake : direction ? t.move : t.neutral} />
    </div>}
    {stage === "review" && <>
      <p>{feedback && feedback !== "unavailable" && localResult !== "similar" ? t.reviewRetry : t.review}</p>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <PhotoPreview frame={card} label={t.card} /><PhotoPreview frame={selfie} label={t.selfie} />
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="action-primary" data-motion={busy ? "progress" : undefined} disabled={!!busy} onClick={compare}>
          {registration ? t.compareAndCreate : savePhotos ? t.compareAndSave : t.compare}
        </button>
        <button type="button" className="action-secondary" disabled={!!busy} onClick={() => beginCapture("card")}>{t.retakeCard}</button>
        <button type="button" className="action-secondary" disabled={!!busy} onClick={() => beginCapture("selfie")}>{t.retakeSelfie}</button>
      </div>
    </>}
    {!usingCamera && busy && <p role="status">{t[busy]}</p>}
    {!usingCamera && feedback && <p className="font-medium text-danger" role="alert">{t[feedback]}</p>}
    {stage === "review" && feedback && <FaceCheckDetails t={t} result={localResult ?? feedback} />}
    {stage !== "idle" && stage !== "complete" && <button type="button" className="min-h-10 justify-self-start text-sm underline"
      disabled={busy === "uploading"} onClick={() => { leave("idle"); registration?.back(); }}>
      {registration ? t.backToDetails : t.exit}
    </button>}
  </section>;
}
