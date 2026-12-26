"use client";

import { useEffect, useRef, useState } from "react";
import { MAX_CLIP_BYTES, validClip, type VideoStage } from "@/lib/video-policy";

const button =
  "rounded-full border border-line px-4 py-2 text-sm font-medium disabled:opacity-50";
type Draft = { key: string; file: Blob; id?: string; error?: string };
const unsupported =
  "Camera recording is unavailable. Use Upload videos to choose clips from your device.";

// Some mobile file providers omit the MIME type. The server still
// validates the container, decodes the video and re-encodes every upload.
function uploadType(file: Blob) {
  if (file instanceof File) {
    const extension = file.name.split(".").pop()?.toLowerCase();
    if (extension === "mov") return "video/quicktime";
    if (extension === "mp4") return "video/mp4";
    if (extension === "webm") return "video/webm";
  }
  return file.type || "application/octet-stream";
}

function Recorder({
  close,
  save,
}: {
  close: (error?: string) => void;
  save: (file: Blob) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const [mode, setMode] = useState<
    "starting" | "ready" | "recording" | "finishing"
  >("starting");
  // Hold the latest handlers without restarting the camera on a meetup clock tick.
  const callbacks = useRef({ close, save });
  useEffect(() => {
    callbacks.current = { close, save };
  }, [close, save]);
  useEffect(() => {
    let disposed = false,
      stream: MediaStream | undefined;
    const preview = video.current!;
    function release() {
      disposed = true;
      const active = recorder.current;
      if (active?.state === "recording") active.stop();
      stream?.getTracks().forEach((t) => t.stop());
      preview.srcObject = null;
    }
    const fail = () => {
      if (disposed) return;
      release();
      callbacks.current.close(unsupported);
    };
    async function start() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        });
        if (disposed) {
          release();
          return;
        }
        stream.getVideoTracks()[0].onended = fail;
        preview.srcObject = stream;
        await preview.play();
        if (disposed) return;
        const mimeType = [
          "video/webm;codecs=vp8",
          "video/mp4",
          "video/webm",
        ].find((m) => MediaRecorder.isTypeSupported(m));
        if (!mimeType) return fail();
        const rec = new MediaRecorder(stream, {
          mimeType,
          videoBitsPerSecond: 2500000,
        });
        recorder.current = rec;
        const parts: Blob[] = [];
        let bytes = 0;
        rec.ondataavailable = ({ data }) => {
          if (disposed || !data.size) return;
          parts.push(data);
          bytes += data.size;
          if (bytes >= MAX_CLIP_BYTES * 0.9 && rec.state === "recording") {
            setMode("finishing");
            rec.stop();
          }
        };
        rec.onerror = fail;
        rec.onstop = () => {
          if (disposed) return;
          release();
          if (!bytes || bytes > MAX_CLIP_BYTES)
            return callbacks.current.close("Try recording a shorter clip.");
          callbacks.current.save(
            new Blob(parts, { type: mimeType.split(";")[0] }),
          );
        };
        setMode("ready");
      } catch {
        fail();
      }
    }
    void start();
    window.addEventListener("pagehide", fail);
    return () => {
      window.removeEventListener("pagehide", fail);
      release();
    };
  }, []);
  return (
    <div className="grid gap-2">
      <video
        data-handoff-recorder
        ref={video}
        muted
        playsInline
        autoPlay
        className="w-full max-h-72 rounded-xl bg-black"
        aria-label="Video camera preview"
      />
      <p role="status">
        {mode === "starting"
          ? "Opening camera…"
          : mode === "recording"
            ? "Recording silently · stops near 30 MB"
            : mode === "finishing"
              ? "Preparing video…"
              : "Ready to record"}
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="action-primary"
          disabled={mode === "starting" || mode === "finishing"}
          onClick={() => {
            try {
              if (mode === "ready") {
                recorder.current!.start(500);
                setMode("recording");
              } else if (mode === "recording") {
                setMode("finishing");
                recorder.current!.stop();
              }
            } catch {
              close(unsupported);
            }
          }}
        >
          {mode === "recording" ? "Stop recording" : "Start recording"}
        </button>
        <button type="button" className={button} onClick={() => close()}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function Preview({ file, index }: { file: Blob; index: number }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = ref.current!,
      url = URL.createObjectURL(file);
    element.src = url;
    return () => {
      element.pause();
      element.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, [file]);
  return (
    <video
      ref={ref}
      controls
      muted
      playsInline
      preload="none"
      className="max-h-48 w-full rounded-lg bg-black"
      aria-label={"Video " + index + " preview"}
    />
  );
}

export function useHandoffClips(
  bookingId: number,
  stage: VideoStage,
  enabled = true,
) {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [camera, setCamera] = useState(false);
  const [notice, setNotice] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const pending = drafts.find((d) => !d.id && !d.error);
  const blocked = enabled && (camera || drafts.some((d) => !d.id));
  useEffect(() => {
    if (!pending || !enabled) return;
    const cancel = new AbortController();
    const update = (changes: Partial<Draft>) => {
      if (!cancel.signal.aborted)
        setDrafts((old) =>
          old.map((d) => (d.key === pending.key ? { ...d, ...changes } : d)),
        );
    };
    async function upload(draft: Draft) {
      try {
        const response = await fetch(
          "/api/bookings/" + bookingId + "/videos?stage=" + stage,
          {
            method: "POST",
            body: draft.file,
            headers: { "Content-Type": uploadType(draft.file) },
            signal: cancel.signal,
          },
        );
        const data = await response.json();
        if (!response.ok || !validClip(data.id))
          update({ error: data.error || "Upload failed. Please retry." });
        else update({ id: data.id });
      } catch {
        update({ error: "Upload failed. Retry or remove this clip." });
      }
    }
    void upload(pending);
    return () => cancel.abort();
  }, [pending, enabled, bookingId, stage]);
  function add(files: Blob[]) {
    setCamera(false);
    setNotice("");
    const added = files.map((file) => ({
      key: crypto.randomUUID(),
      file,
      error:
        !file.size || file.size > MAX_CLIP_BYTES
          ? "Choose a video up to 30 MB."
          : undefined,
    }));
    setDrafts((old) => [...old, ...added]);
  }
  return {
    blocked,
    payload:
      enabled && drafts.length ? { videoIds: drafts.map((d) => d.id) } : {},
    append(data: FormData) {
      if (blocked) throw new Error("Finish uploading videos first.");
      if (enabled)
        for (const draft of drafts)
          if (draft.id) data.append("videoId", draft.id);
    },
    controls: enabled && (
      <fieldset className="grid min-w-0 gap-3 rounded-xl border border-line p-3 text-sm">
        <legend className="px-1 font-semibold">
          Video evidence (optional)
        </legend>
        <p>
          As many clips as you need · 30 MB each · MP4, MOV or WebM. Videos are
          saved without sound.
        </p>
        <p className="text-muted">
          Clips upload as private drafts. Once submitted, both participants can
          view them. Admin can review them in a dispute. Avoid filming faces or
          personal details.
        </p>
        {camera ? (
          <Recorder
            close={(error) => {
              setCamera(false);
              setNotice(error ?? "");
            }}
            save={(file) => add([file])}
          />
        ) : (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={button}
              onClick={() => {
                if (
                  !navigator.mediaDevices?.getUserMedia ||
                  typeof MediaRecorder === "undefined"
                )
                  return setNotice(unsupported);
                if (
                  Array.from(document.querySelectorAll("video")).some(
                    (v) => v.srcObject || v.hasAttribute("data-camera-active"),
                  )
                )
                  return setNotice(
                    "Close the photo camera or QR scanner first.",
                  );
                setNotice("");
                setCamera(true);
              }}
            >
              Record video
            </button>
            <button
              type="button"
              className={button}
              onClick={() => picker.current?.click()}
            >
              Upload videos
            </button>
            <input
              type="file"
              hidden
              ref={picker}
              accept="video/mp4,video/quicktime,video/webm,.mov,.mp4,.webm"
              multiple
              onChange={(e) => {
                add(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
          </div>
        )}
        {notice && <p role="alert">{notice}</p>}
        {!!drafts.length && (
          <>
            <p role="status">
              {drafts.filter((d) => d.id).length} of {drafts.length} ready{" "}
              {pending
                ? "· Uploading…"
                : blocked && !camera
                  ? "· Retry or remove failed clips."
                  : "· Submit to save."}
            </p>
            <ol className="grid gap-3 sm:grid-cols-2">
              {drafts.map((d, i) => (
                <li key={d.key} className="min-w-0 space-y-2">
                  <Preview file={d.file} index={i + 1} />
                  <p>
                    Video {i + 1} ·{" "}
                    {d.id
                      ? "Ready"
                      : d.error || (pending === d ? "Uploading…" : "Queued")}
                  </p>
                  {d.error &&
                    d.file.size > 0 &&
                    d.file.size <= MAX_CLIP_BYTES && (
                      <button
                        type="button"
                        className={button}
                        onClick={() =>
                          setDrafts((old) =>
                            old.map((x) =>
                              x === d ? { ...d, error: undefined } : x,
                            ),
                          )
                        }
                      >
                        Retry
                      </button>
                    )}
                  <button
                    type="button"
                    className={button}
                    onClick={() =>
                      setDrafts((old) => old.filter((x) => x.key !== d.key))
                    }
                  >
                    Remove video {i + 1}
                  </button>
                </li>
              ))}
            </ol>
          </>
        )}
      </fieldset>
    ),
  };
}
