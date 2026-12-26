import type { FileHandle } from "node:fs/promises";
import { Readable } from "node:stream";
import { parseByteRange } from "./byte-range";

/** Only called with an already-authorized file. The stream owns the descriptor
 * until EOF, cancellation, or an error. Bodyless responses close immediately. */
export async function listingMediaResponse(request: Request, file: FileHandle, mimeType: string) {
  let streaming = false;
  try {
    const { size } = await file.stat();
    const headers = new Headers({
      "Content-Type": mimeType,
      "Content-Length": String(size),
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    });
    const video = mimeType === "video/mp4" || mimeType === "video/webm";
    if (video) headers.set("Accept-Ranges", "bytes");
    if (request.method === "HEAD") return new Response(null, { headers });

    // This route emits no representation validator for If-Range to match.
    const range = video && !request.headers.has("If-Range")
      ? parseByteRange(request.headers.get("Range") ?? "", size)
      : undefined;
    if (range === "unsatisfiable") {
      headers.set("Content-Range", `bytes */${size}`);
      headers.set("Content-Length", "0");
      return new Response(null, { status: 416, headers });
    }
    const start = range?.start ?? 0;
    const length = range ? range.end - start + 1 : size;
    if (range) {
      headers.set("Content-Range", `bytes ${start}-${range.end}/${size}`);
      headers.set("Content-Length", String(length));
    }
    // A web stream counts chunks by default. Set its own limit explicitly so
    // a slow reader cannot queue an entire video behind the response.
    const body = Readable.toWeb(file.createReadStream(range), {
      strategy: { highWaterMark: 1 },
    }) as ReadableStream<Uint8Array>;
    const response = new Response(body, { status: range ? 206 : 200, headers });
    streaming = true;
    return response;
  } finally {
    if (!streaming) await file.close();
  }
}
