"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLocale } from "@/components/i18n/locale";
import { practiceText } from "@/lib/i18n/identity-practice";
import { cameraFailureKind, captureCameraPhoto } from "@/lib/still-camera";

type Shot = "card" | "selfie";
type Pictures = Record<Shot, string | null>;
const subscribeReadiness = () => () => {};
const clientReady = () => true;
const serverReady = () => false;
const emptyPictures = (): Pictures => ({ card: null, selfie: null });

function PracticeCamera({ shot, save, cancel }: {
  shot: Shot;
  save: (photo: Blob) => void;
  cancel: () => void;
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
          video: { facingMode: { ideal: shot === "card" ? "environment" : "user" } },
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
  }, [shot, attempt]);

  async function capture() {
    if (!ready || saving || !preview.current) return;
    const current = generation.current;
    setSaving(true);
    try {
      const photo = await captureCameraPhoto(preview.current);
      if (generation.current === current) save(photo);
    } catch {
      if (generation.current === current) setError("captureFailed");
    } finally {
      if (generation.current === current) setSaving(false);
    }
  }

  return <div className="grid gap-3">
    <p>{shot === "card" ? t.cardGuide : t.selfieGuide}</p>
    <video ref={preview} muted playsInline aria-label={t.camera}
      className={error && !ready ? "hidden" : "max-h-80 w-full rounded-xl bg-black object-contain"} />
    {error && <p role="alert" className="text-danger">{t[error]}</p>}
    {!ready && !error && <p role="status">{t.opening}</p>}
    <div className="flex flex-wrap gap-2">
      {ready
        ? <button type="button" className="action-primary" onClick={capture} disabled={saving}>{t.capture}</button>
        : error && <button type="button" className="action-primary" onClick={() => {
          setError(null);
          setSaving(false);
          setAttempt(value => value + 1);
        }}>{t.retry}</button>}
      <button type="button" className="action-secondary" onClick={cancel}>{t.cancelCamera}</button>
    </div>
  </div>;
}

export function IdentityPhotoPractice() {
  const ready = useSyncExternalStore(subscribeReadiness, clientReady, serverReady);
  const { locale } = useLocale();
  const t = practiceText(locale);
  const [stage, setStage] = useState<"idle" | "practice" | "complete">("idle");
  const [camera, setCamera] = useState<Shot | null>(null);
  const [pictures, setPictures] = useState<Pictures>(emptyPictures);
  const urls = useRef<Pictures>(emptyPictures());

  const releasePictures = useCallback(() => {
    for (const url of Object.values(urls.current)) if (url) URL.revokeObjectURL(url);
    urls.current = emptyPictures();
  }, []);
  const leave = useCallback((next: "idle" | "complete") => {
    releasePictures();
    setPictures(emptyPictures());
    setCamera(null);
    setStage(next);
  }, [releasePictures]);
  useEffect(() => {
    const exit = () => leave("idle");
    window.addEventListener("pagehide", exit);
    return () => {
      window.removeEventListener("pagehide", exit);
      releasePictures();
    };
  }, [leave, releasePictures]);
  function captured(slot: Shot, image: Blob) {
    const previous = urls.current[slot];
    const next = { ...urls.current, [slot]: URL.createObjectURL(image) };
    if (previous) URL.revokeObjectURL(previous);
    urls.current = next;
    setPictures(next);
    setCamera(null);
  }

  return <section className="context-panel mb-6 grid gap-4" aria-labelledby="photo-practice-title" lang={locale}>
    <h2 id="photo-practice-title" className="section-title">{stage === "complete" ? t.done : t.title}</h2>
    {stage === "complete" ? <p role="status">{t.result}</p> : <p>{t.intro}</p>}
    {stage !== "practice"
      ? <button className="action-secondary justify-self-start" type="button" disabled={!ready} onClick={() => setStage("practice")}>
        {stage === "complete" ? t.again : t.open}
      </button>
      : <>
        {camera
          ? <PracticeCamera key={camera} shot={camera} save={image => captured(camera, image)} cancel={() => setCamera(null)} />
          : <>
            {(pictures.card || pictures.selfie) && <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              {(["card", "selfie"] as const).map(slot => pictures[slot] && <figure key={slot} className="min-w-0">
                <Image src={pictures[slot]} alt={t[slot]} unoptimized width={400} height={300} className="w-full rounded-lg object-contain" />
                <figcaption className="mt-1">{t[slot]}</figcaption>
                <button type="button" className="action-secondary mt-2" onClick={() => setCamera(slot)}>
                  {slot === "card" ? t.retakeCard : t.retakeSelfie}
                </button>
              </figure>)}
            </div>}
            <p>{!pictures.card ? t.cardGuide : !pictures.selfie ? t.selfieGuide : t.review}</p>
            <button type="button" className="action-primary justify-self-start" onClick={() => {
              if (!pictures.card) setCamera("card");
              else if (!pictures.selfie) setCamera("selfie");
              else leave("complete");
            }}>{!pictures.card ? t.openCard : !pictures.selfie ? t.openSelfie : t.finish}</button>
          </>}
        <button type="button" className="action-secondary justify-self-start" onClick={() => leave("idle")}>{t.exit}</button>
      </>}
  </section>;
}
