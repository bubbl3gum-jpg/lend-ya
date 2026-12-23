type Direction = "left" | "right";
const comparisonOutcomes = [
  "similar",
  "uncertain",
  "combined",
  "different",
  "different-held",
  "held-id",
  "held-selfie",
  "held-both",
  "retake-card",
  "retake-selfie",
  "retake-held",
  "multiple-card",
  "multiple-selfie",
  "multiple-held",
] as const;
type Challenge = "moved" | "retry";
type Request =
  | { mode: "document" | "held"; images: ImageData[] }
  | { mode: "compare"; images: ImageData[]; forStorage: boolean }
  | { mode: "challenge"; images: ImageData[]; direction: Direction };

export function randomPracticeDirection(): Direction {
  return crypto.getRandomValues(new Uint8Array(1))[0] % 2 ? "left" : "right";
}

function runWorker<T extends string>(
  request: Request,
  signal: AbortSignal,
  allowed: readonly T[],
): Promise<T> {
  return new Promise((resolve, reject) => {
    const aborted = () => new DOMException("Comparison canceled", "AbortError");
    if (signal.aborted) {
      reject(aborted());
      return;
    }
    const worker = new Worker("/practice-face/worker.mjs", {
      type: "module",
      name: "on-device-comparison",
    });
    const timer = window.setTimeout(unavailable, 90_000);
    function dispose() {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      worker.terminate();
    }
    function cancel() {
      dispose();
      reject(aborted());
    }
    function unavailable() {
      dispose();
      reject(new Error("Comparison unavailable"));
    }
    worker.onmessage = ({ data }) => {
      if (!allowed.includes(data)) {
        unavailable();
        return;
      }
      dispose();
      resolve(data);
    };
    worker.onerror = unavailable;
    worker.onmessageerror = unavailable;
    signal.addEventListener("abort", cancel, { once: true });
    try {
      worker.postMessage(request);
    } catch {
      unavailable();
    }
  });
}

export function checkDocumentPortrait(image: ImageData, signal: AbortSignal) {
  return runWorker({ mode: "document", images: [image] }, signal, [
    "portrait", "retake-card", "multiple-card",
  ] as const);
}

export function checkHeldPortrait(image: ImageData, signal: AbortSignal) {
  return runWorker({ mode: "held", images: [image] }, signal, [
    "portrait", "retake-held", "multiple-held", "clipped-held",
  ] as const);
}

export function evaluatePracticeChallenge(
  center: ImageData,
  moved: ImageData,
  direction: Direction,
  signal: AbortSignal,
) {
  return runWorker<Challenge>({ mode: "challenge", direction, images: [center, moved] }, signal, [
    "moved",
    "retry",
  ]);
}

export function comparePracticePortraits(
  card: ImageData,
  selfie: ImageData,
  signal: AbortSignal,
  heldPortrait: ImageData,
  forStorage = false,
) {
  return runWorker({ mode: "compare", images: [card, selfie, heldPortrait], forStorage }, signal, comparisonOutcomes);
}
