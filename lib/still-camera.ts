/** Encode one visible camera frame. Callers decide whether to keep or submit it. */
export async function captureCameraPhoto(video: HTMLVideoElement): Promise<Blob> {
  if (!video.videoWidth || !video.videoHeight) throw new Error("Camera frame unavailable");
  const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  try {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Camera frame unavailable");
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const image = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!image?.size) throw new Error("Camera frame unavailable");
    return image;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export function cameraFailureKind(error: unknown): "denied" | "busy" | "unavailable" {
  const name = error && typeof error === "object" && "name" in error ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "denied";
  if (name === "NotReadableError" || name === "TrackStartError") return "busy";
  return "unavailable";
}
