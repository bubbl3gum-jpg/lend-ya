import { createHash, createHmac } from "node:crypto";
import { access, constants, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Prisma } from "@prisma/client";
import { ownsProfessorWorkspace } from "../professor-workspace";

type Env = NodeJS.ProcessEnv;
type Actor = { id: number; role: string; accountStatus: string };
type Database = Pick<Prisma.TransactionClient, "$queryRaw" | "user">;

function professorConfigured(env: Env) {
  return !!(env.PROFESSOR_DEMO_ORIGIN || env.HUSTLEN_PROFESSOR_ONBOARDING);
}

// Enrollment is explicit. An unrelated Next server with prepared assets can
// still offer voluntary comparison on the account page without a pending step.
export function photoOnboardingOrigin(env: Env = process.env) {
  const origin = env.PHOTO_ONBOARDING_ORIGIN;
  if (!origin) return null;
  try {
    const url = new URL(origin);
    if (url.origin !== origin) return null;
    if (professorConfigured(env)) {
      return env.NODE_ENV === "development" && env.HUSTLEN_PROFESSOR_ONBOARDING === "once" &&
        env.PROFESSOR_DEMO_ORIGIN === origin && /^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(origin)
        ? origin : null;
    }
    if (url.protocol === "https:") return origin;
    return env.NODE_ENV === "development" && url.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ? origin : null;
  } catch {
    return null;
  }
}

export function photoRequestAllowed(request: Request, origin: string, multipart = false) {
  const contentType = request.headers.get("content-type") ?? "";
  return request.headers.get("origin") === origin &&
    request.headers.get("host") === new URL(origin).host &&
    (multipart ? /^multipart\/form-data;\s*boundary=[A-Za-z0-9_-]{1,70}$/i.test(contentType) : contentType === "application/json") &&
    !new URL(request.url).search &&
    (!request.headers.has("sec-fetch-site") || request.headers.get("sec-fetch-site") === "same-origin");
}

// Preparation checks model digests. Avoid trapping people on a
// camera screen when the model or WASM bundle wasn't installed on this server.
export async function cameraAssetsReady() {
  const assets = ["worker.mjs", "model.mjs", "assets/detector.onnx", "assets/recognizer.onnx",
    "assets/ort.wasm.min.mjs", "assets/ort-wasm-simd-threaded.mjs", "assets/ort-wasm-simd-threaded.wasm"];
  try {
    const files = await Promise.all(assets.map(async name => {
      const path = join(process.cwd(), "public/practice-face", name);
      await access(path, constants.R_OK);
      return stat(path);
    }));
    return files.every(file => file.isFile() && file.size > 0);
  } catch {
    return false;
  }
}

export async function photoWorkspaceReady(database: Pick<Database, "$queryRaw">, env: Env = process.env) {
  return !professorConfigured(env) || (!!photoOnboardingOrigin(env) && await ownsProfessorWorkspace(database, env));
}

const ordinaryPhotoUser = {
  role: "USER", accountStatus: "ACTIVE", staffAssociation: null, chatReviewer: null,
} as const;

export async function portraitAvailable(actor: Actor | null, database: Database, env: Env = process.env) {
  if (!actor || actor.role !== "USER" || actor.accountStatus !== "ACTIVE" ||
      !await photoWorkspaceReady(database, env)) return false;
  return !!await database.user.findFirst({
    where: { id: actor.id, ...ordinaryPhotoUser }, select: { id: true },
  });
}

// Binds a private UI acknowledgment to the session which opened the camera.
// This is never trusted as proof of identity, liveness, or even a face match.
export function photoSessionStep(userId: number, token: string) {
  return createHmac("sha256", token).update("photo-onboarding-v1:" + userId).digest("hex");
}

export async function recordPhotoAcknowledgement(
  database: Pick<Prisma.TransactionClient, "photoOnboarding">, userId: number, token: string,
) {
  // One account-scoped UI receipt only. Recheck session and role in the write.
  // Never accept document data or set a trust, authorization or identity flag.
  const now = new Date();
  const where = {
    userId,
    user: { ...ordinaryPhotoUser, authSessions: { some: {
      tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: { gt: now },
    } } },
  };
  const result = await database.photoOnboarding.updateMany({
    where: { ...where, completedAt: null }, data: { completedAt: now },
  });
  // Keep the first timestamp on retries after a lost response.
  return result.count === 1 || !!await database.photoOnboarding.findFirst({
    where: { ...where, completedAt: { not: null } },
  });
}
