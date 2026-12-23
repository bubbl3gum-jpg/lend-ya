import { createServer, request } from "node:http";
import { access, constants } from "node:fs/promises";
import { join } from "node:path";
import next from "next";
import { primaryStagingService } from "../lib/staging-config";
import { verificationReady } from "./staging-verify";
import { globalChatEnabled } from "../lib/chat/config";
import { stagingIngress } from "./staging-ingress";

// A deployment must render the real marketplace under the restricted DB role.
// Test Basic authentication and app authentication separately, without any
// user session, fixture records or external traffic.
function probe(port: number, path: string, invite: boolean, expected: number) {
  const host = new URL(process.env.STAGING_ORIGIN!).host;
  const authorization = "Basic " + Buffer.from("tester:" + process.env.STAGING_ACCESS_PASSWORD).toString("base64");
  return new Promise<void>((resolve, reject) => {
    request({ hostname: "127.0.0.1", port, path, signal: AbortSignal.timeout(20_000),
      headers: { host, "x-forwarded-proto": "https", ...(invite ? { authorization } : {}) },
    }, (res) => {
      res.on("error", reject);
      res.resume();
      res.on("end", () => {
        if (res.statusCode !== expected || (invite && res.headers["www-authenticate"])) {
          reject(new Error("Staging route check failed."));
        } else resolve();
      });
    }).on("error", reject).end();
  });
}
async function start() {
  const port = Number(process.env.PORT);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 ||
      process.env.RAILWAY_VOLUME_MOUNT_PATH !== join(process.cwd(), "storage")) {
    throw new Error("Invalid staging port or volume.");
  }
  await access("storage/listings", constants.W_OK | constants.R_OK);
  await verificationReady();
  if (primaryStagingService(process.env)) {
    const { prisma } = await import("../lib/prisma");
    const purge = () => prisma.$queryRaw`SELECT manual_panel.purge_expired_signup_photos()`;
    await purge();
    // Expiry is checked on each read even when sleeping delays physical deletion.
    setInterval(() => {
      void purge().catch(() => console.error("Staging signup photo cleanup failed."));
    }, 3_600_000).unref();
  }
  console.log("Staging database, restricted role, private media volume, meetup settings and first sign-in face comparison ready.");
  const app = next({ dev: false, hostname: "0.0.0.0", port });
  const handle = app.getRequestHandler();
  const serve = stagingIngress(async (req, res) => { await handle(req, res); });
  await app.prepare();
  let ready = false;
  const server = createServer((req, res) => {
    if (!ready && req.socket.remoteAddress !== "127.0.0.1") {
      res.writeHead(503).end();
      return;
    }
    void serve(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  server.on("upgrade", (_, socket) => socket.destroy());
  await new Promise<void>((resolve, reject) =>
    server.once("error", reject).listen(port, "0.0.0.0", resolve));
  await probe(port, "/", false, 401);
  await probe(port, "/login", true, 200);
  await probe(port, "/api/auth/me", true, 401);
  if (globalChatEnabled()) {
    await probe(port, "/api/conversations/unread", true, 401);
    await probe(port, "/api/admin/chat/cases", true, 401);
    await probe(port, "/api/admin/chat/logs", true, 401);
    console.log("Staging moderation queue and chat logs deny unauthenticated access.");
    console.log("Staging listing chat enabled. Database permissions confirmed. Unauthenticated inbox denied.");
  }
  await probe(port, "/", true, 200);
  delete process.env.STAGING_ACCESS_PASSWORD;
  ready = true;
  console.log("Staging startup passed. Invitation required, sign-in and marketplace available, anonymous session denied.");
}
void start().catch(() => {
  console.error("Staging startup stopped. Check runtime role, station import, meetup settings, invitation, camera assets, origin, routes and mounted volume.");
  process.exit(1);
});
