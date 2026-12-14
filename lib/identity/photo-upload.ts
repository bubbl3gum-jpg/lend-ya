// Encode only the two reviewed camera canvases. Mirroring is a preview style
// and never affects the pixels sent to the account service.
async function cameraJpeg(frame: HTMLCanvasElement, signal: AbortSignal) {
  const blob = await new Promise<Blob | null>(resolve => frame.toBlob(resolve, "image/jpeg", 0.94));
  signal.throwIfAborted();
  if (!blob || blob.type !== "image/jpeg" || !blob.size || blob.size > 2 * 1024 * 1024) return null;
  return new Promise<string | null>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const prefix = "data:image/jpeg;base64,";
      const data = reader.result;
      resolve(typeof data === "string" && data.startsWith(prefix) ? data.slice(prefix.length) : null);
    };
    reader.readAsDataURL(blob);
  });
}

export async function uploadMatchedPhotos(
  step: string, layout: "standard" | "vertical" | "passport",
  idFrame: HTMLCanvasElement, selfieFrame: HTMLCanvasElement, signal: AbortSignal,
): Promise<"photoSession" | "photoMismatch" | "photoRetry" | "photoSize" | null> {
  try {
    const [card, selfie] = await Promise.all([cameraJpeg(idFrame, signal), cameraJpeg(selfieFrame, signal)]);
    signal.throwIfAborted();
    if (!card || !selfie) return "photoSize";
    const response = await fetch("/api/account/photo-onboarding", {
      method: "POST", mode: "same-origin", redirect: "error", cache: "no-store", signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ step, consent: "account-photos-v1", layout, card, selfie }),
    });
    if (response.status === 204) return null;
    if (response.status === 401 || response.status === 403) return "photoSession";
    if (response.status === 422) return "photoMismatch";
    if (response.status === 413) return "photoSize";
    return "photoRetry";
  } catch {
    return "photoRetry";
  }
}
