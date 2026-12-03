import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect } from "playwright/test";
import { launchBrowser } from "./support/browser";
import { founderFixture, syntheticFounderAccount, associateFounder } from "./support/founder-fixture";
import { connectTestDatabase } from "./support/test-database";

test("operational rental-dispute-v1 decisions", {timeout:240000}, async t => {
  const db=await connectTestDatabase(), base=process.env.TEST_BASE_URL!;
  t.after(()=>db.end());
  const ordinary=await syntheticFounderAccount(db,base,"Routine Administrator");
  const payload={finding:"INSUFFICIENT_EVIDENCE",outcome:"CONTINUE_RETURN",reason:"Continue the existing physical return obligation."};
  const post=(route:string,cookie:string,body:object)=>fetch(base+route,{method:"POST",headers:{Cookie:cookie,Origin:base,"Content-Type":"application/json"},body:JSON.stringify(body)});
  const proposed={operation:"PROPOSE",revision:null,...payload};
  assert.equal((await post("/api/admin/disputes/1/decisions",ordinary.cookie,proposed)).status,403);
  const f=await founderFixture(base);
  const alias=await syntheticFounderAccount(db,base,"Alias Administrator");
  await associateFounder(db,alias.id,f.one.person,true);
  const station=(await db.query('SELECT id FROM "MrtStation" ORDER BY id LIMIT 1')).rows[0].id;
  const listing=(await db.query(`INSERT INTO "Listing"("ownerId",title,description,category,price,condition,"updatedAt")
    VALUES($1,'Synthetic hand tool','Fixture','Tools',10,'Good',now()) RETURNING id`,[ordinary.id])).rows[0].id;
  async function openCase(){
    const booking=(await db.query(`INSERT INTO "Booking"("listingId","ownerId","renterId","meetingStationId","startAt","endAt",status,"totalPrice","updatedAt")
      VALUES($1,$2,$3,$4,now(),now()+interval '1 day','DISPUTED',10,now()) RETURNING id`,[listing,ordinary.id,alias.id,station])).rows[0].id;
    await db.query(`INSERT INTO "Handoff"("bookingId","performedBy","confirmedBy","ownerConditionConfirmed","conditionConfirmed","confirmedAt","updatedAt")
      VALUES($1,$2,$3,true,true,now(),now())`,[booking,ordinary.id,alias.id]);
    return (await db.query(`INSERT INTO "Dispute"("bookingId","openedBy",reason,description) VALUES($1,$2,'Synthetic concern','Original statement') RETURNING id`,[booking,alias.id])).rows[0].id as number;
  }
  async function draft(id:number){
    const r=await f.propose(id,payload);assert.equal(r.status,200);
    return (await r.json()).id as string;
  }
  async function both(id:number,revision:string){
    const replies=await Promise.all([f.first,f.second].map(actor=>f.review(id,revision,actor)));
    assert.deepEqual(replies.map(r=>r.status),[200,200]);
  }
  await t.test("empty, duplicate and alternate identities; valid requests with wrong authority",async()=>{
    const id=await openCase(), rev=await draft(id);
    assert.equal((await db.query("SELECT * FROM founder_decision.vote WHERE decision=$1",[rev])).rowCount,0);
    await assert.rejects(db.query("SELECT founder_decision.appoint($1,$2,'duplicate')",[[f.one.person,f.one.person],[f.one.association,f.two.association]]));
    for(const a of [ordinary,alias]) {
      for(const body of [proposed,{operation:"APPROVE",revision:rev,password:a.password,reason:"Explicit review"},{operation:"EXECUTE",revision:rev}])
        assert.equal((await f.post(id,a,body)).status,403);
    }
    assert.equal((await f.post(id,{cookie:"p2p_session="+randomUUID()},proposed)).status,401);
    assert.equal((await post(`/api/admin/disputes/${id}/resolve`,f.first.cookie,payload)).status,403);
    assert.equal((await f.review(id,rev,{...f.first,password:"Wrong synthetic password"})).status,403);
    assert.equal((await f.review(id,rev,f.first)).status,200);
    assert.equal((await f.execute(id,rev)).status,409);
    assert.equal((await f.review(id,rev,f.first)).status,409);
    assert.equal((await f.review(id,rev,f.second,"REJECT")).status,200);
    assert.equal((await f.execute(id,rev)).status,409);
    assert.equal((await db.query("SELECT FROM founder_decision.vote WHERE decision=$1",[rev])).rowCount,2);
    const fresh=await draft(id);await both(id,fresh);
    assert.equal((await f.review(id,fresh,f.first,"REJECT")).status,200);
    assert.equal((await f.execute(id,fresh)).status,409);
  });
  await t.test("payload substitution, cross-case use, supersession, rehearsal IDs and restored evidence",async()=>{
    const id=await openCase(), other=await openCase(), rev=await draft(id);await both(id,rev);
    assert.equal((await f.execute(other,rev)).status,409);
    for(const key of ["outcome","finding","reason","action","account","bookingId"])
      assert.equal((await f.post(id,f.first,{operation:"EXECUTE",revision:rev,[key]:"substitution"})).status,400);
    for(const operation of ["DEDUCT_FUNDS","BAN","IDENTITY_ACCESS","DISCLOSE","CHANGE_POLICY"])
      assert.equal((await f.post(id,f.first,{operation,revision:rev})).status,400);
    assert.equal((await f.execute(id,randomUUID())).status,409);
    await db.query('UPDATE "Dispute" SET description=$2 WHERE id=$1',[id,"Changed statement"]);
    await db.query('UPDATE "Dispute" SET description=$2 WHERE id=$1',[id,"Original statement"]);
    assert.equal((await f.execute(id,rev)).status,409);
    const invalidation=await db.query("SELECT source_table FROM founder_decision.invalidation WHERE decision=$1",[rev]);
    assert.deepEqual(invalidation.rows,[{source_table:"Dispute"}]);
    const revised=await f.propose(id,{...payload,reason:"Revised statement"});assert.equal(revised.status,200);
    assert.equal((await f.execute(id,(await revised.json()).id)).status,409);
    assert.equal((await f.execute(id,rev)).status,409);
  });
  await t.test("original review sessions and authority generations stay current",async()=>{
    for(const change of ["session binding","expiry","logout","credential","authorization"]){
      const id=await openCase(), rev=await draft(id);await both(id,rev);
      const token=f.second.cookie.split("=")[1];
      const session=(await db.query('SELECT id,"expiresAt","tokenHash" FROM "AuthSession" WHERE "tokenHash"=encode(sha256(convert_to($1,\'UTF8\')),\'hex\')',[token])).rows[0];
      if(change==="session binding"){
        await db.query('UPDATE "AuthSession" SET "tokenHash"=$2 WHERE id=$1',[session.id,randomUUID()]);
        await db.query('UPDATE "AuthSession" SET "tokenHash"=$2 WHERE id=$1',[session.id,session.tokenHash]);
      } else if(change==="expiry"){
        await db.query('UPDATE "AuthSession" SET "expiresAt"=now()-interval \'1 second\' WHERE id=$1',[session.id]);
      } else if(change==="logout"){
        const signedOut=await post("/api/auth/logout",f.second.cookie,{});assert.ok(signedOut.ok);
      } else if(change==="credential"){
        const original=(await db.query('SELECT "passwordHash" FROM "User" WHERE id=$1',[f.second.id])).rows[0].passwordHash;
        await db.query('UPDATE "User" SET "passwordHash"=$2 WHERE id=$1',[f.second.id,"Invalidated credential"]);
        await db.query('UPDATE "User" SET "passwordHash"=$2 WHERE id=$1',[f.second.id,original]);
      } else await associateFounder(db,(await syntheticFounderAccount(db,base,"Secondary account")).id,f.two.person,true);
      assert.equal((await f.execute(id,rev)).status,409,change);
      if(change==="expiry"||change==="logout"){
        const login=await post("/api/auth/login","",{email:f.second.email,password:f.second.password});
        assert.equal(login.status,200);f.second.cookie=login.headers.get("set-cookie")!.split(";")[0];
      }
    }
  });
  await t.test("late failure rolls back; independent execution requests serialize and replay exactly once",async()=>{
    const id=await openCase(), rev=await draft(id);await both(id,rev);
    await db.query(`CREATE FUNCTION public.fail_fixture_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'owned late failure'; END $$;
      CREATE TRIGGER fail_fixture_audit BEFORE INSERT ON "AdminAuditLog" FOR EACH ROW WHEN (NEW.action='DISPUTE_RESOLVED') EXECUTE FUNCTION public.fail_fixture_audit()`);
    try {assert.equal((await f.execute(id,rev)).status,500);}
    finally {await db.query('DROP TRIGGER fail_fixture_audit ON "AdminAuditLog"; DROP FUNCTION public.fail_fixture_audit()');}
    assert.deepEqual((await db.query('SELECT d.status,b.status AS booking FROM "Dispute" d JOIN "Booking" b ON b.id=d."bookingId" WHERE d.id=$1',[id])).rows,[{status:"OPEN",booking:"DISPUTED"}]);
    assert.equal((await db.query("SELECT FROM founder_decision.execution WHERE decision=$1",[rev])).rowCount,0);
    await db.query("BEGIN");
    await db.query('SELECT FROM "Booking" WHERE id=(SELECT "bookingId" FROM "Dispute" WHERE id=$1) FOR UPDATE',[id]);
    const started=Date.now();
    const pending=Promise.all([f.execute(id,rev),f.execute(id,rev,f.second)]);
    let waiters=0;
    try {
      await expect.poll(async()=>{
        await db.query("SELECT pg_stat_clear_snapshot()");
        waiters=(await db.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'SELECT founder_decision.apply_decision%'")).rows[0].n;
        return waiters;
      }).toBe(2);
    } finally {await db.query("COMMIT");}
    const replies=await pending;assert.deepEqual(replies.map(r=>r.status),[200,200]);
    assert.deepEqual(await replies[0].json(),await replies[1].json());
    const rows=await db.query(`SELECT x.first_vote,x.second_vote,v1.slot AS first,v2.slot AS second FROM founder_decision.execution x
      JOIN founder_decision.vote v1 ON v1.id=x.first_vote JOIN founder_decision.vote v2 ON v2.id=x.second_vote WHERE x.decision=$1`,[rev]);
    assert.equal(rows.rowCount,1);assert.equal(rows.rows[0].first,1);assert.equal(rows.rows[0].second,2);
    await writeFile(path.join(process.env.MRT_TEST_ARTIFACT_DIR!,"founder-contention.json"),JSON.stringify({waiters,elapsedMs:Date.now()-started,executions:rows.rowCount}));
  });
  await t.test("two independent founder browser sessions review a replacement revision; ordinary Admin inspects only",async()=>{
    const id=await openCase(),browser=await launchBrowser();
    try {
      const pages=[];
      for(const actor of [ordinary,f.first,f.second]){
        const ctx=await browser.newContext();
        await ctx.addCookies([{name:"p2p_session",value:actor.cookie.split("=")[1],url:base}]);
        const page=await ctx.newPage();
        await page.goto(base+"/dashboard");
        await expect(page).toHaveURL(base+"/dashboard",{timeout:30000});
        await expect(page.getByRole("heading",{name:"Welcome, "+actor.name,exact:true})).toBeVisible({timeout:30000});
        await page.goto(base+`/admin/disputes/${id}`);
        if(actor===ordinary){await expect(page.getByRole("heading",{name:"Dispute #"+id+" · Synthetic hand tool"})).toBeVisible();await expect(page.getByRole("button",{name:"Create decision revision"})).toHaveCount(0);}
        pages.push(page);
      }
      const [,a,b]=pages;
      async function propose(){
        await a.getByLabel("Participant-visible decision explanation").fill(payload.reason);
        a.once("dialog",dialog=>dialog.accept());
        await a.getByRole("button",{name:"Create decision revision"}).click();
      }
      await propose();await expect(a.getByText("Decision revision 1",{exact:true})).toBeVisible();
      await db.query('UPDATE "Dispute" SET description=$2 WHERE id=$1',[id,"New attributed statement"]);
      await a.reload();await expect(a.getByText("EVIDENCE_CHANGED",{exact:true})).toBeVisible();
      await propose();await expect(a.getByText("Decision revision 2",{exact:true})).toBeVisible();
      for(const [page,actor] of [[a,f.first],[b,f.second]] as const){
        await page.reload();await page.getByLabel("Review reason").fill("I reviewed this case and revision.");
        await page.getByLabel("Current password").fill(actor.password);
        await page.getByRole("button",{name:"Approve this revision"}).click();
        await expect(page.getByRole("button",{name:"Withdraw approval"})).toBeVisible();
      }
      await b.getByRole("button",{name:"Execute approved decision"}).click();
      await expect(b.getByText("EXECUTED",{exact:true})).toBeVisible();
      await expect(b.getByRole("button",{name:"Execute approved decision"})).toHaveCount(0);
    } finally {await browser.close();}
  });
  await t.test("operator revocation ordered before execution denies all decisive actors",async()=>{
    const id=await openCase(),rev=await draft(id);await both(id,rev);
    await db.query("BEGIN");
    await db.query("SELECT founder_decision.revoke_appointment($1,$2)",[f.two.association,"Synthetic revoked mandate"]);
    const pending=f.execute(id,rev);
    try {await expect.poll(async()=>{await db.query("SELECT pg_stat_clear_snapshot()");return (await db.query("SELECT count(*)::int n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'SELECT founder_decision.apply_decision%'")).rows[0].n;}).toBe(1);}
    finally {await db.query("COMMIT");}
    assert.equal((await pending).status,403);
    assert.equal((await f.review(id,rev,f.second,"REJECT")).status,process.env.MRT_TEST_R07B_PROVISIONAL === "1" ? 401 : 403);
    assert.equal((await f.propose(id,payload)).status,403);
    assert.equal((await db.query('SELECT status FROM "Dispute" WHERE id=$1',[id])).rows[0].status,"OPEN");
  });
});
