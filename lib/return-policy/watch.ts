import { setTimeout as pause } from "node:timers/promises";
import { Client } from "pg";
import { disposableDatabaseUrl } from "../disposable-database-url";
import { stagingDatabase, stagingRole } from "../staging-workspace";

// Separate from the web process. Never accept an owner login, proxy or shared host.
export async function watchReturns(env: NodeJS.ProcessEnv, signal: AbortSignal, once = false) {
  const url = disposableDatabaseUrl(env.DATABASE_URL, undefined, env);
  if (env.RAILWAY_PROJECT_ID || env.LENDYA_STAGING || env.STAGING_OWNER_DATABASE_URL ||
      env.NODE_ENV === "production" || url.username !== stagingRole ||
      url.hostname !== "127.0.0.1" || url.pathname !== "/" + stagingDatabase)
    throw Error("Use the restricted disposable return fixture.");
  const db = new Client({ connectionString: url.href, connectionTimeoutMillis: 5000 });
  db.on("error", () => { /* The next query fails closed on lost connections. */ });
  try {
    await db.connect();
    const proof = await db.query(`
      SELECT FROM pg_database d JOIN pg_roles r ON r.rolname=current_user
      WHERE d.datname=current_database() AND current_database()=$1 AND current_user=$2
        AND current_user=session_user AND NOT r.rolsuper AND NOT r.rolbypassrls AND r.oid<>d.datdba
        AND inet_server_addr()='127.0.0.1'::inet AND shobj_description(r.oid,'pg_authid') LIKE 'lendya-staging-v1:%'
        AND shobj_description(d.oid,'pg_database')='hustlen-mrt-test:' ||
          left(encode(sha256(convert_to(shobj_description(r.oid,'pg_authid'),'UTF8')),'hex'),24)
        AND to_regclass('manual_panel.arrival_charges') IS NOT NULL`, [stagingDatabase, stagingRole]);
    if (!proof.rowCount) throw Error("No owned return fixture.");
    while (!signal.aborted) {
      await db.query("SELECT manual_panel.sweep_returns()");
      if (once) return;
      await pause(60_000, undefined, { signal }).catch(error => {
        if (!signal.aborted) throw error;
      });
    }
  } finally {
    await db.end();
  }
}
