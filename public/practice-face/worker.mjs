import { checkHeldPortrait, evaluate, guide } from "./model.mjs";

// Models and WASM are static, same-origin assets. The preview worker keeps one
// detector for its camera session. The client terminates each evaluation worker.
async function initialize() {
  const base = new URL("./assets/", import.meta.url);
  const ort = await import(new URL("ort.wasm.min.mjs", base).href);
  ort.env.logLevel = "fatal";
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmPaths = base.href;
  const load = (name) =>
    ort.InferenceSession.create(new URL(name, base).href, {
      executionProviders: ["wasm"],
      logSeverityLevel: 4,
    });
  return { ort, detector: await load("detector.onnx"), load };
}

function validRequest({ mode, step, direction, images }) {
  if (!Array.isArray(images)) return false;
  if (mode === "guide") {
    if (step === "card" || step === "selfie") return images.length === 1;
    if (step === "follow") return ["left", "right"].includes(direction) && images.length === 1;
    if (step !== "movement") return false;
  } else if (mode === "document" || mode === "held") return images.length === 1;
  else if (mode === "compare") return images.length === 3;
  else if (mode !== "challenge") return false;
  return ["left", "right"].includes(direction) && images.length === 2;
}

let session;
let anchor = {};
let busy = false;
self.onmessage = async ({ data }) => {
  let result = "unavailable";
  try {
    if (!self.isSecureContext || busy || !validRequest(data)) return;
    if (data.mode !== "guide" || data.step !== "follow") anchor = {};
    busy = true;
    try {
      session ??= await initialize();
      const { ort, detector, load } = session;
      if (data.mode === "guide") {
        result = await guide(data, detector, ort, anchor);
      } else if (data.mode === "held") {
        result = await checkHeldPortrait(data.images[0], detector, ort);
      } else {
        // Just locating the ID portrait doesn't require the 37 MB recognizer.
        const recognizer = data.mode === "document" ? null : await load("recognizer.onnx");
        result = await evaluate(data, detector, recognizer, ort, data.forStorage === true);
      }
    } finally {
      busy = false;
    }
  } catch {
    result = "unavailable";
  } finally {
    if (Array.isArray(data?.images)) {
      for (const image of data.images) {
        if (image instanceof ImageData) image.data.fill(0);
      }
    }
    self.postMessage(result);
  }
};
