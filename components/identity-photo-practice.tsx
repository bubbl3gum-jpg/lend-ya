"use client";

import Image from "next/image";
import { SamplePortraitPractice } from "./sample-portrait-practice";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLocale } from "@/components/i18n/locale";
import { practiceText } from "@/lib/i18n/identity-practice";
import { LivePracticeCamera } from "./live-practice-camera";
import { captureCameraPhoto } from "@/lib/still-camera";

type Shot = "card" | "selfie";
type Pictures = Record<Shot, string | null>;
const subscribeReadiness = () => () => {};
const clientReady = () => true;
const serverReady = () => false;
const emptyPictures = (): Pictures => ({ card: null, selfie: null });

export function IdentityPhotoPractice({ portraitPracticeAvailable = false }: { portraitPracticeAvailable?: boolean }) {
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

  return <><section className="context-panel mb-6 grid gap-4" aria-labelledby="photo-practice-title" lang={locale}>
    <h2 id="photo-practice-title" className="section-title">{stage === "complete" ? t.done : t.title}</h2>
    {stage === "complete" ? <p role="status">{t.result}</p> : <p>{t.intro}</p>}
    {stage !== "practice"
      ? <button className="action-secondary justify-self-start" type="button" disabled={!ready} onClick={() => setStage("practice")}>
        {stage === "complete" ? t.again : t.open}
      </button>
      : <>
        {camera
          ? <LivePracticeCamera key={camera} shot={camera} guide={camera === "card" ? t.cardGuide : t.selfieGuide} action={t.capture}
              onCapture={async (video, active) => {
                const image = await captureCameraPhoto(video);
                if (active()) captured(camera, image);
              }} cancel={() => setCamera(null)} />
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
  </section>
    {portraitPracticeAvailable && stage !== "practice" && <SamplePortraitPractice />}
  </>;
}
