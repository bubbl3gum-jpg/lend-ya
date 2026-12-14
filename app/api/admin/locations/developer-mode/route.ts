import { adminApi, AdminInputError } from "@/lib/admin/auth";
import { adminMutation } from "@/lib/admin/mutations";
import { prisma } from "@/lib/prisma";
import { ownsProfessorWorkspace, readLocationMode, type LocationMode } from "@/lib/professor-workspace";
import {
  adminManagedLocation,
  clearLocationRevision,
} from "@/lib/meetup/test-location";

function checkOrigin(request: Request) {
  const origin = process.env.PROFESSOR_DEMO_ORIGIN;
  if (process.env.NODE_ENV !== "development" || !adminManagedLocation() || !origin)
    throw new AdminInputError("Unavailable.", 404);
  if (request.headers.get("host") !== new URL(origin).host
    || request.headers.get("sec-fetch-site") === "cross-site")
    throw new AdminInputError("Open the local demo address.", 403);
  if (request.method === "POST" && (request.headers.get("origin") !== origin
    || request.headers.get("x-demo-location") !== "1"
    || request.headers.get("content-type")?.split(";")[0] !== "application/json"))
    throw new AdminInputError("Use the Admin location switch.", 403);
}

export function GET(request: Request) {
  return adminApi(async () => {
    checkOrigin(request);
    if (!await ownsProfessorWorkspace(prisma)) throw new AdminInputError("Unavailable.", 404);
    return readLocationMode(prisma);
  });
}

export function POST(request: Request) {
  return adminMutation(request, async (adminId, body) => {
    checkOrigin(request);
    if (Object.keys(body).length !== 2 || typeof body.enabled !== "boolean"
      || typeof body.revision !== "string" || !/^[0-9a-f]{32}$/.test(body.revision))
      throw new AdminInputError("Invalid location setting.");
    const { enabled, revision } = body;
    const result = await prisma.$transaction(async tx => {
      if (!await ownsProfessorWorkspace(tx)) throw new AdminInputError("Unavailable.", 404);
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(73491, 2)`;
      const mode = await readLocationMode(tx);
      if (mode.revision !== revision)
        throw new AdminInputError("Another tab changed Developer Mode. Refresh and try again.", 409);
      if (enabled === mode.enabled) return mode;
      const [updated] = await tx.$queryRaw<LocationMode[]>`
        INSERT INTO manual_panel.location_event(enabled, actor_id)
        VALUES (${enabled}, ${adminId}) RETURNING enabled, revision`;
      return updated;
    });
    if (result.revision !== revision) clearLocationRevision(revision);
    return result;
  });
}
