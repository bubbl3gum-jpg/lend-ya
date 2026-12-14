"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale } from "@/components/i18n/locale";
import { practiceText } from "@/lib/i18n/identity-practice";
import { cameraFailureKind } from "@/lib/still-camera";

export function LivePracticeCamera({ shot, guide, action, children, onCapture, cancel, onInterrupt }: {
  shot: "card" | "selfie";
  guide: string;
  action: string;
  children?: ReactNode;
  onCapture: (video: HTMLVideoElement, active: () => boolean) => void | Promise<void>;
  cancel: () => void;
  onInterrupt?: () => void;
}) {
  const { locale } = useLocale();
  const t = practiceText(locale);
  const preview = useRef<HTMLVideoElement>(null);
  const generation = useRef(0);
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ReturnType<typeof cameraFailureKind> | "captureFailed" | null>(null);

  useEffect(() => {
    const video = preview.current!;
    const current = ++generation.current;
    let stream: MediaStream | undefined;
    const interrupted = () => {
      if (generation.current === current) {
        stop();
        setReady(false);
        setError("unavailable");
        onInterrupt?.();
      }
    };
    function stop() {
      ++generation.current;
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

  async function capture() {
    if (!ready || saving || !preview.current) return;
    const current = generation.current;
    setSaving(true);
    setError(null);
    try {
      await onCapture(preview.current, () => generation.current === current);
    } catch {
      if (generation.current === current) setError("captureFailed");
    } finally {
      if (generation.current === current) setSaving(false);
    }
  }

  return <div className="grid min-w-0 gap-3">
    <p>{guide}</p>
    <div className={error && !ready ? "hidden" : children ? "relative mx-auto aspect-[4/3] w-full max-w-[min(100%,68vh)] overflow-hidden rounded-xl bg-black" : ""}>
      <video ref={preview} muted playsInline aria-label={t.camera}
        className={children ? "block size-full object-cover" : "max-h-80 w-full rounded-xl bg-black object-contain"} />
      {children}
    </div>
    {error && <p role="alert" className="text-danger">{t[error]}</p>}
    {!ready && !error && <p role="status">{t.opening}</p>}
    <div className="flex flex-wrap gap-2">
      {ready
        ? <button type="button" className="action-primary" onClick={capture} disabled={saving}>{action}</button>
        : error && <button type="button" className="action-primary" onClick={() => {
          setError(null);
          setSaving(false);
          setAttempt(value => value + 1);
        }}>{t.retry}</button>}
      <button type="button" className="action-secondary" onClick={cancel}>{t.cancelCamera}</button>
    </div>
  </div>;
}
