import type { PrismaClient } from "@prisma/client";
import { disposableDatabaseUrl } from "../disposable-database-url";

/** Exposes the optional camera exercise only inside its owned local demo. */
export async function portraitPracticeAvailable(
  actor: { accountStatus: string; role: string },
  database: Pick<PrismaClient, "$queryRaw">,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const id = env.MRT_TEST_RUN_ID;
  if (env.NODE_ENV !== "development" || env.HUSTLEN_PORTRAIT_PRACTICE !== "owned-sample-card"
    || actor.role !== "USER" || actor.accountStatus !== "ACTIVE"
    || !id || !/^[a-f0-9]{24}$/.test(id) || env.DATABASE_URL !== env.MRT_TEST_DATABASE_URL) return false;

  try {
    const target = disposableDatabaseUrl(env.DATABASE_URL, undefined, env);
    const expectedName = `hustlen_test_professor_${id}`;
    const expectedRole = `professor_app_${id}`;
    if (target.pathname !== "/" + expectedName || target.username !== expectedRole) return false;
    const [row] = await database.$queryRaw<{
      name: string; role: string; dbMarker: string | null; roleMarker: string | null;
    }[]>`
      SELECT d.datname AS name, r.rolname AS role,
             shobj_description(d.oid, 'pg_database') AS "dbMarker",
             shobj_description(r.oid, 'pg_authid') AS "roleMarker"
        FROM pg_database d, pg_roles r
       WHERE d.datname = current_database() AND r.rolname = current_user
    `;
    return row?.name === expectedName && row.role === expectedRole
      && row.dbMarker === `hustlen-mrt-test:${id}` && row.roleMarker === `manual-professor-${id}`;
  } catch {
    return false;
  }
}
