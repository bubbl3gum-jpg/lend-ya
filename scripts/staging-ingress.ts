import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { primaryStagingOrigin, stagingOrigin } from "../lib/staging-config";
import { serveSharedListingMedia } from "./staging-shared-media";

type Handler = (request: IncomingMessage, response: ServerResponse) => Promise<void>;
const digest = (text: string) => createHash("sha256").update(text).digest();

/** Enclose every Next route, static file and rewrite in the same invitation gate. */
export function stagingIngress(handle: Handler, env: NodeJS.ProcessEnv = process.env): Handler {
  const origin = stagingOrigin(env);
  const password = env.STAGING_ACCESS_PASSWORD;
  if (!origin || !password || !/^[a-zA-Z0-9_-]{32,128}$/.test(password)) {
    throw new Error("Missing private staging access settings.");
  }
  const expected = digest("Basic " + Buffer.from("tester:" + password).toString("base64"));
  const host = new URL(origin).host;
  const primary = primaryStagingOrigin(env);
  return async (request, response) => {
    const { headers, method, url } = request;
    response.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Permissions-Policy", "camera=(self), geolocation=(self), microphone=()");
    const read = method === "GET" || method === "HEAD";
    if (read && url === "/_staging/health" &&
        (headers.host === "healthcheck.railway.app" || headers.host === host)) {
      response.writeHead(200).end("ready");
      return;
    }
    if (headers.host !== host || headers["x-forwarded-proto"] !== "https" ||
        (headers["x-forwarded-host"] && headers["x-forwarded-host"] !== host) ||
        !url?.startsWith("/") || url.startsWith("//")) {
      response.writeHead(403).end();
      return;
    }
    if (!read && (headers.origin !== origin ||
        (headers["sec-fetch-site"] && headers["sec-fetch-site"] !== "same-origin"))) {
      response.writeHead(403).end();
      return;
    }
    if (!timingSafeEqual(expected, digest(headers.authorization ?? ""))) {
      response.writeHead(401, { "WWW-Authenticate": 'Basic realm="Lend-Ya staging", charset="UTF-8"' })
        .end("Private staging. Use the tester credentials provided by the workspace owner.");
      return;
    }
    if (primary && await serveSharedListingMedia(primary, request, response)) return;
    // App sessions and actor authorization remain separate from access to the test site.
    delete headers.authorization;
    headers["x-forwarded-host"] = host;
    headers["x-forwarded-port"] = "443";
    await handle(request, response);
  };
}
