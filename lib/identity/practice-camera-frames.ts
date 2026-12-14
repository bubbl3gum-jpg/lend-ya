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

export function clearFrame(frame: HTMLCanvasElement | null) {
  if (frame) frame.width = frame.height = 0;
}
function makeCanvas(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Camera frame unavailable");
  return { canvas, context };
}
export function captureReferenceFrame(video: HTMLVideoElement) {
  if (!video.videoWidth || !video.videoHeight) throw new Error("Camera frame unavailable");
  // Preserve detail on higher resolution cameras, especially the smaller held portrait.
  const ratio = Math.max(1, Math.min(2, video.videoWidth / 800, video.videoHeight / 600));
  const { canvas, context } = makeCanvas(Math.round(800 * ratio), Math.round(600 * ratio));
  const scale = Math.max(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
  const width = video.videoWidth * scale, height = video.videoHeight * scale;
  context.drawImage(video, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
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
