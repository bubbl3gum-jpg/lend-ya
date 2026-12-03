import assert from "node:assert/strict";
import type { Client } from "pg";
import { connectTestDatabase } from "./test-database";

/** Count real lock waits, including PostgreSQL's soft blocker queue, before releasing. */
export async function waitForListingLocks(db: Client, pid: number, count: number) {
  const started = performance.now();
  const until = started + 3000;
  do {
    const rows = (await db.query(`WITH RECURSIVE blocked AS (
      SELECT pid,query FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))
      UNION
      SELECT a.pid,a.query FROM pg_stat_activity a JOIN blocked b ON b.pid=ANY(pg_blocking_pids(a.pid)) WHERE a.datname=current_database()
    ) SELECT DISTINCT pid,query FROM blocked WHERE query LIKE '%Listing%' AND query LIKE '%FOR UPDATE%'`, [pid])).rows;
    if (rows.length === count) {
      console.log(JSON.stringify({ case: "observed listing lock waits", waiters: rows.length, observationMs: Math.round(performance.now()-started) }));
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 20));
  } while (performance.now() < until);
  assert.fail(`Did not observe ${count} API listing-lock waiter(s); race not established.`);
}
export async function withListingWaiters<T>(db: Client, listingId: number, start: () => Promise<T>[]) {
  const blocker = await connectTestDatabase();
  let requests: Promise<T>[] = [];
  try {
    await blocker.query("BEGIN");
    await blocker.query('SELECT id FROM "Listing" WHERE id=$1 FOR UPDATE', [listingId]);
    const pid = (await blocker.query("SELECT pg_backend_pid() pid")).rows[0].pid;
    requests = start();
    await waitForListingLocks(db, pid, requests.length);
    await blocker.query("COMMIT");
    return await Promise.all(requests);
  } finally {
    await blocker.query("ROLLBACK");
    await Promise.allSettled(requests);
    await blocker.end();
  }
}
