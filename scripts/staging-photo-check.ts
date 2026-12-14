// One request per child process. No accounts, database credentials, network
// requests or filesystem writes. Only the checked, re-encoded pair can leave.
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import * as ort from "onnxruntime-web";
import { documentInFrame } from "../lib/identity/document-continuity";
import { faceRect, guides, type FrameRect } from "../lib/identity/practice-camera-frames";
import { evaluate } from "../public/practice-face/model.mjs";

const maxBytes = 2 * 1024 * 1024;
const imageOptions = { limitInputPixels: 1600 * 1200, failOn: "warning" } as const;
type Frame = { width: number; height: number; jpeg: Buffer };
type Pixels = { width: number; height: number; data: Buffer };
type Result = { card: Buffer; selfie: Buffer } | "mismatch" | "unavailable";

async function normalize(input: unknown): Promise<Frame | null> {
  if (!Buffer.isBuffer(input) || input.length > maxBytes ||
      input[0] !== 0xff || input[1] !== 0xd8 || input[2] !== 0xff) return null;
  try {
    const source = sharp(input, imageOptions);
    const { width, height, format, orientation, pages } = await source.metadata();
    // captureReferenceFrame rounds each dimension independently at 1–2×.
    if (format !== "jpeg" || (pages ?? 1) !== 1 || (orientation ?? 1) !== 1 ||
        width < 800 || height < 600 || width > 1600 || height > 1200 ||
        Math.abs(3 * width - 4 * height) > 3) return null;
    // Sharp removes metadata by default. Recheck exactly what would be stored.
    const jpeg = await source.toColourspace("srgb").jpeg({ quality: 92 }).toBuffer();
    return jpeg.length <= maxBytes ? { width, height, jpeg } : null;
  } catch {
    return null;
  } finally {
    input.fill(0);
  }
}

async function crop(frame: Frame, rect: FrameRect, square: boolean): Promise<Pixels> {
  const width = square ? 640 : rect.w;
  const height = square ? 640 : rect.h;
  const data = await sharp(frame.jpeg, imageOptions).extract({
    left: Math.round(rect.x * frame.width / 800), top: Math.round(rect.y * frame.height / 600),
    width: Math.round(rect.w * frame.width / 800), height: Math.round(rect.h * frame.height / 600),
  }).resize(width, height, { fit: square ? "contain" : "fill", background: "#000" })
    .ensureAlpha().raw().toBuffer();
  if (data.length !== width * height * 4) throw Error("Invalid crop");
  return { width, height, data };
}

// Apply the same five-landmark similarity matrix as Canvas in model.mjs.
// Inverse-map the centers of the SFace pixels using bilinear interpolation.
function alignPixels(image: Pixels, matrix: number[]) {
  const [a, b, , , tx, ty] = matrix;
  const determinant = a * a + b * b;
  if (!Number.isFinite(determinant) || determinant <= 0) return null;
  const data = new Uint8ClampedArray(112 * 112 * 4);
  const stride = image.width * 4;
  const src = image.data;
  for (let y = 0; y < 112; y++) {
    for (let x = 0; x < 112; x++) {
      const u = x + 0.5 - tx, v = y + 0.5 - ty;
      const sx = (a * u + b * v) / determinant - 0.5;
      const sy = (a * v - b * u) / determinant - 0.5;
      const col = Math.floor(sx), row = Math.floor(sy);
      if (col < 0 || row < 0 || col + 1 >= image.width || row + 1 >= image.height) continue;
      const dx = sx - col, dy = sy - row;
      for (let c = 0; c < 3; c++) {
        const i = row * stride + 4 * col + c;
        const top = src[i] * (1 - dx) + src[i + 4] * dx;
        const bottom = src[i + stride] * (1 - dx) + src[i + stride + 4] * dx;
        data[4 * (y * 112 + x) + c] = top * (1 - dy) + bottom * dy;
      }
    }
  }
  return { data, width: 112, height: 112 };
}

async function model(name: "detector" | "recognizer") {
  const bytes = await readFile("public/practice-face/assets/" + name + ".onnx");
  return ort.InferenceSession.create(bytes, { executionProviders: ["wasm"], logSeverityLevel: 4 });
}

async function check(message: unknown): Promise<Result> {
  if (!message || typeof message !== "object" || !("layout" in message) ||
      !("card" in message) || !("selfie" in message)) return "mismatch";
  const { layout } = message;
  if (layout !== "standard" && layout !== "vertical" && layout !== "passport") return "mismatch";
  const boxes = guides(layout === "vertical" ? "student" : layout === "passport" ? "passport" : "national",
    layout === "vertical");
  const card = await normalize(message.card);
  const selfie = await normalize(message.selfie);
  if (!card || !selfie || card.jpeg.equals(selfie.jpeg)) return "mismatch";
  if (!documentInFrame(await crop(card, boxes.card, false), await crop(selfie, boxes.held, false))) {
    return "mismatch";
  }

  const detector = await model("detector");
  const recognizer = await model("recognizer");
  const images = [
    await crop(card, boxes.card, true),
    await crop(selfie, faceRect, true),
    await crop(selfie, boxes.held, true),
  ];
  try {
    const result = await evaluate({ mode: "recheck", images }, detector, recognizer, ort, alignPixels);
    return result === "similar" ? { card: card.jpeg, selfie: selfie.jpeg } : "mismatch";
  } finally {
    for (const image of images) image.data.fill(0);
  }
}

sharp.cache(false);
sharp.concurrency(1);
ort.env.logLevel = "fatal";
ort.env.wasm.numThreads = 1;
process.once("disconnect", () => process.exit());
process.once("message", async message => {
  const result = await check(message).catch(() => "unavailable" as const);
  process.send?.(result, (error: Error | null) => process.exit(error ? 1 : 0));
});
