/** Anonymous artwork for the local exercise. Never encode account data or a URL. */
const cardWidth = 840, cardHeight = 480;
const qrLeft = 454, qrTop = 62, qrSize = 353;
// Version 2 has 25 modules and four quiet modules on each side. Finder
// centers are 3.5 modules inside each symbol edge.
const finderStart = qrSize * 7.5 / 33;
const finderSpan = qrSize * 18 / 33;
const stripeX = 36, stripeY = 438, cellWidth = 64, cellHeight = 28;
const markerFormat = /^[A-F0-9]{16}$/;

export function newPracticeCardMarker() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
}

function leftCellIsDark(marker: string, pair: number) {
  return parseInt(marker[pair], 16) % 2 === 0;
}

function payload(marker: string) {
  return `LYP-${marker}`;
}

/** The left square is intentionally blank for the tester's separate practice
 * portrait. This function takes no photo, name, or account input. */
export async function drawPracticeSampleCard(canvas: HTMLCanvasElement, marker: string) {
  if (!markerFormat.test(marker)) throw new Error("Invalid sample card marker");
  const { default: qr } = await import("qrcode");
  canvas.width = cardWidth;
  canvas.height = cardHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, cardWidth, cardHeight);
  ctx.strokeStyle = "#171717";
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, cardWidth - 4, cardHeight - 4);
  ctx.font = "bold 30px system-ui, sans-serif";
  ctx.fillStyle = "#171717";
  ctx.fillText("SAMPLE  /  練習卡", 34, 43);
  ctx.strokeRect(34, 62, 353, 353);
  ctx.font = "20px system-ui, sans-serif";
  ctx.fillText("Sample portrait  /  練習人像", 66, 248);

  for (let pair = 0; pair < 6; pair++) {
    const index = pair * 2 + (leftCellIsDark(marker, pair) ? 0 : 1);
    ctx.fillRect(stripeX + index * cellWidth, stripeY, cellWidth, cellHeight);
  }
  // A legal QR mask may confuse the reader at the two camera guide sizes.
  // Test the blank artwork before showing it. Only change the QR mask,
  // never the random marker, the stripe or the checks on captured pixels.
  const crops = [630, 350].map(width => {
    const image = document.createElement("canvas");
    image.width = width;
    image.height = width * cardHeight / cardWidth;
    return image;
  });
  try {
    for (const maskPattern of [undefined, 0, 1, 2, 3, 4, 5, 6, 7] as const) {
      const code = await qr.toCanvas(payload(marker), {
        version: 2, errorCorrectionLevel: "M", width: qrSize, margin: 4, maskPattern,
      });
      try { ctx.drawImage(code, qrLeft, qrTop); }
      finally { code.width = code.height = 0; }
      for (const crop of crops) crop.getContext("2d")!.drawImage(canvas, 0, 0, crop.width, crop.height);
      if (await checkPracticeCardFrames(crops[0], crops[1], marker)) return;
    }
    throw new Error("Sample template unreadable.");
  } finally {
    for (const crop of crops) crop.width = crop.height = 0;
  }
}

type Point = { x: number; y: number };

/** Check the sample's registration stripe in the *camera pixels* outside the
 * QR. Finder geometry maps positions on the flat artwork into the photo. */
function hasPracticeStripe(ctx: CanvasRenderingContext2D, points: Point[], marker: string) {
  if (points.length < 3) return false;
  const [bottomLeft, topLeft, topRight] = points;
  const dx = { x: topRight.x - topLeft.x, y: topRight.y - topLeft.y };
  const dy = { x: bottomLeft.x - topLeft.x, y: bottomLeft.y - topLeft.y };
  // Both captures use an upright, front-facing guide. Reject unreadable
  // low-resolution or substantially side-on samples.
  if (dx.x < 20 || dy.y < 20 || Math.abs(dx.y) > dx.x * 0.45 || Math.abs(dy.x) > dy.y * 0.45) return false;
  const pixels = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
  function lumaAt(x: number, y: number) {
    const u = (x - qrLeft - finderStart) / finderSpan;
    const v = (y - qrTop - finderStart) / finderSpan;
    const px = Math.round(topLeft.x + dx.x * u + dy.x * v);
    const py = Math.round(topLeft.y + dx.y * u + dy.y * v);
    if (px < 0 || px >= pixels.width || py < 0 || py >= pixels.height) return undefined;
    const i = (py * pixels.width + px) * 4;
    return (pixels.data[i] + 2 * pixels.data[i + 1] + pixels.data[i + 2]) / 4;
  }
  function sampleCell(index: number) {
    let sum = 0;
    for (const du of [-0.18, 0, 0.18]) {
      for (const dv of [-0.18, 0, 0.18]) {
        const v = lumaAt(stripeX + (index + 0.5 + du) * cellWidth, stripeY + (0.5 + dv) * cellHeight);
        if (v === undefined) return undefined;
        sum += v;
      }
    }
    return sum / 9;
  }
  try {
    for (let pair = 0; pair < 6; pair++) {
      const left = sampleCell(pair * 2), right = sampleCell(pair * 2 + 1);
      if (left === undefined || right === undefined) return false;
      const separation = leftCellIsDark(marker, pair) ? right - left : left - right;
      if (separation < 48) return false;
    }
    return true;
  } finally {
    pixels.data.fill(0);
  }
}

/** Caller supplies the complete guided card crops in capture order. Checks
 * the attempt-specific QR and separate printed stripe in both views. Portrait
 * comparison is a separate required check; this cannot establish authenticity. */
export async function checkPracticeCardFrames(
  initialCard: HTMLCanvasElement, heldCard: HTMLCanvasElement, marker: string,
): Promise<boolean> {
  if (!markerFormat.test(marker)) return false;
  const { BrowserQRCodeReader } = await import("@zxing/browser");
  const reader = new BrowserQRCodeReader();
  for (const frame of [initialCard, heldCard]) {
    const ctx = frame.getContext("2d", { willReadFrequently: true });
    if (!ctx || !frame.width || !frame.height) return false;
    try {
      const result = reader.decodeFromCanvas(frame);
      if (result.getText() !== payload(marker)) return false;
      const points = result.getResultPoints().map(p => ({ x: p.getX(), y: p.getY() }));
      if (!hasPracticeStripe(ctx, points, marker)) return false;
    } catch {
      return false;
    }
  }
  return true;
}
