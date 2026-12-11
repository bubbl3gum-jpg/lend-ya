// Guides are in the same unmirrored 800 × 600 reference frame as the preview.
export type FrameRect = { x: number; y: number; w: number; h: number };
export const cardRect = { x: 85, y: 120, w: 630, h: 360 };
export const faceRect = { x: 24, y: 80, w: 390, h: 390 };
export const heldRect = { x: 429, y: 202, w: 350, h: 200 };

export function portraitRect(card: FrameRect): FrameRect {
  const side = card.w * 0.42;
  return { x: card.x + card.w * 0.04, y: card.y + card.h * 0.13, w: side, h: side };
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
  const { canvas, context } = makeCanvas(800, 600);
  const scale = Math.max(800 / video.videoWidth, 600 / video.videoHeight);
  const width = video.videoWidth * scale, height = video.videoHeight * scale;
  context.drawImage(video, (800 - width) / 2, (600 - height) / 2, width, height);
  return canvas;
}
export function cropPracticeFrame(source: HTMLCanvasElement, rect: FrameRect, width = rect.w, height = rect.h) {
  const { canvas, context } = makeCanvas(Math.round(width), Math.round(height));
  context.drawImage(source, rect.x, rect.y, rect.w, rect.h, 0, 0, canvas.width, canvas.height);
  return canvas;
}
export function portraitPixels(source: HTMLCanvasElement, rect: FrameRect) {
  const canvas = cropPracticeFrame(source, rect, 320, 320);
  try { return canvas.getContext("2d")!.getImageData(0, 0, 320, 320); }
  finally { clearFrame(canvas); }
}
