import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(new URL("../", import.meta.url));
const output = resolve(project, "public/practice-face/assets");
const upstream =
  "https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/";
const mirror =
  "https://raw.githubusercontent.com/Bekk0zha/face-recognition-demo/a6eab77352423e9f4cc440f7dd94b1447b98e34f/models/";
const models = [
  {
    file: "detector.onnx",
    size: 232589,
    upstream: "face_detection_yunet/face_detection_yunet_2023mar.onnx",
    mirror: "yunet.onnx",
    digest: "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
  },
  {
    file: "recognizer.onnx",
    size: 38696353,
    upstream: "face_recognition_sface/face_recognition_sface_2021dec.onnx",
    mirror: "sface.onnx",
    digest: "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79",
  },
];
function authentic(bytes, model) {
  return (
    bytes.length === model.size && createHash("sha256").update(bytes).digest("hex") === model.digest
  );
}
async function installModel(model) {
  const path = resolve(output, model.file);
  const existing = await readFile(path).catch(() => null);
  if (existing && authentic(existing, model)) return;
  const temp = path + "." + randomUUID();
  try {
    for (const url of [upstream + model.upstream, mirror + model.mirror]) {
      // A slow connection can time out after the headers arrive. Try the
      // other pinned source on either failure, but surface disk errors.
      let bytes;
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
        if (!response.ok) continue;
        bytes = Buffer.from(await response.arrayBuffer());
      } catch {
        console.warn("Model download interrupted:", model.file, new URL(url).hostname);
        continue;
      }
      if (!authentic(bytes, model)) continue;
      await writeFile(temp, bytes);
      await rename(temp, path);
      return;
    }
    throw new Error(
      "Could not prepare the verified " +
        model.file +
        " model asset. Check the setup network and retry.",
    );
  } finally {
    await rm(temp, { force: true });
  }
}
await mkdir(output, { recursive: true });
await Promise.all(models.map(installModel));
const runtime = resolve(project, "node_modules/onnxruntime-web/dist");
for (const name of [
  "ort.wasm.min.mjs",
  "ort-wasm-simd-threaded.mjs",
  "ort-wasm-simd-threaded.wasm",
]) {
  await copyFile(resolve(runtime, name), resolve(output, name));
}
console.log(
  "Face comparison models verified. Browser inference assets are ready on the application's own origin.",
);
