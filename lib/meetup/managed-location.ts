import type { Prisma } from "@prisma/client";
import { stagingOrigin } from "../staging-config";
import { verifiedStagingWorkspace } from "../staging-workspace";
import { ownsProfessorWorkspace } from "../professor-workspace";
import { adminManagedLocation } from "./test-location";

// The hosted switch is an independent opt-in. Never extend the local
// professor workspace check used by mail, onboarding and other tools.
export function stagingLocationOrigin(env: NodeJS.ProcessEnv = process.env) {
  if (env.STAGING_DEVELOPER_MODE !== "1" || env.PROFESSOR_DEMO_ORIGIN ||
      env.MRT_TEST_RUN_ID || env.MRT_TEST_DATABASE_URL || env.MEETUP_TEST_LOCATION_ENABLED)
    return null;
  return stagingOrigin(env);
}

export function stagingLocationRequest(request: Request, origin: string) {
  const headers = request.headers;
  const site = headers.get("sec-fetch-site");
  return headers.get("host") === new URL(origin).host &&
    (!site || site === "same-origin") &&
    ((request.method === "GET" && !headers.has("origin")) || headers.get("origin") === origin);
}

// Check the current DB session on every location read/write, including
// check-ins and final authorization. Never let an env flag stand in for this.
export async function verifiedLocationWorkspace(db: Pick<Prisma.TransactionClient, "$queryRaw">) {
  if (stagingLocationOrigin()) return verifiedStagingWorkspace(db);
  return adminManagedLocation() && ownsProfessorWorkspace(db);
}
