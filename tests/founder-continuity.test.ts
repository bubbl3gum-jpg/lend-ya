import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import type { Client } from "pg";
import { hashPassword } from "../lib/auth";
import { reviewSyntheticRequest } from "../lib/admin/founder-reauthentication";
import { approvalFixtures } from "./support/approval-fixtures";
import { connectTestDatabase, connectTestDatabaseTarget, testDatabaseUrl } from "./support/test-database";

const r07a = "967672a74441f0941ba8dcc423743ada1d4d4d76";
const continuity = "20261203130000_founder_continuity";

function migrate(command: "deploy" | "status", config = "prisma7.config.ts") {
  execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", command, "--config", config],
    { stdio: "inherit" });
}

// Materialize only the accepted Prisma inputs under the owned run directory.
// Both deployments write genuine Prisma history to the same disposable database.
async function deployAcceptedSchema() {
  const base = path.join(process.env.MRT_TEST_ARTIFACT_DIR!, "r07a");
  const files = execFileSync("git", ["ls-tree", "-r", "--name-only", r07a, "--",
    "prisma7.config.ts", "prisma/schema.prisma", "prisma/migrations"], { encoding: "utf8" });
  for (const relative of files.trim().split("\n")) {
    const file = path.join(base, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, execFileSync("git", ["show", r07a + ":" + relative]));
  }
  migrate("deploy", path.join(base, "prisma7.config.ts"));
}

test("populated founder upgrade, operator boundaries and synthetic decisions", async t => {
  const owner = await connectTestDatabase();
  const roles: {name: string; conn: Client}[] = [];
  t.after(async () => {
    for (const {name,conn} of roles) {
      await conn.end();
      await owner.query('DROP OWNED BY "' + name + '"; DROP ROLE "' + name + '"');
    }
    await owner.end();
  });
  async function login() {
    const name = "r07b_" + randomBytes(9).toString("hex");
    const url = testDatabaseUrl(process.env.TEST_DATABASE_URL);
    url.username = name;
    url.password = randomBytes(24).toString("hex");
    await owner.query('CREATE ROLE "' + name + '" LOGIN NOINHERIT PASSWORD \'' + url.password + '\'');
    const conn = await connectTestDatabaseTarget(url);
    roles.push({name,conn});
    return {name,conn};
  }
  await deployAcceptedSchema();
  const history = async () => (await owner.query(
    'SELECT id, migration_name, checksum, finished_at, rolled_back_at FROM "_prisma_migrations" ORDER BY migration_name,id'
  )).rows;
  const originalHistory = await history();
  assert.equal(originalHistory.at(-1)?.migration_name,"20261203120000_founder_rental_decisions");

  const operator = await login(), review = await login(), runtime = await login();
  async function grants(file: string) {
    const sql = (await readFile(file,"utf8")).split("\n").filter(line=>!line.startsWith("\\")).join("\n")
      .replaceAll(':"review_service"', '"' + review.name + '"')
      .replaceAll(':"appointment_operator"', '"' + operator.name + '"');
    await owner.query(sql);
  }
  await grants("scripts/founder-decision-grants.sql");
  const fixture = await approvalFixtures(owner);
  const a = await fixture.actor("SUPER_ADMIN",1), b = await fixture.actor(), c = await fixture.actor();
  const password = randomUUID(), hash = await hashPassword(password);
  const alias = a.aliases[0];
  await owner.query('UPDATE "User" SET role=\'ADMIN\',"passwordHash"=$2 WHERE id=ANY($1)',[[a.userId,b.userId,c.userId,alias.userId],hash]);
  await owner.query('INSERT INTO "ChatReviewer"("userId") VALUES($1)',[alias.userId]);
  await operator.conn.query("SELECT founder_decision.appoint($1,$2,$3)",[[a.personId,b.personId],[a.associationId,b.associationId],"fixture mandate"]);
  const roster = async () => (await owner.query("SELECT founder_decision.current_roster() AS value")).rows[0].value;
  const key=randomUUID(), challenge=randomUUID();
  await owner.query(`INSERT INTO "StaffMfaCredential"(id,"associationId","credentialId","publicKey","rpId","deviceType","backedUp")
    VALUES($1,$2,$3,decode(repeat('ab',32),'hex'),'localhost','singleDevice',false)`,[key,alias.associationId,randomUUID()]);
  await owner.query(`INSERT INTO "StaffMfaChallenge"(id,"associationId","authSessionId","authSessionCreatedAt","authorizationVersion","mfaVersion","challengeHash","configHash",purpose,"expiresAt")
    SELECT $1,$2,id,"createdAt",1,1,repeat('a',64),repeat('b',64),'STEP_UP',now()+interval '2 minutes' FROM "AuthSession" WHERE id=$3`,[challenge,alias.associationId,alias.sessionId]);
  const original = await roster();
  const listing=(await owner.query(`INSERT INTO "Listing"("ownerId",title,description,category,price,condition,"updatedAt")
    VALUES($1,'Fixture','R07A upgrade','Tools',10,'Good',now()) RETURNING id`,[a.userId])).rows[0].id;
  const booking=(await owner.query(`INSERT INTO "Booking"("listingId","ownerId","renterId","meetingStationId","startAt","endAt",status,"totalPrice","updatedAt")
    SELECT $1,$2,$3,id,now(),now()+interval '1 day','DISPUTED',10,now() FROM "MrtStation" ORDER BY id LIMIT 1 RETURNING id`,[listing,a.userId,b.userId])).rows[0].id;
  await owner.query(`INSERT INTO "Handoff"("bookingId","performedBy","confirmedBy","ownerConditionConfirmed","conditionConfirmed","confirmedAt","updatedAt")
    VALUES($1,$2,$3,true,true,now(),now())`,[booking,a.userId,b.userId]);
  const caseId=(await owner.query(`INSERT INTO "Dispute"("bookingId","openedBy",reason,description) VALUES($1,$2,'Fixture','Original statement') RETURNING id`,[booking,b.userId])).rows[0].id;
  const rentalDraft=async(token:string,prior:string|null)=>(await review.conn.query(
    "SELECT founder_decision.propose($1,$2,$3,'INSUFFICIENT_EVIDENCE','CONTINUE_RETURN','Fixture review',NULL) AS id",[token,caseId,prior])).rows[0].id as string;
  const rentalVote=async(token:string,id:string)=>review.conn.query(
    "SELECT founder_decision.review($1,$2,$3,'APPROVE','fixture review',password_hash,account_epoch) FROM founder_decision.review_credential($1)",[token,caseId,id]);
  const finalize=(token:string,id:string)=>review.conn.query("SELECT founder_decision.apply_decision($1,$2,$3)",[token,caseId,id]);
  const oldRental=await rentalDraft(a.token,null);
  await rentalVote(a.token,oldRental);
  await rentalVote(b.token,oldRental);
  async function snapshot(){
    const result=[];
    for(const table of ['founder_decision.seat','founder_decision.decision','founder_decision.vote','"AdminAuditLog"','"Dispute"','"Handoff"','"RentalCustody"']){
      result.push((await owner.query("SELECT to_jsonb(t) FROM "+table+" t ORDER BY 1")).rows);
    }
    return result;
  }
  const beforeUpgrade=await snapshot();
  migrate("deploy");
  migrate("status");
  const deployedHistory = await history();
  const existingIds = new Set(originalHistory.map(row => row.id));
  assert.deepEqual(deployedHistory.filter(row => existingIds.has(row.id)), originalHistory);
  const applied = deployedHistory.filter(row => row.migration_name === continuity);
  assert.equal(applied.length,1);
  assert.ok(applied[0].finished_at && !applied[0].rolled_back_at);
  migrate("deploy");
  assert.deepEqual(await history(), deployedHistory);

  for (const role of [operator,review,runtime]) {
    const rights = await owner.query(
      "SELECT has_function_privilege($1,'founder_decision.replace_founder(uuid,uuid,text)','EXECUTE') AS appoint, " +
      "has_function_privilege($1,'founder_decision.demonstrate_sensitive(text,uuid)','EXECUTE') AS demonstrate", [role.name]);
    assert.deepEqual(rights.rows,[{appoint:false,demonstrate:false}]);
  }
  await grants("scripts/r07b-grants.sql");
  assert.deepEqual(await roster(),original);
  assert.deepEqual(await snapshot(),beforeUpgrade);

  const args = ["synthetic-disclosure-v1","fixture-person-1","fixture-document-v1","fixture-status","fixture-inspection","fixture-reference-1","fixture-recipient-1","fixture-inbox-1"];
  async function propose(token: string, prior: string|null = null, fields: (string|null)[]=args) {
    return (await review.conn.query("SELECT founder_decision.request_sensitive($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS id",[token,prior,...fields])).rows[0].id as string;
  }
  const vote = (token: string,id: string) => reviewSyntheticRequest(review.conn,token,id,"APPROVE","Reviewed exact synthetic request",password);
  const execute = (token: string,id: string,conn=review.conn) => conn.query("SELECT founder_decision.demonstrate_sensitive($1,$2)",[token,id]);
  const depart = (conn=operator.conn) => conn.query("SELECT founder_decision.depart($1,$2,$3)",[a.associationId,"Synthetic departure","fixture mandate"]);
  const replace = (association: string) => operator.conn.query("SELECT founder_decision.replace_founder($1,$2,$3)",[a.associationId,association,"fixture appointment"]);
  await assert.rejects(depart(runtime.conn),{code:"42501"});
  await assert.rejects(depart(review.conn),{code:"42501"});
  await assert.rejects(runtime.conn.query("SELECT * FROM founder_decision.sensitive_request"),{code:"42501"});
  for (const restricted of [runtime.conn,review.conn,operator.conn]) {
    for (const table of ["successor","departure","departure_replay","sensitive_request","sensitive_review","synthetic_receipt"]) {
      await assert.rejects(restricted.query("INSERT INTO founder_decision."+table+" DEFAULT VALUES"),{code:"42501"});
      await assert.rejects(restricted.query("DELETE FROM founder_decision."+table),{code:"42501"});
    }
  }
  await assert.rejects(operator.conn.query("SELECT founder_decision.revoke_appointment($1,NULL)",[a.associationId]));
  await assert.rejects(execute(b.token,randomUUID()));
  await assert.rejects(propose(alias.token));
  await assert.rejects(propose(c.token));
  for (let index=0; index<args.length; index++) {
    const invalid: (string|null)[]=[...args]; invalid[index]=null;
    await assert.rejects(propose(b.token,null,invalid));
  }
  const alternates = ["synthetic-access-v1","fixture-person-2","fixture-document-v2","fixture-issuer","fixture-correction","fixture-reference-2","fixture-recipient-2","fixture-inbox-2"];
  for (let index=0; index<alternates.length; index++) {
    const old=await propose(b.token);
    await vote(a.token,old);
    await vote(b.token,old);
    const fields:(string|null)[]=[...args]; fields[index]=alternates[index];
    if (index===0) {fields[6]=null; fields[7]=null;}
    const latest=await propose(b.token,old,fields);
    await assert.rejects(execute(a.token,old));
    await assert.rejects(execute(a.token,latest));
  }
  const revision = await propose(b.token);
  await assert.rejects(reviewSyntheticRequest(review.conn,b.token,revision,"APPROVE","fixture","wrong"));
  await assert.rejects(execute(b.token,revision));
  await vote(b.token,revision);
  await assert.rejects(execute(b.token,revision));
  await vote(a.token,revision);
  const changed=await propose(b.token,revision,["synthetic-access-v1",...args.slice(1,6),null,null]);
  await assert.rejects(execute(b.token,revision));
  await assert.rejects(execute(b.token,changed));
  await vote(a.token,changed);
  await vote(b.token,changed);
  await operator.conn.query("BEGIN");
  await depart();
  await operator.conn.query("ROLLBACK");
  assert.deepEqual(await roster(),original);
  await operator.conn.query("BEGIN");
  await depart();
  const pending = assert.rejects(execute(b.token,changed));
  const waitingReviewer=await login();
  await owner.query('GRANT "'+review.name+'" TO "'+waitingReviewer.name+'"');
  await waitingReviewer.conn.query('SET ROLE "'+review.name+'"');
  const reviewRace=assert.rejects(waitingReviewer.conn.query("SELECT founder_decision.review_sensitive($1,$2,'REJECT','fixture',$3,0)",[b.token,changed,hash]));
  async function waitForLocks(count:number) {
    const deadline=Date.now()+10000;
    while(Date.now()<deadline){
      const waiting=await owner.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'SELECT founder_decision.%'");
      if(waiting.rows[0].n>=count) return;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    assert.fail("Expected concurrent operations to reach their locks");
  }
  try { await waitForLocks(2); } finally { await operator.conn.query("COMMIT"); }
  await Promise.all([pending,reviewRace]);
  assert.equal(await roster(),null);
  await depart();
  assert.deepEqual((await owner.query("SELECT operator_name FROM founder_decision.departure_replay")).rows,[{operator_name:operator.name}]);
  assert.equal((await owner.query("SELECT * FROM founder_decision.departure")).rowCount,1);
  for (const account of [a.userId,alias.userId]) {
    assert.deepEqual((await owner.query('SELECT role,"accountStatus" FROM "User" WHERE id=$1',[account])).rows,[{role:"USER",accountStatus:"ACTIVE"}]);
    assert.equal((await owner.query('SELECT FROM "AuthSession" WHERE "userId"=$1',[account])).rowCount,0);
    await assert.rejects(owner.query('UPDATE "User" SET role=\'ADMIN\' WHERE id=$1',[account]));
  }
  await assert.rejects(owner.query('UPDATE "ChatReviewer" SET enabled=true WHERE "userId"=$1',[alias.userId]));
  assert.ok((await owner.query('SELECT "revokedAt" FROM "StaffMfaCredential" WHERE id=$1',[key])).rows[0].revokedAt);
  assert.equal((await owner.query('SELECT state FROM "StaffMfaChallenge" WHERE id=$1',[challenge])).rows[0].state,"CANCELLED");
  for(const [table,column,key] of [
    ["StaffStepUpRecord","associationId",alias.associationId],["StaffSessionBinding","associationId",alias.associationId],
    ["StaffMembership","personId",a.personId],["StaffCapabilityGrant","membershipId",a.membershipId]
  ]){
    const rows=await owner.query('SELECT state FROM "'+table+'" WHERE "'+column+'"=$1',[key]);
    assert.ok(rows.rows.length>0 && rows.rows.every(row=>row.state==="REVOKED"));
  }
  await assert.rejects(replace(b.associationId));
  await assert.rejects(replace(a.associationId));
  await operator.conn.query("BEGIN");
  await replace(c.associationId);
  const successorRace=assert.rejects(finalize(b.token,oldRental));
  try { await waitForLocks(1); } finally { await operator.conn.query("COMMIT"); }
  await successorRace;
  await assert.rejects(finalize(b.token,oldRental));
  const newRental=await rentalDraft(c.token,oldRental);
  await rentalVote(b.token,newRental);
  await assert.rejects(finalize(c.token,newRental));
  await rentalVote(c.token,newRental);
  await finalize(c.token,newRental);
  assert.equal((await owner.query('SELECT "resolvedBy" FROM "Dispute" WHERE id=$1',[caseId])).rows[0].resolvedBy,c.userId);
  assert.equal((await owner.query("SELECT FROM founder_decision.vote WHERE decision=$1",[oldRental])).rowCount,2);
  await assert.rejects(owner.query(`INSERT INTO "StaffAccountAssociation"(id,"personId","userId",state,"provenanceRef","verifiedAt")
    SELECT $1,$2,id,'VERIFIED',$3,now() FROM "User" WHERE id=$4`,[randomUUID(),a.personId,randomUUID(),c.userId]),/Departed person/);
  assert.notDeepEqual(await roster(),original);
  await assert.rejects(execute(b.token,changed));
  const fresh = await propose(c.token,changed);
  await vote(b.token,fresh);
  await assert.rejects(execute(c.token,fresh));
  await vote(c.token,fresh);
  await owner.query("CREATE TRIGGER receipt_failure BEFORE INSERT ON founder_decision.synthetic_receipt FOR EACH ROW EXECUTE FUNCTION founder_decision.immutable()");
  await assert.rejects(execute(c.token,fresh),{code:"23514"});
  assert.equal((await owner.query("SELECT FROM founder_decision.synthetic_receipt")).rowCount,0);
  await owner.query("DROP TRIGGER receipt_failure ON founder_decision.synthetic_receipt");
  const otherUrl=testDatabaseUrl(process.env.TEST_DATABASE_URL);
  const concurrent=await connectTestDatabaseTarget(otherUrl);
  try {
    await concurrent.query('SET ROLE "' + review.name + '"');
    const attempts=await Promise.allSettled([execute(b.token,fresh),execute(c.token,fresh,concurrent)]);
    assert.equal(attempts.filter(result=>result.status==="fulfilled").length,1);
  } finally { await concurrent.end(); }
  assert.equal((await owner.query("SELECT FROM founder_decision.synthetic_receipt")).rowCount,1);
  await assert.rejects(execute(c.token,fresh));
  const changedPassword=await propose(b.token);
  await vote(c.token,changedPassword);
  await vote(b.token,changedPassword);
  await owner.query('UPDATE "User" SET "passwordHash"=$1 WHERE id=$2',["fixture-revoked",c.userId]);
  await owner.query('UPDATE "User" SET "passwordHash"=$1 WHERE id=$2',[hash,c.userId]);
  await assert.rejects(execute(b.token,changedPassword));
  const stale=await propose(b.token);
  await vote(c.token,stale);
  await vote(b.token,stale);
  await owner.query('UPDATE "AuthSession" SET "expiresAt"="expiresAt"-interval \'2 hours\' WHERE id=$1',[c.sessionId]);
  await owner.query('UPDATE "AuthSession" SET "expiresAt"="expiresAt"+interval \'2 hours\' WHERE id=$1',[c.sessionId]);
  await assert.rejects(execute(b.token,stale));
});
