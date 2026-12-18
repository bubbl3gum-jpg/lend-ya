"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale } from "@/components/i18n/locale";
import { comparisonText } from "@/lib/i18n/face-comparison";
import { practiceText } from "@/lib/i18n/identity-practice";
import { cameraFailureKind } from "@/lib/still-camera";
import { captureReferenceFrame, clearFrame, faceRect, type FrameRect } from "@/lib/identity/practice-camera-frames";
import { useCameraGuidance, type GuideSource } from "./use-camera-guidance";

type Words = ReturnType<typeof comparisonText>;
type Hint = ReturnType<typeof useCameraGuidance>;

// Inference and captures always use camera coordinates. Only the live preview,
// guides and coaching directions switch to mirror coordinates.
function previewBox(rect: FrameRect, mirrored: boolean): FrameRect {
  return mirrored ? { ...rect, x: 800 - rect.x - rect.w } : rect;
}

function instruction(t: Words, { step, position, aligned }: Hint, mirrored: boolean) {
  const card = step === "card";
  if (position === "multiple") return card ? t["multiple-card"] : t["multiple-selfie"];
  if (position === "too-close") return t.tooClose;
  if (position === "recenter") return t.recenter;
  if (aligned === false) return card ? t.alignCard : t.adjust;
  if (position === "unavailable") return t.manual;
  if (position === "missing") return card ? t.missingCard : t.missingFace;
  if (position === "center-left") return t.centerLeft;
  if (position === "center-right") return t.centerRight;
  if (position === "move" && (step === "left" || step === "right")) {
    if (mirrored) return step === "left" ? t.leanLeft : t.leanRight;
    return t[step];
  }
  if (!aligned || position === "checking") return t.looking;
  return card ? t.takeCard : step === "selfie" ? t.takeSelfie : t.takeMove;
}

function CameraGuide({ rect, label, good }: { rect: FrameRect; label: string; good: boolean }) {
  return <span aria-hidden="true"
    className={"pointer-events-none absolute rounded-lg border-2 outline outline-1 outline-black/80 " +
      (good ? "border-emerald-300" : "border-white")}
    style={{ left: rect.x / 8 + "%", top: rect.y / 6 + "%", width: rect.w / 8 + "%", height: rect.h / 6 + "%" }}>
    <span className={"absolute -left-0.5 bottom-full whitespace-nowrap rounded-t px-1.5 text-xs font-semibold text-white " +
      (good ? "bg-emerald-900" : "bg-black/90")}>{good && "✓ "}{label}</span>
  </span>;
}

export function LivePracticeCamera({ shot, guide, action, onCapture, cancel, onInterrupt, checkFraming, pixels,
  direction: rawDirection, idBox, busy, feedback, manualOnly, restart, mirrored }: {
  mirrored: boolean;
  shot: "card" | "selfie";
  guide: string;
  action: string;
  direction: "left" | "right" | null;
  idBox: FrameRect;
  busy: string | null;
  manualOnly: boolean;
  feedback: string | null;
  restart: () => void;
  onCapture: (frame: HTMLCanvasElement, active: () => boolean) => void | Promise<void>;
  cancel: () => void;
  onInterrupt: () => void;
  checkFraming: GuideSource["aligned"];
  pixels: GuideSource["pixels"];
}) {
  const { locale } = useLocale();
  const t = practiceText(locale);
  const hints = comparisonText(locale);
  const preview = useRef<HTMLVideoElement>(null);
  const generation = useRef(0);
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ReturnType<typeof cameraFailureKind> | "captureFailed" | null>(null);
  const inFlight = useRef(false);
  const rawHint = useCameraGuidance(preview, ready && !saving && !busy && !manualOnly && !error, rawDirection ?? shot, checkFraming, pixels,
    (step, frame) => {
      if (manualOnly || error || step !== (rawDirection ?? shot)) clearFrame(frame);
      else void capture(frame);
    });
  const direction = !rawDirection || !mirrored ? rawDirection : rawDirection === "left" ? "right" : "left";
  const hint: Hint = mirrored ? {
    ...rawHint,
    step: direction ?? shot,
    position: rawHint.position === "center-left" ? "center-right" :
      rawHint.position === "center-right" ? "center-left" : rawHint.position,
  } : rawHint;
  const faceBox = previewBox(faceRect, mirrored);
  const positioned = hint.position === "ready";
  // Further movement cannot repair a missing or off-center starting selfie.
  const needsRestart = !!direction && hint.position === "recenter";
  const linedUp = positioned && hint.aligned;
  const checking = hint.position === "checking" && hint.aligned !== false;
  let title = hints.adjustTitle;
  if (needsRestart) title = hints.restart;
  else if (checking) title = hints.looking;
  else if (hint.position === "unavailable") title = hints.manualTitle;
  else if (hint.aligned && hint.position === "move") title = direction === "left" ? hints.moveLeft : hints.moveRight;
  else if (linedUp) title = shot === "card" ? hints.readyCard : direction ? hints.readyMove : hints.readySelfie;

  useEffect(() => {
    const video = preview.current!;
    const current = ++generation.current;
    let stream: MediaStream | undefined;
    const interrupted = () => {
      if (generation.current === current) {
        stop();
        setReady(false);
        setError("unavailable");
        onInterrupt();
      }
    };
    function stop() {
      ++generation.current;
      inFlight.current = false;
      for (const track of stream?.getTracks() ?? []) {
        track.removeEventListener("ended", interrupted);
        track.stop();
      }
      video.srcObject = null;
    }
    async function start() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1920 }, height: { ideal: 1440 }, facingMode: { ideal: shot === "card" ? "environment" : "user" } },
          audio: false,
        });
        if (generation.current !== current) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        stream.getVideoTracks().forEach(track => track.addEventListener("ended", interrupted));
        video.srcObject = stream;
        await video.play();
        if (generation.current === current) setReady(true);
      } catch (cause) {
        if (generation.current === current) {
          stop();
          setReady(false);
          setError(cameraFailureKind(cause));
        }
      }
    }
    // React may replay mount effects in development. Only the still-mounted
    // camera should request permission and reserve the physical device.
    queueMicrotask(() => {
      if (generation.current === current) void start();
    });
    window.addEventListener("pagehide", stop);
    return () => {
      window.removeEventListener("pagehide", stop);
      stop();
    };
  }, [shot, attempt, onInterrupt]);

  async function capture(frame?: HTMLCanvasElement) {
    if (!ready || saving || busy || inFlight.current || !preview.current?.srcObject || document.hidden) {
      clearFrame(frame ?? null);
      return;
    }
    inFlight.current = true;
    const current = generation.current;
    setSaving(true);
    setError(null);
    try {
      await onCapture(frame ?? captureReferenceFrame(preview.current), () => generation.current === current);
    } catch {
      if (generation.current === current) setError("captureFailed");
    } finally {
      if (generation.current === current) {
        inFlight.current = false;
        setSaving(false);
      }
    }
  }

  return <div className="grid min-w-0 items-start gap-4 @min-[42rem]:grid-cols-[minmax(0,1.85fr)_minmax(15rem,1fr)] @min-[42rem]:gap-6">
    <div className={error && !ready ? "hidden" : "relative mx-auto aspect-[4/3] w-full max-w-[min(100%,70vh)] overflow-hidden rounded-xl bg-black"}>
      <video ref={preview} muted playsInline aria-label={t.camera} className="block size-full transform-none scale-none object-cover"
        style={mirrored ? { transform: "scaleX(-1)" } : undefined} />
      {!direction && <CameraGuide rect={previewBox(idBox, mirrored)} label={shot === "card" ? hints.card : hints.held}
        good={!!hint.aligned && (shot !== "card" || positioned)} />}
      {shot === "selfie" && <CameraGuide rect={faceBox} label={hints.person} good={positioned} />}
      {linedUp && <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[2.5%] max-h-2 bg-black/60">
        <div className="h-full bg-emerald-300 motion-safe:transition-[width] motion-safe:duration-200"
          style={{ width: hint.progress * 100 + "%" }} />
      </div>}
      {direction && !busy && !needsRestart && <span aria-hidden="true"
        style={{ left: (faceBox.x + faceBox.w / 2) / 8 + "%" }}
        className="absolute bottom-[3%] flex h-[10%] max-h-12 -translate-x-1/2 items-center justify-center rounded-full bg-black/85 px-5 text-xl leading-none font-bold text-white sm:text-2xl">
        {linedUp ? "✓" : direction === "left" ? "←" : "→"}
      </span>}
    </div>
    <div className={"grid min-w-0 gap-3 " + (error && !ready ? "col-span-full" : "")}>
      {!busy && !needsRestart && <p className="@min-[42rem]:min-h-[4.65em]">{direction && linedUp ? hints.holdGuide : guide}</p>}
      {error && <p role="alert" className="text-danger">{t[error]}</p>}
      {!ready && !error && <p role="status">{t.opening}</p>}
      {ready && !error && !manualOnly && (busy
        ? <p role="status" className="rounded-xl bg-surface p-4 font-semibold text-brand">{busy}</p>
        : <div role="status" aria-atomic="true" data-testid="camera-coach"
            data-state={!needsRestart && hint.aligned === false ? "adjust" : hint.position}
            className="grid content-start gap-1 rounded-xl border border-line bg-surface p-3 text-sm @min-[42rem]:min-h-32">
            <p className={"font-semibold " + (linedUp ? "text-brand" : "text-[var(--clay)]")}>
              {shot === "selfie" && !direction && hint.aligned && <span className="text-brand">{hints.aligned} · </span>}
              {title}
            </p>
            {!checking && <p>{instruction(hints, hint, mirrored)}</p>}
          </div>)}
      {feedback && <p className="text-sm font-medium text-danger" role="alert">{feedback}</p>}
      {ready && needsRestart && <button type="button" className="action-primary" onClick={restart}>{hints.restart}</button>}
      {ready
        ? !needsRestart && <button type="button" className="action-primary disabled:opacity-60" onClick={() => void capture()} disabled={saving || !!busy}>{action}</button>
        : error && <button type="button" className="action-primary" onClick={() => {
          setError(null);
          setSaving(false);
          setAttempt(value => value + 1);
        }}>{t.retry}</button>}
      <div className="flex flex-wrap items-center justify-center gap-x-5 text-sm">
        {direction && !saving && !needsRestart && <button type="button" className="min-h-10 underline" onClick={restart}>{hints.restart}</button>}
        <button type="button" className="min-h-10 underline" onClick={cancel}>{t.cancelCamera}</button>
      </div>
    </div>
  </div>;
}
