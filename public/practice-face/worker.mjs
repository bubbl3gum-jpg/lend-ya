import { evaluate } from "./model.mjs";

// Models and WASM are static, same-origin assets. The only outbound worker message
// is a categorical result. Per-attempt termination discards the entire WASM heap.
self.onmessage = async ({ data }) => {
  try {
    if (!self.isSecureContext) throw Error("Secure context required");
    if (data.mode === "document") {
      if (data.images.length !== 1) throw Error("Invalid document");
    } else if (data.mode === "challenge") {
      if (!["left", "right"].includes(data.direction) || data.images.length !== 2)
        throw Error("Invalid input");
    } else if (data.mode !== "compare" || data.images.length !== 3) throw Error("Invalid input");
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
    const detector = await load("detector.onnx");
    const recognizer = await load("recognizer.onnx");
    self.postMessage(await evaluate(data, detector, recognizer, ort));
  } catch {
    self.postMessage("unavailable");
  }
};
