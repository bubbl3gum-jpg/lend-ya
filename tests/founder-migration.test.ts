import assert from "node:assert/strict";
import { randomBytes,randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { connectTestDatabase,connectTestDatabaseTarget,testDatabaseUrl } from "./support/test-database";
import { historicalMeetupProof } from "./support/historical-meetup-proof";
import { approvalFixtures, REQUEST_ACTION, REVIEW_ACTION } from "./support/approval-fixtures";

test("populated R06 upgrade and non-owner principal fences",async t=>{
  const db=await connectTestDatabase();
  const roles:string[]=[];
  const connections:Awaited<ReturnType<typeof connectTestDatabaseTarget>>[]=[];
  t.after(async()=>{
    for(const conn of connections) await conn.end();
    for(const role of roles){await db.query(`DROP OWNED BY "${role}"`);await db.query(`DROP ROLE "${role}"`);}
    await db.end();
  });

  const baseline="0c55e8cd633099b6b24f8b5acd9b0965ac86904d";
  const paths=execFileSync("git",["ls-tree","-r","--name-only",baseline,"prisma/migrations"],{encoding:"utf8"}).trim().split("\n").filter(p=>p.endsWith("/migration.sql"));
  assert.equal(paths.length,34);
  for(const p of paths) await db.query(execFileSync("git",["show",baseline+":"+p],{encoding:"utf8"}));
  const fixtures=await approvalFixtures(db),one=await fixtures.actor(),two=await fixtures.actor();
  const rehearsal=randomUUID();
  await db.query(`INSERT INTO "StaffChangeRequest"(id,"requesterBindingId","requesterPersonId","requesterUserId",action,"approvalAction","resourceKind","idempotencyKey","correlationId")
    VALUES($1,$2,$3,$4,$5,$6,'user',$7,$8)`,[rehearsal,one.bindingId,one.personId,one.userId,REQUEST_ACTION,REVIEW_ACTION,randomUUID(),randomUUID()]);
  await db.query('UPDATE "User" SET role=\'ADMIN\' WHERE id=ANY($1::int[])',[[one.userId,two.userId]]);
  const listing=(await db.query(`INSERT INTO "Listing"("ownerId",title,description,category,price,condition,"updatedAt") VALUES($1,'Synthetic','History','Tools',10,'Good',now()) RETURNING id`,[one.userId])).rows[0].id;
  const b=(await db.query(`INSERT INTO "Booking"("listingId","ownerId","renterId","meetingStationId","startAt","endAt",status,"totalPrice","updatedAt")
    SELECT $1,$2,$3,id,now(),now()+interval '1 day','DISPUTED',10,now() FROM "MrtStation" ORDER BY id LIMIT 1 RETURNING id`,[listing,one.userId,two.userId])).rows[0].id;
  await db.query(`INSERT INTO "Handoff"("bookingId","performedBy","confirmedBy","ownerConditionConfirmed","conditionConfirmed","confirmedAt","updatedAt") VALUES($1,$2,$3,true,true,now()-interval '2 hours',now())`,[b,one.userId,two.userId]);
  await db.query(`INSERT INTO "Return"("bookingId","initiatedBy","returnConfirmed","updatedAt","timestamp") VALUES($1,$2,true,now(),now()-interval '1 hour')`,[b,two.userId]);
  await db.query('INSERT INTO "MeetupSession"("bookingId","enabledBy") VALUES($1,$2)',[b,one.userId]);
  await historicalMeetupProof(db,b,one.userId,two.userId,"PICKUP",new Date(Date.now()-7200000));
  await historicalMeetupProof(db,b,one.userId,two.userId,"RETURN",new Date(Date.now()-1800000));
  await db.query(`INSERT INTO "BookingEvidencePhoto"(id,"bookingId","uploaderId",stage,"mimeType",data) VALUES($1,$2,$3,'RETURN_BORROWER','image/png',decode('010203','hex'))`,[randomUUID(),b,two.userId]);
  const ids=(await db.query(`INSERT INTO "Dispute"("bookingId","openedBy",reason,description,status,"resolvedBy") VALUES
    ($1,$2,'Historical','Original allegation','RESOLVED',$3),($1,$2,'Current','Open case','OPEN',NULL) RETURNING id`,[b,two.userId,one.userId])).rows;
  const id=ids[1].id;
  await db.query(`INSERT INTO "AdminAuditLog"("adminId",action,"targetType","targetId",reason,"previousState","newState")
    VALUES($1,'DISPUTE_RESOLVED','DISPUTE',$2,'Original historical explanation','{}','{}')`,[one.userId,ids[0].id]);
  const tables=["User","StaffPerson","StaffAccountAssociation","StaffChangeRequest","StaffChangeTransition","StaffSessionBinding","Booking","Dispute","Handoff","Return","RentalCustody","MeetupChallenge","MeetupEvent","BookingEvidencePhoto","AdminAuditLog"];
  async function snapshot(){
    const records=[];
    for(const table of tables) records.push((await db.query('SELECT to_jsonb(t) AS row FROM "'+table+'" t ORDER BY 1')).rows);
    return records;
  }
  const before=await snapshot();
  await db.query(await readFile("prisma/migrations/20261203120000_founder_rental_decisions/migration.sql","utf8"));
  assert.deepEqual(await snapshot(),before);
  assert.equal((await db.query("SELECT FROM founder_decision.seat")).rowCount,0);
  await assert.rejects(db.query('UPDATE "Dispute" SET status=\'RESOLVED\' WHERE id=$1',[id]),{code:"23514"});
  async function role(kind:string){
    const name="r07a_"+kind+"_"+randomBytes(8).toString("hex"),secret=randomBytes(24).toString("hex");
    await db.query(`CREATE ROLE "${name}" LOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB PASSWORD '${secret}'`);roles.push(name);
    const url=testDatabaseUrl(process.env.TEST_DATABASE_URL);url.username=name;url.password=secret;
    const conn=await connectTestDatabaseTarget(url);connections.push(conn);return {name,conn};
  }
  const runtime=await role("runtime"),operator=await role("operator"),reviewer=await role("review");
  const grants=(await readFile("scripts/founder-decision-grants.sql","utf8")).split("\n").filter(l=>!l.startsWith("\\")).join("\n")
    .replaceAll(':"review_service"','"'+reviewer.name+'"').replaceAll(':"appointment_operator"','"'+operator.name+'"');
  await db.query(grants);
  await db.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON "Dispute" TO "${runtime.name}"; GRANT UPDATE("passwordHash"),SELECT ON "User" TO "${runtime.name}"`);
  const args=[[one.personId,two.personId],[one.associationId,two.associationId],"Synthetic independent mandate"];
  for(const principal of [runtime,reviewer]) await assert.rejects(principal.conn.query("SELECT founder_decision.appoint($1,$2,$3)",args),{code:"42501"});
  await operator.conn.query("SELECT founder_decision.appoint($1,$2,$3)",args);
  assert.deepEqual((await db.query("SELECT DISTINCT operator_name FROM founder_decision.seat")).rows,[{operator_name:operator.name}]);
  await assert.rejects(reviewer.conn.query("SELECT founder_decision.apply_decision($1,$2,$3)",[one.token,id,rehearsal]),{code:"F0409"});
  await assert.rejects(runtime.conn.query('UPDATE "Dispute" SET status=\'RESOLVED\' WHERE id=$1',[id]),{code:"23514"});
  for(const principal of [runtime,operator,reviewer]){
    for(const table of ["seat","revocation","decision","vote","execution"]){
      await assert.rejects(principal.conn.query(`INSERT INTO founder_decision.${table} DEFAULT VALUES`),{code:"42501"});
      await assert.rejects(principal.conn.query(`DELETE FROM founder_decision.${table}`),{code:"42501"});
    }
    await assert.rejects(principal.conn.query('ALTER TABLE "Dispute" DISABLE TRIGGER rental_resolution_fence'),{code:"42501"});
  }
  await assert.rejects(runtime.conn.query('UPDATE "User" SET "passwordHash"=$1 WHERE id=$2',["Synthetic replacement",one.userId]),{code:"42501"});
  await operator.conn.query("SELECT founder_decision.revoke_appointment($1,$2)",[one.associationId,"Synthetic revocation"]);
  await assert.rejects(reviewer.conn.query("SELECT founder_decision.apply_decision($1,$2,$3)",[two.token,id,rehearsal]),{code:"F0403"});
  assert.deepEqual((await db.query('SELECT status,"resolvedBy" FROM "Dispute" WHERE id=$1',[ids[0].id])).rows,[{status:"RESOLVED",resolvedBy:one.userId}]);
});
