import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { stagingOrigin } from "./staging-config";
type Database = Pick<Prisma.TransactionClient, "$queryRaw">;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const railwayHost = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.railway\.internal$/;
export const stagingDatabase = "hustlen_test_railway_staging";
export const stagingRole = "lendya_staging_app";

/** Fail closed on local overrides, public TCP proxies and connection-string options. */
export function stagingDatabaseBinding(env: NodeJS.ProcessEnv = process.env) {
  const project = env.RAILWAY_PROJECT_ID;
  const environment = env.RAILWAY_ENVIRONMENT_ID;
  if (!stagingOrigin(env) ||
      !project || !uuid.test(project) || !environment || !uuid.test(environment) ||
      env.MRT_TEST_RUN_ID || env.MRT_TEST_DATABASE_URL || env.TEST_DATABASE_URL ||
      env.PROFESSOR_DEMO_ORIGIN || env.FOUNDER_DECISION_DATABASE_URL) return null;
  try {
    const app = new URL(env.DATABASE_URL ?? "");
    if (!["postgres:", "postgresql:"].includes(app.protocol) || !railwayHost.test(app.hostname) ||
        app.port !== "5432" || app.pathname !== "/" + stagingDatabase || app.search || app.hash ||
        app.username !== stagingRole || !/^[a-zA-Z0-9_-]{32,128}$/.test(app.password)) return null;
    const marker = `lendya-staging-v1:${project}:${environment}`;
    // A genuine isolated test target. Existing migration guards require this
    // marker format. The login is bound to both unabridged Railway IDs too.
    const databaseMarker = "hustlen-mrt-test:" + createHash("sha256").update(marker).digest("hex").slice(0, 24);
    return { app, marker, databaseMarker };
  } catch {
    return null;
  }
}

/** Check the effective PostgreSQL login and deployment marks on every privileged use. */
export async function verifiedStagingWorkspace(database?: Database): Promise<boolean> {
  const binding = stagingDatabaseBinding();
  if (!binding || process.env.STAGING_OWNER_DATABASE_URL) return false;
  try {
    const db = database ?? (await import("./prisma")).prisma;
    const [row] = await db.$queryRaw<{ allowed: boolean }[]>`
      SELECT d.datname = ${stagingDatabase} AND r.rolname = ${stagingRole} AND current_user = session_user
        AND r.oid <> d.datdba AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole
          OR r.rolinherit OR r.rolreplication OR r.rolbypassrls)
        AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
        AND shobj_description(d.oid,'pg_database') = ${binding.databaseMarker}
        AND shobj_description(r.oid,'pg_authid') = ${binding.marker}
        AND NOT has_database_privilege(d.oid, 'CREATE')
        AND NOT has_schema_privilege('public','CREATE')
        AND NOT has_schema_privilege('manual_panel','CREATE')
        AND NOT has_schema_privilege('founder_decision','USAGE')
        AND NOT has_column_privilege('public."User"', 'role', 'UPDATE')
        AND NOT has_any_column_privilege('public."Dispute"', 'UPDATE')
        AND NOT has_any_column_privilege('manual_panel.location_event','INSERT,UPDATE')
        AND NOT has_table_privilege('manual_panel.location_event','DELETE')
        AND NOT has_table_privilege('public."AdminAuditLog"', 'DELETE')
        AS allowed
      FROM pg_database d, pg_roles r WHERE d.datname = current_database() AND r.rolname = current_user`;
    return row?.allowed === true;
  } catch {
    return false;
  }
}
