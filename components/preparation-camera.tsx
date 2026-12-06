"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";

function CapturedPhoto({
  file,
  number,
  disabled,
  remove,
}: {
  file: File;
  number: number;
  disabled: boolean;
  remove: () => void;
}) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") setUrl(reader.result);
    };
    reader.readAsDataURL(file);
    return () => {
      reader.onload = null;
      if (reader.readyState === FileReader.LOADING) reader.abort();
    };
  }, [file]);
  return (
    <li>
      {url && (
        <Image
          unoptimized
          src={url}
          width={240}
          height={180}
          className="h-auto rounded-lg"
          alt={`Preparation photo ${number}`}
        />
      )}
      <button
        type="button"
        className="underline"
        disabled={disabled}
        onClick={remove}
      >
        Remove photo {number}
      </button>
    </li>
  );
}

const buttonStyle =
  "rounded-lg border border-slate-300 px-3 py-2 disabled:opacity-50";

export function PreparationCamera({
  files,
  maxFiles,
  onChange,
}: {
  files: File[];
  maxFiles: number;
  onChange: (files: File[]) => void;
}) {
  const preview = useRef<HTMLVideoElement>(null);
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let stream: MediaStream | undefined;
    const video = preview.current!;
    const interrupted = () => {
      if (cancelled) return;
      setError("The camera stopped. Open it again to take a photo.");
      setOpen(false);
    };
    async function start() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        stream
          .getVideoTracks()
          .forEach((track) => track.addEventListener("ended", interrupted));
        video.srcObject = stream;
        await video.play();
      } catch {
        if (!cancelled) {
          setError(
            "Camera unavailable. Allow camera access, close any other scanner using it, then try again.",
          );
          setOpen(false);
        }
      }
    }
    void start();
    return () => {
      cancelled = true;
      stream?.getTracks().forEach((track) => {
        track.removeEventListener("ended", interrupted);
        track.stop();
      });
      video.srcObject = null;
    };
  }, [open]);

  async function capture() {
    const video = preview.current;
    if (
      !video ||
      !ready ||
      !video.videoWidth ||
      !video.videoHeight ||
      saving ||
      files.length >= maxFiles
    )
      return;
    setSaving(true);
    try {
      const scale = Math.min(
        1,
        1600 / Math.max(video.videoWidth, video.videoHeight),
      );
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      const context = canvas.getContext("2d");
      if (!context) throw new Error();
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.85),
      );
      if (!image?.size) throw new Error();
      if (preview.current !== video) return;
      onChange([
        ...files,
        new File([image], "preparation.jpg", { type: image.type }),
      ]);
      setOpen(false);
      setError("");
    } catch {
      setError("The photo could not be captured. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <fieldset className="space-y-2">
      <legend className="font-medium">Condition photo (required)</legend>
      <p className="text-sm">
        Take a photo of the item with the camera before submitting. The first
        camera photo is saved as the required evidence for this booking.
      </p>
      {files.length > 0 && (
        <ul className="grid gap-3 sm:grid-cols-2">
          {files.map((file, index) => (
            <CapturedPhoto
              key={file.lastModified + "-" + index}
              file={file}
              number={index + 1}
              disabled={saving}
              remove={() => onChange(files.filter((_, i) => i !== index))}
            />
          ))}
        </ul>
      )}
      {open ? (
        <>
          <video
            ref={preview}
            autoPlay
            muted
            playsInline
            aria-label="Preparation camera preview"
            className="max-h-72 rounded-lg"
            onPlaying={() => setReady(true)}
          />
          <button
            className={buttonStyle}
            type="button"
            onClick={capture}
            disabled={!ready || saving || files.length >= maxFiles}
          >
            Take photo
          </button>{" "}
          <button
            className={buttonStyle}
            type="button"
            disabled={saving}
            onClick={() => setOpen(false)}
          >
            Close camera
          </button>
        </>
      ) : (
        <button
          type="button"
          className={buttonStyle}
          disabled={files.length >= maxFiles}
          onClick={() => {
            setError("");
            setReady(false);
            setOpen(true);
          }}
        >
          {files.length
            ? "Open camera for another photo"
            : "Open preparation camera"}
        </button>
      )}
      {error && (
        <p role="alert" className="text-sm text-rose-700">
          {error}
        </p>
      )}
    </fieldset>
  );
}
