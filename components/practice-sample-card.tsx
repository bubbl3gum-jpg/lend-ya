"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale } from "@/components/i18n/locale";
import { drawPracticeSampleCard } from "@/lib/practice-sample-card";

const words = {
  en: {
    title: "Prepare your sample card",
    position: "Place a printed practice portrait in the left square. Keep the code and bottom strip uncovered. Use a portrait of the volunteer doing the exercise. Keep real ID documents out of view.",
    phone: "On a Mac, print this template or photograph it with your phone. If using your phone, show the photo full-screen in landscape and place the printed portrait over the left square. Photograph that same assembly in both steps.",
    print: "Print blank sample template",
    unavailable: "The sample template could not be drawn. Exit and restart this practice.",
    popup: "Allow a pop-up to print, or photograph the template on screen.",
  },
  "zh-TW": {
    title: "準備練習卡",
    position: "將參與這次練習者的紙本人像照放在左側方框內。請勿遮住右側條碼及下方黑白色帶，也不要使用真實證件。",
    phone: "使用 Mac 時，可列印此範本或用手機拍下。若使用手機，橫放手機並以全螢幕顯示範本照片，再把紙本人像照放在左框上。兩次拍攝都使用同一張組合好的練習卡。",
    print: "列印空白練習卡",
    unavailable: "無法繪製練習卡，請離開後重新開始。",
    popup: "請允許彈出視窗以列印，或用手機拍下畫面上的範本。",
  },
};

export function PracticeSampleCard({ marker }: { marker: string }) {
  const { locale } = useLocale();
  const t = words[locale];
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState("");
  const [error, setError] = useState<"unavailable" | "popup" | null>(null);
  useEffect(() => {
    const destination = canvas.current!;
    const image = document.createElement("canvas");
    let active = true;
    drawPracticeSampleCard(image, marker).then(() => {
      if (!active) return;
      destination.width = image.width;
      destination.height = image.height;
      const ctx = destination.getContext("2d");
      if (!ctx) throw new Error("Canvas unavailable");
      ctx.drawImage(image, 0, 0);
      setDrawn(marker);
      setError(null);
    }).catch(() => {
      if (active) setError("unavailable");
    }).finally(() => { image.width = image.height = 0; });
    return () => {
      active = false;
      destination.width = destination.height = 0;
    };
  }, [marker]);

  function printTemplate() {
    const source = canvas.current;
    if (drawn !== marker || !source) return;
    const preview = window.open("", "_blank", "popup,width=800,height=640");
    if (!preview) { setError("popup"); return; }
    preview.opener = null;
    const paper = preview.document.createElement("canvas");
    paper.width = source.width;
    paper.height = source.height;
    paper.style.width = "150mm";
    paper.style.maxWidth = "100%";
    paper.getContext("2d")?.drawImage(source, 0, 0);
    preview.document.title = t.print;
    preview.document.body.appendChild(paper);
    preview.addEventListener("afterprint", () => preview.close(), { once: true });
    preview.focus();
    preview.print();
  }

  return <section className="grid gap-3" aria-label={t.title}>
    <h3 className="font-semibold">{t.title}</h3>
    <p>{t.position}</p>
    <canvas ref={canvas} data-practice-sample-card aria-label={t.title}
      className="h-auto w-full max-w-xl rounded-lg" hidden={drawn !== marker} />
    <p>{t.phone}</p>
    <button type="button" className="action-secondary justify-self-start" onClick={printTemplate} disabled={drawn !== marker}>{t.print}</button>
    {error && <p role="alert" className="text-danger">{t[error]}</p>}
  </section>;
}
