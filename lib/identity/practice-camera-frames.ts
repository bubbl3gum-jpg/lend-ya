// Guides are in the same unmirrored 800 × 600 reference frame as the preview.
export type FrameRect = { x: number; y: number; w: number; h: number };
export const photoDocuments = ["national", "arc", "passport", "student"] as const;
export type PhotoDocument = (typeof photoDocuments)[number];
// Keep the full-size document shot for detail. During the selfie give
// the face room to move while keeping the held ID in its own region.
export const faceRect = { x: 20, y: 72, w: 448, h: 448 };

function centered(x: number, y: number, w: number, h: number): FrameRect {
  return { x: x - w / 2, y: y - h / 2, w, h };
}

// These describe framing, never proof of document type, issuer or validity.
export function guides(kind: PhotoDocument, vertical: boolean) {
  if (kind === "student" && vertical)
    return { card: centered(400, 300, 290, 460), held: centered(632, 300, 180, 286) };
  const page = kind === "passport";
  return { card: centered(400, 300, 630, page ? 444 : 396), held: centered(632, 300, 292, page ? 206 : 184) };
}

// Keep a narrow border for the small ID portrait. A card can extend past
// the guide while its portrait is still in the camera frame. Even on the
// widest card, this leaves a gap between the two regions. The layout check
// and the visible guides still use the original rectangle.
export function heldPortraitRect(held: FrameRect): FrameRect {
  const margin = 14;
  return {
    x: held.x - margin, y: held.y - margin,
    w: held.w + 2 * margin, h: held.h + 2 * margin,
  };
}

export function clearFrame(frame: HTMLCanvasElement | null) {
  if (frame) frame.width = frame.height = 0;
}
function makeCanvas(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Camera frame unavailable");
  context.imageSmoothingQuality = "high";
  return { canvas, context };
}
export function captureReferenceFrame(video: HTMLVideoElement) {
  // Keep native detail up to 1920 × 1440. Smaller cameras need only one
  // enlargement, when the portrait crop is prepared for the model.
  const unit = Math.floor(Math.min(480, video.videoWidth / 4, video.videoHeight / 3));
  if (!unit) throw new Error("Camera frame unavailable");
  const { canvas, context } = makeCanvas(4 * unit, 3 * unit);
  drawCrop(context, video, { x: 0, y: 0, w: 800, h: 600 }, 0, 0, canvas.width, canvas.height);
  return canvas;
}
export function cropFrame(source: HTMLCanvasElement | HTMLVideoElement, rect: FrameRect) {
  const { canvas, context } = makeCanvas(rect.w, rect.h);
  try {
    drawCrop(context, source, rect, 0, 0, rect.w, rect.h);
    return canvas;
  } catch (error) {
    clearFrame(canvas);
    throw error;
  }
}

function drawCrop(context: CanvasRenderingContext2D, source: HTMLCanvasElement | HTMLVideoElement, rect: FrameRect,
  x: number, y: number, w: number, h: number) {
  if ("videoWidth" in source) {
    // Match the unmirrored object-cover preview without copying the full frame.
    const scale = Math.min(source.videoWidth / 800, source.videoHeight / 600);
    const sx = (source.videoWidth - 800 * scale) / 2 + rect.x * scale;
    const sy = (source.videoHeight - 600 * scale) / 2 + rect.y * scale;
    context.drawImage(source, sx, sy, rect.w * scale, rect.h * scale, x, y, w, h);
    return;
  }
  const sx = source.width / 800, sy = source.height / 600;
  context.drawImage(source, rect.x * sx, rect.y * sy, rect.w * sx, rect.h * sy, x, y, w, h);
}

// Search the entire document for the portrait. Letterbox it to preserve face geometry.
export function portraitPixels(source: HTMLCanvasElement | HTMLVideoElement, rect: FrameRect) {
  const side = 640;
  const { canvas, context } = makeCanvas(side, side);
  try {
    const scale = side / Math.max(rect.w, rect.h);
    const w = rect.w * scale, h = rect.h * scale;
    drawCrop(context, source, rect, (side - w) / 2, (side - h) / 2, w, h);
    return context.getImageData(0, 0, side, side);
  } finally { clearFrame(canvas); }
}

// Encode a consented, unmirrored shot for the server's 800 × 600 to 1600 × 1200
// envelope. Keep the native camera frame for on-device checks and retakes.
export async function jpegPhoto(frame: HTMLCanvasElement, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!frame.width || !frame.height || frame.width * 3 !== frame.height * 4)
    throw new Error("Invalid camera frame");
  const width = Math.min(1600, Math.max(800, frame.width));
  const copy = width === frame.width ? null : makeCanvas(width, width * 3 / 4);
  try {
    const source = copy?.canvas ?? frame;
    copy?.context.drawImage(frame, 0, 0, source.width, source.height);
    for (const quality of [0.92, 0.8]) {
      const photo = await new Promise<Blob | null>(resolve => source.toBlob(resolve, "image/jpeg", quality));
      signal.throwIfAborted();
      if (photo?.type === "image/jpeg" && photo.size && photo.size <= 2 * 1024 * 1024) return photo;
    }
    throw new Error("Could not prepare photo");
  } finally {
    clearFrame(copy?.canvas ?? null);
  }
}
