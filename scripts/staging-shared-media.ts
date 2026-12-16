import type { IncomingMessage, ServerResponse } from "node:http";
import https from "node:https";
import { pipeline } from "node:stream/promises";

// Keep the original service responsible for the file AND its database transaction.
// Only these listing routes use disk. Booking evidence lives in the shared database.
const mediaPath = /^\/(?:api\/listing-media|uploads\/listings)\/([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\.(?:jpg|png|webp|mp4|webm))\/?$/;

function sharedPath(request: IncomingMessage) {
  const path = request.url!.split("?", 1)[0];
  if (request.method === "GET" || request.method === "HEAD") {
    const media = mediaPath.exec(path);
    return media ? "/api/listing-media/" + media[1] : null;
  }
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "multipart/form-data") return null;
  if (request.method === "POST" && /^\/api\/listings\/?$/.test(path)) return "/api/listings";
  if (request.method === "PATCH" && /^\/api\/listings\/\d+\/?$/.test(path)) return path.replace(/\/$/, "");
  return null;
}

function unavailable(response: ServerResponse) {
  response.writeHead(502, { "Content-Type": "application/json" });
  response.end(JSON.stringify({ error: "Listing media is temporarily unavailable. Check the listing before retrying." }));
}

/** Called only after stagingIngress has checked the host, write origin and invitation. */
export async function serveSharedListingMedia(
  origin: string, request: IncomingMessage, response: ServerResponse,
): Promise<boolean> {
  const path = sharedPath(request);
  if (!path) return false;
  const upload = request.method === "POST" || request.method === "PATCH";
  const headers: Record<string, string> = {
    authorization: request.headers.authorization!,
    "accept-encoding": "identity",
  };
  // Pass just this user's app session. The original app enforces visibility and ownership.
  const session = request.headers.cookie?.split(";").map(value => value.trim())
    .find(value => /^p2p_session=[A-Za-z0-9_-]{43}$/.test(value));
  if (session) headers.cookie = session;
  if (upload) {
    if (Number(request.headers["content-length"]) > 60 * 1024 * 1024 + 65536) {
      response.writeHead(413, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: "The combined photo and video size must be 60 MB or smaller." }));
      return true;
    }
    headers.origin = origin;
    headers["content-type"] = request.headers["content-type"]!;
    if (request.headers["content-length"]) headers["content-length"] = request.headers["content-length"];
  } else {
    if (request.headers.range) headers.range = request.headers.range;
    if (typeof request.headers["if-range"] === "string") headers["if-range"] = request.headers["if-range"];
  }

  const controller = new AbortController();
  const abort = () => controller.abort();
  response.once("close", abort);
  const timer = setTimeout(abort, 120_000);
  try {
    // Native HTTPS streams multipart data and byte ranges without following redirects.
    const upstream = await new Promise<IncomingMessage>((resolve, reject) => {
      const call = https.request(new URL(path, origin), {
        method: request.method, headers, signal: controller.signal,
      }, resolve);
      call.on("error", reject);
      if (upload) request.pipe(call);
      else call.end();
    });
    const status = upstream.statusCode!;
    if (!upload && status === 404) {
      // Earlier preview uploads may still be on this service's own disk.
      // The local route performs the same database and access checks.
      upstream.destroy();
      return false;
    }
    if ((status >= 300 && status < 400) || status >= 500 || upstream.headers["www-authenticate"]) {
      upstream.destroy();
      unavailable(response);
      return true;
    }
    for (const key of ["content-type", "content-length", "content-range", "accept-ranges",
      "content-security-policy", "cross-origin-resource-policy", "x-content-type-options"]) {
      const value = upstream.headers[key];
      if (value !== undefined) response.setHeader(key, value);
    }
    response.setHeader("Vary", "Cookie");
    response.writeHead(status);
    await pipeline(upstream, response);
  } catch {
    // Never retry a write. Its transaction may already have committed.
    if (!response.headersSent && !response.destroyed) unavailable(response);
    else response.destroy();
  } finally {
    clearTimeout(timer);
    response.off("close", abort);
    abort();
  }
  return true;
}
