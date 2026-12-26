import { createServer, request } from "node:http";
import { access, constants } from "node:fs/promises";
import { join } from "node:path";
import next from "next";
import { verificationReady } from "./staging-verify";
import { primaryStagingService } from "../lib/staging-config";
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
      const checkForm = invite && (path === "/login" || path === "/register");
      let html = "";
      if (checkForm) {
        res.setEncoding("utf8");
        res.on("data", fragment => { html += fragment; });
      } else res.resume();
      res.on("end", () => {
        if (checkForm) {
          const fields = html.match(/<input\b[^>]*>/gi) ?? [];
          const required = (type: string) => fields.some(field =>
            field.includes('type="' + type + '"') && /\srequired\b/.test(field));
          const hasContact = fields.some(field => /type="(tel|checkbox)"/.test(field));
          if (!required("email") || !required("password") ||
              (path === "/login" ? hasContact : primaryStagingService(process.env) && (!required("tel") || !required("checkbox")))) {
            reject(new Error("Staging authentication form check failed."));
            return;
          }
        }
        if (res.statusCode !== expected || (invite && res.headers["www-authenticate"])) {
          reject(new Error("Staging route check failed."));
        } else resolve();
      });
    }).on("error", reject).end();
  });
}
// Drafts become unusable at 24 hours even between cleanups. Keep cleanup
// independent of page visits, including on a quiet test deployment.
async function cleanVideoDrafts() {
  try {
    const { prisma } = await import("../lib/prisma");
    const { discardClip } = await import("../lib/video-storage");
    const expired = await prisma.$queryRaw<{id:string}[]>`SELECT manual_panel.expire_videos() id`;
    for (const row of expired) await discardClip(row.id);
  } catch {
    console.error("Handoff draft cleanup unavailable.");
  }
}
// Each sweep uses the database clock and commits the cancellation, hold
// release and trust history together. Schedule only after the last call ends.
async function sweepPickups() {
  try {
    const { prisma } = await import("../lib/prisma");
    const [row] = await prisma.$queryRaw<{ count: number }[]>`SELECT manual_panel.expire_pickups() AS count`;
    if (row.count) console.log("Expired missed pickups:", row.count);
  } catch {
    console.error("Pickup attendance sweep failed. Retrying.");
  }
  setTimeout(sweepPickups, 10_000).unref();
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
    await access("storage/handoff-videos", constants.W_OK | constants.R_OK);
    void cleanVideoDrafts();
    setInterval(cleanVideoDrafts, 3600_000).unref();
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
  await probe(port, "/register", true, 200);
  if (primaryStagingService(process.env)) {
    console.log("Verified email/password login and required phone and consent on signup.");
  }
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
  if (primaryStagingService(process.env)) {
    void sweepPickups();
    console.log("Automatic pickup attendance enabled.");
  }
  ready = true;
  console.log("Staging startup passed. Invitation required, sign-in and marketplace available, anonymous session denied.");
}
void start().catch(() => {
  console.error("Staging startup stopped. Check runtime role, station import, meetup settings, invitation, camera assets, origin, routes and mounted volume.");
  process.exit(1);
});
