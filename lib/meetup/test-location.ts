import { disposableDatabaseUrl } from "../disposable-database-url";
import { createHash, randomBytes } from "node:crypto";

export const TEST_LOCATION_TTL = 60 * 60 * 1000;
export type TestCentre = {
  generation: string;
  binding?: { revision: string; purpose: "PICKUP" | "RETURN" };
  latitude: number;
  longitude: number;
  expiresAt: number;
  acknowledgements: Set<number>;
};
// Deliberately process-local: no disk, database, coordinates in DTOs, or restart recovery.
// A different worker/restart fails closed. Use a single dev server for this demo.
// Webpack route bundles can load separate copies of this module in one worker.
// Share only within that process and exact test binding; never persist or carry
// centres into another database, run, allowlist, mode, worker or restart.
const shared = globalThis as typeof globalThis & {
  hustlenTestCentres?: { scope: string; centres: Map<number, TestCentre> };
};
function testCentres() {
  const scope = createHash("sha256").update(JSON.stringify([
    "test-location-v1", process.env.NODE_ENV, process.env.DATABASE_URL,
    process.env.MRT_TEST_DATABASE_URL, process.env.MRT_TEST_RUN_ID,
    process.env.MEETUP_TEST_LOCATION_ENABLED, process.env.MEETUP_TEST_LOCATION_USER_IDS,
    process.env.MEETUP_PREVIEW_USER_IDS, process.env.PROFESSOR_DEMO_ORIGIN,
    process.env.LENDYA_STAGING, process.env.STAGING_ORIGIN, process.env.STAGING_DEVELOPER_MODE,
    process.env.RAILWAY_PROJECT_ID, process.env.RAILWAY_ENVIRONMENT_ID,
  ])).digest("hex");
  if (shared.hustlenTestCentres?.scope !== scope)
    shared.hustlenTestCentres = { scope, centres: new Map() };
  return shared.hustlenTestCentres.centres;
}

export function clearLocationRevision(revision: string) {
  const centres = testCentres();
  for (const [id, centre] of centres)
    if (centre.binding?.revision === revision) centres.delete(id);
}

export function currentTestCentre(id: number, now = Date.now()) {
  const centres = testCentres();
  const centre = centres.get(id);
  if (centre && centre.expiresAt <= now) {
    centres.delete(id);
    return undefined;
  }
  return centre;
}
export function revokeTestCentre(id: number) {
  testCentres().delete(id);
}
/** A delayed commit must never retire the next simulated meetup. */
export function retireTestCentre(id: number, generation: string | undefined) {
  const centres = testCentres();
  if (generation && centres.get(id)?.generation === generation) centres.delete(id);
}
export function createTestCentre(
  id: number,
  uid: number,
  latitude: number,
  longitude: number,
  binding?: TestCentre["binding"],
) {
  const centres = testCentres();
  const centre: TestCentre = {
    binding,
    generation: randomBytes(16).toString("hex"),
    latitude,
    longitude,
    expiresAt: Date.now() + TEST_LOCATION_TTL,
    acknowledgements: new Set([uid]),
  };
  centres.set(id, centre);
  const generation = centre.generation;
  setTimeout(() => {
    if (centres.get(id)?.generation === generation) centres.delete(id);
  }, TEST_LOCATION_TTL).unref();
  return centre;
}
export function adminManagedLocation(env: Record<string, string | undefined> = process.env) {
  return env.MEETUP_TEST_LOCATION_ENABLED === "admin-controlled"
    && /^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(env.PROFESSOR_DEMO_ORIGIN ?? "");
}
export function testLocationEnvironment(
  env: Record<string, string | undefined> = process.env,
) {
  try {
    disposableDatabaseUrl(env.DATABASE_URL, undefined, env);
    return (
      env.NODE_ENV === "development" &&
      (env.MEETUP_TEST_LOCATION_ENABLED === "true" || adminManagedLocation(env)) &&
      env.DATABASE_URL === env.MRT_TEST_DATABASE_URL &&
      /^[a-f0-9]{24}$/.test(env.MRT_TEST_RUN_ID ?? "")
    );
  } catch {
    return false;
  }
}
export function testLocationParticipant(uid: number) {
  return (process.env.MEETUP_TEST_LOCATION_USER_IDS ?? "")
    .split(",")
    .some((id) => /^[1-9][0-9]*$/.test(id.trim()) && Number(id.trim()) === uid);
}

/** Shared issuance/redemption gate. Old check-ins never resurrect a removed centre. */
export function testChecksMatch(
  centre: TestCentre | undefined,
  checks: Array<{ outcome: string; reason: string; policyVersion: string }>,
  now = Date.now(),
) {
  return (
    !!centre &&
    centre.expiresAt > now &&
    checks.length === 2 &&
    checks.every(
      (check) =>
        check.outcome === "UNAVAILABLE" &&
        check.reason === "TEST_LOCATION" &&
        check.policyVersion === centre.generation,
    )
  );
}
