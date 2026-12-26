import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { bookingCheckpointRows, queueRows } from "../lib/admin/workbench-sql";
import { historicalMeetupProof } from "./support/historical-meetup-proof";
import { connectTestDatabase } from "./support/test-database";

test("listing history, investigation plans and old-writer fencing on owned synthetic histories", async t => {
  const db = await connectTestDatabase();
  t.after(() => db.end());
  const { rows: users } = await db.query(`INSERT INTO "User"(name,email,"passwordHash","updatedAt")
    SELECT 'Fixture '||i,'fixture'||i||'@example.test','synthetic',now() FROM generate_series(1,2) i RETURNING id`);
  const [owner,renter] = users.map(u => u.id);
  const listings = (await db.query(`INSERT INTO "Listing"("ownerId",title,description,category,price,condition,"updatedAt")
    SELECT $1,'Fixture '||i,'Synthetic','Cameras',10,'Good',now() FROM generate_series(1,32) i RETURNING id`,[owner])).rows;
  const station = (await db.query('SELECT id FROM "MrtStation" ORDER BY id LIMIT 1')).rows[0].id;
  for (const listing of listings) {
    const bookings = (await db.query(`INSERT INTO "Booking"("listingId","ownerId","renterId","meetingStationId","startAt","endAt",status,"totalPrice","updatedAt")
      SELECT $1,$2,$3,$4,timestamp '2024-01-01'+i*interval '1 day',timestamp '2024-01-02'+i*interval '1 day',
      (CASE WHEN i=1 THEN 'DISPUTED' WHEN i<=8 THEN 'IN_USE' ELSE 'CONFIRMED' END)::"BookingStatus",10,now()
      FROM generate_series(1,20) i RETURNING id`,[listing.id,owner,renter,station])).rows;
    await db.query(`INSERT INTO "Dispute"("bookingId","openedBy",reason,description) VALUES($1,$2,'Synthetic','Owned case')`,[bookings[0].id,renter]);
    for(const {id} of bookings.slice(0,8)) {
      await db.query('INSERT INTO "MeetupSession"("bookingId","enabledBy") VALUES($1,$2)',[id,owner]);
      const pickup=new Date("2024-01-01T12:00Z");
      await db.query(`INSERT INTO "Handoff"("bookingId","performedBy","confirmedBy","ownerConditionConfirmed","conditionConfirmed","timestamp","confirmedAt","updatedAt")
        VALUES($1,$2,$3,true,true,$4::timestamp-interval '1 minute',$4,now())`,[id,owner,renter,pickup]);
      await historicalMeetupProof(db,id,owner,renter,"PICKUP",pickup);
    }
  }
  await db.query("ANALYZE");
  const listing=listings[0].id;
  const booking=(await db.query('SELECT id FROM "Booking" WHERE "listingId"=$1 ORDER BY id LIMIT 1',[listing])).rows[0].id;
  const now = new Date();
  const queue=queueRows(now), checkpoint=bookingCheckpointRows(true);
  // Scoped detail reads must give the same flags as the full workbench.
  const detail = queueRows(now, { bookingId: booking });
  const listingDetail = queueRows(now, { listingId: listing });
  const reasons = async (rows: ReturnType<typeof queueRows>, kind: string, id: number) =>
    (await db.query(rows.text + ` SELECT category,reasons FROM entries
      WHERE kind=$${rows.values.length + 1} AND id=$${rows.values.length + 2} ORDER BY category`,
      [...rows.values,kind,id])).rows;
  assert.deepEqual(await reasons(detail, "BOOKING", booking), await reasons(queue, "BOOKING", booking));
  assert.deepEqual(await reasons(listingDetail, "LISTING", listing), await reasons(queue, "LISTING", listing));
  assert.equal((await db.query(detail.text+' SELECT * FROM flags',detail.values)).rowCount,1);
  assert.equal((await db.query(listingDetail.text+' SELECT * FROM flags',listingDetail.values)).rowCount,20);
  const competing=await db.query(queue.text+` SELECT id FROM entries WHERE 'MULTIPLE_POSSIBLE_HOLDERS'=ANY(reasons)`,queue.values);
  assert.equal(competing.rows.length,32);
  const samples: Array<[string,string,unknown[]]> = [
    ["booking",'SELECT * FROM "RentalCustody" WHERE "bookingId"=$1',[booking]],
    ["listing",'SELECT * FROM "RentalCustody" WHERE "listingId"=$1',[listing]],
    ["acquisition",`SELECT bool_or(ambiguous OR ("pickupAt" IS NOT NULL AND "receivedAt" IS NULL)),
      bool_or("openCase" OR status IN ('INSPECTION','DISPUTED')) FROM "RentalCustody" WHERE "listingId"=$1`,[listing]],
    ["participant",'SELECT "pickupAt","receivedAt","openCase",inspected,ambiguous FROM "RentalCustody" WHERE "bookingId"=$1',[booking]],
    ["investigation",checkpoint.text+' WHERE b.id=$1',[booking]],
    ["detail",detail.text+" SELECT category,reasons FROM entries WHERE kind='BOOKING'", detail.values],
    ["workbench",queue.text+" SELECT category,count(*) FROM entries GROUP BY category",queue.values],
  ];
  const plans: Record<string,unknown>={};
  for(const [name,query,values] of samples) {
    const plan=(await db.query("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) "+query,values)).rows[0]["QUERY PLAN"][0];
    plans[name]=plan;
    console.log(JSON.stringify({name,planningMs:plan["Planning Time"],executionMs:plan["Execution Time"],
      hitBlocks:plan.Plan["Shared Hit Blocks"],readBlocks:plan.Plan["Shared Read Blocks"]}));
  }
  await writeFile(path.join(process.env.MRT_TEST_ARTIFACT_DIR!,"custody-plans.json"),JSON.stringify(plans));
  // Model a drained legacy database principal. All grants and fixture role creation roll back.
  const role="fixture_old_writer_"+randomBytes(8).toString("hex");
  await db.query("BEGIN");
  try {
    await db.query("CREATE ROLE "+role+" NOLOGIN");
    await db.query('GRANT SELECT, UPDATE ON "Handoff" TO '+role);
    await db.query('REVOKE UPDATE ON "Handoff" FROM '+role);
    await db.query("SET LOCAL ROLE "+role);
    await assert.rejects(db.query('UPDATE "Handoff" SET "confirmedAt"="confirmedAt" WHERE false'),{code:"42501"});
  } finally { await db.query("ROLLBACK"); }
  assert.equal((await db.query("SELECT FROM pg_roles WHERE rolname=$1",[role])).rowCount,0);
});
