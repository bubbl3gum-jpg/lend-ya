import { Prisma, type PrismaClient } from "@prisma/client";
import type { Pool } from "pg";

export type MarkerDatabase = Pick<PrismaClient, "$queryRaw"> | Pick<Pool, "query">;
type Marker = { name?: string; marker: string | null };

// The development web process uses Prisma, while the fixture workers use pg.
// Keep the SQL fixed here. Neither caller supplies a SQL string or identifier.
async function readMarker(db: MarkerDatabase, query: Prisma.Sql) {
  const rows = "$queryRaw" in db
    ? await db.$queryRaw<Marker[]>(query)
    : (await db.query<Marker>(query.text, query.values)).rows;
  return rows[0];
}

export function databaseMarker(db: MarkerDatabase) {
  return readMarker(db, Prisma.sql`
    SELECT current_database() AS name, shobj_description(oid, 'pg_database') AS marker
    FROM pg_database WHERE datname = current_database()`);
}

export function staffReadMarker(db: MarkerDatabase) {
  return readMarker(db, Prisma.sql`
    SELECT obj_description(oid, 'pg_namespace') AS marker
    FROM pg_namespace WHERE nspname = 'hustlen_staff_read_fixture'`);
}
