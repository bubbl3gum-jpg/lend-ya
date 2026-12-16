import { databaseMarker, staffReadMarker, type MarkerDatabase } from "../disposable-database-markers";
import { disposableDatabaseUrl } from "../disposable-database-url";
export const FIXTURE_POLICY = "hustlen-listing-read-fixture-v1";
export function staffReadPilotConfig(
  env: Record<string, string | undefined> = process.env,
) {
  if (
    env.NODE_ENV !== "development" ||
    env.HUSTLEN_STAFF_READ_PILOT !== "owned-synthetic-only" ||
    !/^[a-f0-9]{24}$/.test(env.MRT_TEST_RUN_ID ?? "") ||
    env.DATABASE_URL !== env.TEST_DATABASE_URL ||
    env.DATABASE_URL !== env.MRT_TEST_DATABASE_URL
  )
    throw Error("Staff read pilot unavailable");
  const database = disposableDatabaseUrl(env.DATABASE_URL, undefined, env),
    origin = env.HUSTLEN_STAFF_READ_ORIGIN;
  if (!origin) throw Error("Explicit development origin required");
  const u = new URL(origin);
  if (
    u.origin !== origin ||
    u.protocol !== "http:" ||
    u.hostname !== "localhost" ||
    !u.port ||
    u.username ||
    u.password
  )
    throw Error("Exact development origin required");
  return {
    database,
    runId: env.MRT_TEST_RUN_ID!,
    origin,
    realm: {
      rpId: "localhost",
      origin,
      rpName: "Hustlen' synthetic staff-read pilot",
    },
  };
}
export async function assertStaffReadOwnership(
  db: MarkerDatabase,
  config: ReturnType<typeof staffReadPilotConfig>,
) {
  const row = await databaseMarker(db);
  if (
    row?.name !== config.database.pathname.slice(1) ||
    row?.marker !== `hustlen-mrt-test:${config.runId}`
  )
    throw Error("Owned pilot required");
  const schema = await staffReadMarker(db);
  if (schema?.marker !== `hustlen-staff-read-fixture:${config.runId}`)
    throw Error("Synthetic fixture required");
}
