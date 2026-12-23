// One local comparison per process, with the same guides, card continuity,
// YuNet detector, SFace model as the browser worker.
import { readFile } from "node:fs/promises";
import { Canvas, ImageData, loadImage } from "@napi-rs/canvas";
import * as ort from "onnxruntime-web";
import { documentInFrame } from "../lib/identity/document-continuity.ts";
import { cropFrame, faceRect, guides, heldPortraitRect, photoDocuments, portraitPixels } from "../lib/identity/practice-camera-frames.ts";
import { checkHeldPortrait, evaluate } from "../public/practice-face/model.mjs";

const limit = 2 * 1024 * 1024;
const assets = new URL("../public/practice-face/assets/", import.meta.url);

async function session(name) {
  const bytes = await readFile(new URL(name, assets));
  return ort.InferenceSession.create(bytes, { executionProviders: ["wasm"], logSeverityLevel: 4 });
}

async function check() {
  let bytes = 0;
  const blocks = [];
  for await (const block of process.stdin) {
    bytes += block.length;
    if (bytes > 6 + 2 * limit) return false;
    blocks.push(block);
  }
  if (bytes <= 6) return false;
  const pair = Buffer.concat(blocks);
  const kind = photoDocuments[pair[0]];
  const vertical = pair[1] === 1;
  const size = pair.readUInt32BE(2);
  if (!kind || size < 1 || size > limit || bytes <= size + 6 || bytes - size - 6 > limit) return false;

  const card = await loadImage(pair.subarray(6, 6 + size));
  const selfie = await loadImage(pair.subarray(6 + size));
  if ([card, selfie].some(image => image.width < 800 || image.width > 1600 ||
      image.height < 600 || image.height > 1200 || Math.abs(image.width * 3 - image.height * 4) > 4)) return false;

  // Canvas adapters are confined to this short-lived child. No web page or
  // remote resources are loaded. Keep the Node WASM loader in its native mode.
  globalThis.OffscreenCanvas = Canvas;
  globalThis.ImageData = ImageData;
  globalThis.document = { createElement: () => new Canvas(1, 1) };
  const boxes = guides(kind, vertical);
  if (!documentInFrame(cropFrame(card, boxes.card), cropFrame(selfie, boxes.held))) return false;
  const images = [
    portraitPixels(card, boxes.card),
    portraitPixels(selfie, faceRect),
    portraitPixels(selfie, heldPortraitRect(boxes.held)),
  ];
  delete globalThis.document;

  ort.env.logLevel = "fatal";
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  const detector = await session("detector.onnx");
  if (await checkHeldPortrait(images[2], detector, ort) !== "portrait") return false;
  const recognizer = await session("recognizer.onnx");
  // Always enforce the retention checks independently of the browser.
  return await evaluate({ mode: "compare", images }, detector, recognizer, ort, true) === "similar";
}

// A crash or unavailable model must never be mistaken for acceptance.
process.exitCode = 1;
try {
  process.exitCode = (await check()) ? 0 : 2;
} catch {
  process.exitCode = 1;
}
