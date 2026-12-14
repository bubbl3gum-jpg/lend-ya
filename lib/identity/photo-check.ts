import { fork } from "node:child_process";

export const maxPhotoBytes = 2 * 1024 * 1024;
export type PhotoPair = { card: Buffer; selfie: Buffer };
export type PhotoInput = PhotoPair & { layout: "standard" | "vertical" | "passport" };

export function clearPair(pair: PhotoPair) {
  pair.card.fill(0);
  pair.selfie.fill(0);
}

function jpeg(encoded: unknown) {
  if (typeof encoded !== "string" || encoded.length > Math.ceil(maxPhotoBytes / 3) * 4 ||
      !encoded.startsWith("/9j/")) return null;
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length <= maxPhotoBytes && bytes.at(-2) === 255 && bytes.at(-1) === 217 &&
      bytes.toString("base64") === encoded) return bytes;
  bytes.fill(0);
  return null;
}

// Bound the stream even for chunked requests. Reject extra keys, selectors,
// duplicate keys and noncanonical encodings without reflecting private inputs.
export async function readPhotoPair(request: Request, step: string): Promise<PhotoInput | null> {
  const limit = 2 * Math.ceil(maxPhotoBytes / 3) * 4 + 256;
  if (Number(request.headers.get("content-length")) > limit || request.headers.has("content-encoding")) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); return null; }
      chunks.push(value);
    }
    const bytes = Buffer.concat(chunks);
    const raw = bytes.toString("utf8");
    bytes.fill(0);
    const body = JSON.parse(raw);
    if (!body || body.step !== step || body.consent !== "account-photos-v1" ||
        !["standard", "vertical", "passport"].includes(body.layout) ||
        Object.keys(body).sort().join() !== "card,consent,layout,selfie,step" ||
        JSON.stringify(body) !== raw) return null;
    const card = jpeg(body.card);
    if (!card) return null;
    const selfie = jpeg(body.selfie);
    if (!selfie || card.equals(selfie)) {
      card.fill(0);
      selfie?.fill(0);
      return null;
    }
    return { card, selfie, layout: body.layout };
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

// Limit peak memory on the single web replica. A disposable worker has no DB,
// app or encryption credentials, and releases all inference memory on exit.
let running = false;
export async function checkPhotoPair(input: PhotoInput, signal: AbortSignal) {
  if (running) return "busy" as const;
  if (signal.aborted) return "unavailable" as const;
  running = true;
  try {
    return await new Promise<PhotoPair | "mismatch" | "unavailable">(resolve => {
      // Docker copies this worker alongside the app. It runs unbundled via tsx.
      const child = fork(/* turbopackIgnore: true */ "scripts/staging-photo-check.ts", [], {
        execArgv: ["--import", "tsx"], env: { NODE_ENV: "production", TSX_DISABLE_CACHE: "1" },
        stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "advanced",
      });
      let done = false;
      const cancel = () => finish("unavailable");
      const timer = setTimeout(cancel, 45_000);
      function finish(result: PhotoPair | "mismatch" | "unavailable") {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        child.kill("SIGKILL");
        resolve(result);
      }
      signal.addEventListener("abort", cancel, { once: true });
      child.once("error", cancel);
      child.once("exit", cancel);
      child.once("message", value => {
        if (value === "mismatch") return finish(value);
        const pair = value as PhotoPair;
        if (Buffer.isBuffer(pair?.card) && Buffer.isBuffer(pair?.selfie) &&
            pair.card.length <= maxPhotoBytes && pair.selfie.length <= maxPhotoBytes) {
          return finish(pair);
        }
        cancel();
      });
      child.send(input, error => { if (error) cancel(); });
    });
  } finally {
    running = false;
  }
}
