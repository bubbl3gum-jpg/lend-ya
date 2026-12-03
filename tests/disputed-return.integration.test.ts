import { associateFounder, founderFixture } from "./support/founder-fixture";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { expect } from "playwright/test";
import sharp from "sharp";
import { launchBrowser } from "./support/browser";
import { meetupFixture } from "./support/meetup-fixture";
import { connectTestDatabase } from "./support/test-database";
import { withListingWaiters } from "./support/listing-lock-observer";
import { checklistItems } from "../lib/rental-checklist";

test("case-independent physical return", {timeout: 360000}, async t => {
  const db = await connectTestDatabase();
  t.after(() => db.end());
  const base = process.env.TEST_BASE_URL!;
  const password = "Owned-Return-Fixture-01!";
  async function post(path: string, cookie: string, body: object | FormData) {
    const form = body instanceof FormData;
    return fetch(base + path, {method: "POST", headers: {Cookie: cookie, Origin: base,
      ...(form ? {} : {"Content-Type":"application/json"})}, body: form ? body : JSON.stringify(body)});
  }
  async function actor(name: string) {
    const email = randomUUID() + "@fixture.test";
    const r = await post("/api/auth/register", "", {name, email, password});
    assert.equal(r.status, 201);
    return {id: Number((await r.json()).user.id), cookie: r.headers.get("set-cookie")!.split(";")[0], name, email};
  }
  const owner = await actor("Return Owner"), renter = await actor("Return Renter"), admin = await actor("Return Investigator");
  await db.query(`UPDATE "User" SET role='ADMIN' WHERE id=$1`,[admin.id]);
  const founders = await founderFixture(base,{...admin,password});
  const station = (await db.query(`SELECT id FROM "MrtStation" WHERE code='TPE'`)).rows[0].id;
  const fixture = meetupFixture(base, owner.cookie, renter.cookie);
  const image = await sharp({create:{width:32,height:32,channels:3,background:"#985a54"}}).png().toBuffer();
  function evidence(extra: object = {}) {
    const form = new FormData();
    form.set("payload", JSON.stringify({checklist:Object.fromEntries(Object.keys(checklistItems).map(k=>[k,"yes"])),
      conditionNotes:"Owned independent condition record", conditionConfirmed:true, returnConfirmed:true, ...extra}));
    form.append("photos", new Blob([new Uint8Array(image)], {type:"image/png"}), "owned.png");
    return form;
  }
  async function booking(listingId?: number, offset = 0, enrolled = true) {
    const listing = listingId ?? (await db.query(`INSERT INTO "Listing" ("ownerId",title,description,category,price,condition,"updatedAt")
      VALUES($1,'Owned custody fixture','Owned','Cameras',10,'Good',now()) RETURNING id`,[owner.id])).rows[0].id;
    const id = (await db.query(`INSERT INTO "Booking" ("listingId","ownerId","renterId","meetingStationId","startAt","endAt",status,"dailyPrice","totalPrice","updatedAt")
      VALUES ($1,$2,$3,$4,'2024-01-01'::timestamp + $5 * interval '1 day','2024-01-02'::timestamp + $5 * interval '1 day','CONFIRMED',10,10,now()) RETURNING id`,
      [listing,owner.id,renter.id,station,offset])).rows[0].id as number;
    if (enrolled) {
      await db.query('INSERT INTO "MeetupSession" ("bookingId","enabledBy") VALUES($1,$2)',[id,owner.id]);
      await db.query(`INSERT INTO "MeetupEvent" ("bookingId","actorId",purpose,kind) VALUES($1,$2,'PICKUP','NEW_BOOKING_VERIFICATION')`,[id,renter.id]);
    }
    return {id,listing};
  }
  const stage = (id:number, route:string, cookie:string, payload:object) => post(`/api/bookings/${id}/${route}`,cookie,payload);
  async function prepare(id:number) {
    assert.equal((await stage(id,"handoff",owner.cookie,evidence())).status,200);
    await fixture.arrivals(id,"PICKUP");
    return fixture.scanPayload(id,"PICKUP");
  }
  type Proof = Awaited<ReturnType<typeof prepare>>;
  const acquire = (id:number,proof:Proof) => stage(id,"handoff",renter.cookie,evidence(proof));
  const custody = async(id:number) => (await db.query('SELECT * FROM "RentalCustody" WHERE "bookingId"=$1',[id])).rows[0];
  const reason = {reason:"Owned case",description:"A separate synthetic condition concern."};
  const deadlines = async(id:string) => (await db.query('SELECT "expiresAt","confirmationExpiresAt" FROM "MeetupChallenge" WHERE id=$1',[id])).rows[0];
  const photos = async(id:number) => (await db.query(`SELECT id,"uploaderId",data FROM "BookingEvidencePhoto" WHERE "bookingId"=$1 AND stage='RETURN_BORROWER' ORDER BY id`,[id])).rows;
  async function issue(id:number) {
    const r=await stage(id,"meetup/issue",renter.cookie,{purpose:"RETURN",requestKey:randomUUID()});
    assert.equal(r.status,200);return await r.json() as {challengeId:string;qrPayload:string};
  }
  const scan = (id:number,proof:Awaited<ReturnType<typeof issue>>,cookie=owner.cookie) =>
    stage(id,"meetup/verify",cookie,{challengeId:proof.challengeId,qrPayload:proof.qrPayload,purpose:"RETURN",requestKey:randomUUID()});
  const ack = (id:number,challenge:string,cookie=owner.cookie) => stage(id,"meetup/receipt",cookie,{meetupChallengeId:challenge,physicalReceipt:true});
  for(const timing of ["before submission","after submission","after issue","after scan","after receipt","concurrent receipt","context change"] as const) {
    await t.test(timing,async()=>{
      const {id} = await booking();
      assert.equal((await acquire(id,await prepare(id))).status,200);
      let caseId: number | undefined, pending: string | undefined;
      const open = async () => {
        const r=await stage(id,"dispute",owner.cookie,reason);assert.equal(r.status,201);caseId=(await r.json()).dispute.id;
      };
      try {
      if(timing==="before submission"){
        await open();
        const proposal=await founders.propose(caseId!,{outcome:"CONTINUE_RETURN",finding:"INSUFFICIENT_EVIDENCE",reason:"Pending review before return"});
        assert.equal(proposal.status,200);
        pending=(await proposal.json()).id;
        for(const reviewer of [founders.first,founders.second]) assert.equal((await founders.review(caseId!,pending!,reviewer)).status,200);
        await db.query(`UPDATE "User" SET "accountStatus"='SUSPENDED' WHERE id=$1`,[renter.id]);
        assert.equal((await post("/api/bookings",renter.cookie,{listingId:1,meetingStationId:station,startAt:"2038-03-10T10:00:00+08:00",endAt:"2038-03-11T10:00:00+08:00"})).status,403);
      }
        await fixture.arrivals(id,"RETURN");
        assert.equal((await stage(id,"return",renter.cookie,evidence())).status,200);
        const original = await photos(id);assert.equal(original.length,1);assert.equal(original[0].uploaderId,renter.id);
        const photoPath=base+`/api/bookings/${id}/evidence/${original[0].id}`;
        const ownPhoto=await fetch(photoPath,{headers:{Cookie:renter.cookie}});
        assert.equal(ownPhoto.status,200);assert.deepEqual(Buffer.from(await ownPhoto.arrayBuffer()),original[0].data);
        const unrelated=await fetch(photoPath,{headers:{Cookie:admin.cookie}});
        assert.ok([403,404].includes(unrelated.status));
        if(timing==="after submission") await open();
        let proof=await issue(id);
        const issued=await deadlines(proof.challengeId);
        if(timing==="after issue") await open();
        if(timing==="context change"){
          await open();
          await db.query(`UPDATE "Booking" SET "meetingStationId"=(SELECT id FROM "MrtStation" WHERE id<>$2 LIMIT 1) WHERE id=$1`,[id,station]);
          await db.query('UPDATE "Booking" SET "meetingStationId"=$2 WHERE id=$1',[id,station]);
          assert.equal((await scan(id,proof)).status,409);
          proof=await issue(id);
        }
        assert.equal((await scan(id,proof,renter.cookie)).status,403);
        assert.equal((await scan(id,proof)).status,200);
        const verified=await deadlines(proof.challengeId);
        if(timing!=="context change")assert.deepEqual(verified.expiresAt,issued.expiresAt);
        assert.equal((await custody(id)).receivedAt,null);
        if(timing==="after scan")await open();
        assert.equal((await ack(id,proof.challengeId,admin.cookie)).status,403);
        if(timing==="concurrent receipt"){
          const [,r1,r2]=await Promise.all([open(),ack(id,proof.challengeId),ack(id,proof.challengeId)]);
          assert.equal(r1.status,200);assert.equal(r2.status,200);
        } else if(timing==="after scan"){
          const browser=await launchBrowser();
          try {
            const page=await browser.newPage();
            await page.goto(base+"/login");
            await page.getByLabel("Email address",{exact:true}).fill(owner.email);
            await page.getByLabel("Password",{exact:true}).fill(password);
            await page.getByRole("button",{name:"Log in",exact:true}).click();
            await expect(page).toHaveURL(base+"/dashboard",{timeout:30000});
            await expect(page.getByRole("heading",{name:"Welcome, "+owner.name,exact:true})).toBeVisible({timeout:30000});
            await page.goto(base+`/bookings/${id}`);
            await expect(page.locator("[data-custody-phase]")).toContainText("Dispute open");
            await page.getByLabel(/I have physically received the returned equipment/).check();
            const button=page.getByRole("button",{name:"Acknowledge physical return and begin inspection"});
            const [r]=await Promise.all([page.waitForResponse(x=>x.url().endsWith("/meetup/receipt")&&x.request().method()==="POST"),button.click()]);
            assert.equal(r.status(),200);
            await expect(page.locator("[data-custody-phase]")).toContainText("inspection pending",{timeout:30000});
            await expect(button).toHaveCount(0);
            await page.close();
            const staff=await browser.newContext();
            await staff.addCookies([{name:"p2p_session",value:admin.cookie.split("=")[1],url:base}]);
            const detail=await staff.newPage();
            await detail.goto(base+`/admin/bookings/${id}`);
            await expect(detail.getByRole("region",{name:"Investigation context",exact:true})).toContainText("inspection pending");
          } finally {await browser.close();}
        } else assert.equal((await ack(id,proof.challengeId)).status,200);
        if(pending) assert.equal((await founders.execute(caseId!,pending)).status,409);
        const recorded=(await custody(id)).receivedAt;assert.ok(recorded);
        if(timing==="after receipt")await open();
        assert.equal((await custody(id)).openCase,true);
        assert.deepEqual((await custody(id)).receivedAt,recorded);
        assert.deepEqual(await deadlines(proof.challengeId),verified);
        assert.deepEqual(await photos(id),original);
        const replay=await ack(id,proof.challengeId);assert.equal(replay.status,200);assert.equal((await replay.json()).replayed,true);
        assert.equal((await db.query(`SELECT id FROM "MeetupEvent" WHERE "challengeId"=$1 AND kind='PHYSICAL_RECEIPT_ACK'`,[proof.challengeId])).rowCount,1);
        assert.equal((await stage(id,"inspection",owner.cookie,evidence({acceptable:true}))).status,409);
        assert.equal((await stage(id,"meetup/issue",renter.cookie,{purpose:"RETURN",requestKey:randomUUID()})).status,409);
        if(timing==="after receipt"){
          const resolve=(outcome:string)=>founders.resolve(caseId!,{outcome,reason:"Synthetic reviewed decision",finding:"NO_ACTIONABLE_ISSUE"});
          assert.equal((await resolve("CONTINUE_RETURN")).status,409);
          assert.equal((await resolve("CLOSE_RETURNED")).status,409);
          assert.equal((await resolve("RESUME_INSPECTION")).status,200);
          const state=await custody(id);assert.equal(state.openCase,false);assert.equal(state.status,"INSPECTION");assert.deepEqual(state.receivedAt,recorded);
        }
      } finally {if(timing==="before submission") await db.query(`UPDATE "User" SET "accountStatus"='ACTIVE' WHERE id=$1`,[renter.id]);}
    });
  }
  await t.test("receipt and two-founder execution retain one coherent ordering",async()=>{
    const {id}=await booking();
    assert.equal((await acquire(id,await prepare(id))).status,200);
    await fixture.arrivals(id,"RETURN");
    assert.equal((await stage(id,"return",renter.cookie,evidence())).status,200);
    const proof=await issue(id);
    assert.equal((await scan(id,proof)).status,200);
    const originalDeadlines=await deadlines(proof.challengeId),originalPhotos=await photos(id);
    const opened=await stage(id,"dispute",owner.cookie,reason);
    assert.equal(opened.status,201);
    const caseId=(await opened.json()).dispute.id;
    const payload={outcome:"RESUME_INSPECTION",finding:"INSUFFICIENT_EVIDENCE",reason:"Review recorded return evidence"};
    const proposed=await founders.propose(caseId,payload);
    assert.equal(proposed.status,200);const revision=(await proposed.json()).id;
    for(const actor of [founders.first,founders.second]) assert.equal((await founders.review(caseId,revision,actor)).status,200);
    const [receipt,execution]=await Promise.all([ack(id,proof.challengeId),founders.execute(caseId,revision)]);
    assert.equal(receipt.status,200);
    assert.ok([200,409].includes(execution.status));
    const received=(await custody(id)).receivedAt;
    assert.ok(received);
    if(execution.status===409){
      assert.equal((await custody(id)).openCase,true);
      assert.equal((await founders.execute(caseId,revision)).status,409);
      assert.equal((await founders.resolve(caseId,payload)).status,200);
    }
    assert.deepEqual((await custody(id)).receivedAt,received);
    assert.equal((await custody(id)).openCase,false);
    assert.deepEqual(await deadlines(proof.challengeId),originalDeadlines);
    assert.deepEqual(await photos(id),originalPhotos);
  });
  await t.test("historical return proof retains its original binding; fallback requires both acknowledgements",async()=>{
    const {id}=await booking();
    assert.equal((await acquire(id,await prepare(id))).status,200);
    for(const actor of [owner,renter]){
      assert.equal((await stage(id,"meetup/checkin",actor.cookie,{purpose:"RETURN",mode:"unavailable",reason:"DENIED",requestKey:randomUUID()})).status,200);
    }
    const fallback={purpose:"RETURN",reason:"Owned participants acknowledge unavailable location",acknowledged:true};
    assert.equal((await stage(id,"meetup/fallback",owner.cookie,fallback)).status,200);
    assert.equal((await stage(id,"return",renter.cookie,evidence())).status,409);
    assert.equal((await stage(id,"meetup/fallback",renter.cookie,fallback)).status,200);
    assert.equal((await stage(id,"return",renter.cookie,evidence())).status,200);
    // A pre-context challenge populated with the original binding and an owned QR token.
    const challengeId=randomUUID(),token=randomBytes(32).toString("hex");
    await db.query(`INSERT INTO "MeetupChallenge" (id,"bookingId",purpose,"issuerId","issueKey","verifierId","bookingState","bookingVersion","bookingUpdatedAt",
      "ownerCheckId","borrowerCheckId","fallbackId","tokenHash","codeHash","expiresAt")
      SELECT $1,b.id,'RETURN',b."renterId",$2,b."ownerId",b.status::text,s."bookingVersion",b."updatedAt",
      f."ownerCheckId",f."borrowerCheckId",f.id,$3,repeat('a',64),now()+interval '60 seconds'
      FROM "Booking" b JOIN "MeetupSession" s ON s."bookingId"=b.id JOIN "MeetupFallback" f ON f."bookingId"=b.id AND f.purpose='RETURN' WHERE b.id=$4`,
      [challengeId,randomUUID(),createHash("sha256").update(token).digest("hex"),id]);
    const oldDeadline=await deadlines(challengeId);
    const dispute=await stage(id,"dispute",owner.cookie,reason);assert.equal(dispute.status,201);
    const caseId=(await dispute.json()).dispute.id;
    assert.equal((await scan(id,{challengeId,qrPayload:`HUSTLEN1:${id}:RETURN:${challengeId}:${token}`})).status,409);
    const stale=await issue(id),current=await issue(id);
    assert.equal((await scan(id,stale)).status,409);
    const bound=await deadlines(current.challengeId);
    // The case was opened after submission. Its existing RESUME_INSPECTION outcome is eligible before receipt.
    assert.equal((await founders.resolve(caseId!,{outcome:"RESUME_INSPECTION",finding:"INSUFFICIENT_EVIDENCE",reason:"Owned historical return review"})).status,200);
    assert.equal((await scan(id,current)).status,200);
    assert.deepEqual((await deadlines(current.challengeId)).expiresAt,bound.expiresAt);
    assert.equal((await ack(id,current.challengeId)).status,200);
    assert.equal((await custody(id)).receiptProvenance,"REDUCED_LOCATION");
    assert.deepEqual(await deadlines(challengeId),oldDeadline);
  });
  await t.test("competing accepted reservations serialize at acquisition",async()=>{
    const first=await booking(), second=await booking(first.listing,3);
    const bookings=[first,second],proofs=await Promise.all(bookings.map(b=>prepare(b.id)));
    const outcomes=await withListingWaiters(db,first.listing,()=>bookings.map((b,i)=>acquire(b.id,proofs[i])));
    assert.deepEqual(outcomes.map(r=>r.status).sort(),[200,409]);
    const loser=outcomes.findIndex(r=>r.status===409);
    assert.equal((await custody(bookings[loser].id)).status,"HANDOFF_PENDING");
    assert.equal((await acquire(bookings[loser].id,proofs[loser])).status,409);
    const result=await db.query('SELECT "consumedAt","completedAt" FROM "MeetupChallenge" WHERE id=$1',[proofs[loser].meetupChallengeId]);
    assert.ok(result.rows[0].consumedAt);assert.equal(result.rows[0].completedAt,null);
    assert.equal((await db.query('SELECT FROM "RentalCustody" WHERE "listingId"=$1 AND "pickupAt" IS NOT NULL',[first.listing])).rowCount,1);
    const held = bookings[1-loser].id, next = bookings[loser].id;
    const attempt = () => acquire(next, proofs[loser]);
    await fixture.arrivals(held,"RETURN");
    assert.equal((await stage(held,"return",renter.cookie,evidence())).status,200);
    assert.equal((await attempt()).status,409);
    const receipt = await fixture.scanPayload(held,"RETURN");
    assert.equal((await attempt()).status,409);
    const [received, competing] = await Promise.all([ack(held,receipt.meetupChallengeId),attempt()]);
    assert.equal(received.status,200);
    assert.equal(competing.status,409);
    assert.ok((await custody(held)).receivedAt);
    assert.equal((await attempt()).status,409,"Physical receipt leaves the independent inspection hold");
    assert.equal((await stage(held,"inspection",owner.cookie,evidence({acceptable:true}))).status,200);
    assert.equal((await attempt()).status,200);
    assert.equal((await custody(held)).status,"COMPLETED");
    assert.equal((await custody(next)).status,"IN_USE");
  });
  await t.test("limited-provenance acquisition and obligations under later restrictions",async()=>{
    const first=await booking(undefined,0,false), next=await booking(first.listing,3,false);
    for(const b of [first,next]) assert.equal((await stage(b.id,"handoff",owner.cookie,evidence())).status,200);
    await db.query('UPDATE "Listing" SET "adminRestricted"=true WHERE id=$1',[first.listing]);
    await db.query(`UPDATE "User" SET "accountStatus"='SUSPENDED' WHERE id=$1`,[renter.id]);
    try {
      assert.equal((await stage(first.id,"handoff",renter.cookie,evidence())).status,200);
      assert.equal((await custody(first.id)).pickupProvenance,"HISTORICAL");
      assert.equal((await stage(next.id,"handoff",renter.cookie,evidence())).status,409);
      assert.equal((await stage(first.id,"return",renter.cookie,evidence())).status,200);
      const enter=await fetch(base+`/api/bookings/${first.id}`,{method:"PATCH",headers:{Cookie:owner.cookie,Origin:base,"Content-Type":"application/json"},body:JSON.stringify({action:"inspect"})});
      assert.equal(enter.status,200);
      assert.equal((await custody(first.id)).receivedAt,null);
      assert.equal((await stage(first.id,"inspection",owner.cookie,evidence({acceptable:true}))).status,200);
      assert.equal((await custody(first.id)).receiptProvenance,"HISTORICAL");
      assert.equal((await stage(next.id,"handoff",renter.cookie,evidence())).status,200);
      const fresh=await booking(first.listing,6,false);
      assert.equal((await stage(fresh.id,"handoff",owner.cookie,evidence())).status,403);
    } finally {await db.query(`UPDATE "User" SET "accountStatus"='ACTIVE' WHERE id=$1`,[renter.id]);}
  });
  await t.test("partial acknowledgement on the acquiring booking cannot be overwritten",async()=>{
    const {id}=await booking();
    const proof=await prepare(id);
    await db.query('UPDATE "Handoff" SET "confirmedAt"=now() WHERE "bookingId"=$1',[id]);
    const before=await custody(id);
    assert.equal(before.ambiguous,true);
    assert.equal((await acquire(id,proof)).status,409);
    assert.deepEqual(await custody(id),before);
    assert.equal((await db.query('SELECT "completedAt" FROM "MeetupChallenge" WHERE id=$1',[proof.meetupChallengeId])).rows[0].completedAt,null);
  });
  await t.test("historical ambiguity blocks acquisition and surfaces an internal investigation reason",async()=>{
    const first=await booking(), next=await booking(first.listing,3);
    await prepare(next.id);
    await db.query(`UPDATE "Booking" SET status='ADMIN_CLOSED' WHERE id=$1`,[first.id]);
    const original=await custody(first.id);
    assert.equal(original.ambiguous,true);
    const browser=await launchBrowser();
    try {
      const page=await browser.newPage();
      await page.goto(base+"/login");
      await page.getByLabel("Email address",{exact:true}).fill(renter.email);
      await page.getByLabel("Password",{exact:true}).fill(password);
      await page.getByRole("button",{name:"Log in",exact:true}).click();
      await expect(page).toHaveURL(base+"/dashboard",{timeout:30000});
      await expect(page.getByRole("heading",{name:"Welcome, "+renter.name,exact:true})).toBeVisible({timeout:30000});
      await page.goto(base+`/bookings/${next.id}`);
      const form=page.locator("form").filter({has:page.getByRole("heading",{name:"Confirm receipt as borrower"})});
      await expect(form).toBeVisible();
      for (const select of await form.getByRole("combobox").all()) await select.selectOption("yes");
      await form.getByLabel("Condition notes").fill("Owned condition record");
      for(const box of await form.getByRole("checkbox").all()) await box.check();
      page.once("dialog",dialog=>dialog.accept());
      const [response]=await Promise.all([page.waitForResponse(r=>r.url().endsWith("/handoff")&&r.request().method()==="POST"),
        form.getByRole("button",{name:"Confirm receipt as borrower"}).click()]);
      assert.equal(response.status(),409);
      await expect(form.getByRole("alert")).toHaveText("Pickup unavailable: the item has outstanding or uncertain physical custody.");
      await page.close();
      const staff=await browser.newContext();
      await staff.addCookies([{name:"p2p_session",value:admin.cookie.split("=")[1],url:base}]);
      const detail=await staff.newPage();
      await detail.goto(base+`/admin/listings/${first.listing}?wbCategory=LISTING_REVIEW`);
      await expect(detail.getByRole("region",{name:"Investigation context",exact:true})).toContainText("Physical custody evidence requires review");
    } finally {await browser.close();}
    assert.deepEqual(await custody(first.id),original);
    assert.equal((await custody(next.id)).pickupAt,null);
  });
  if (process.env.MRT_TEST_R07B_PROVISIONAL === "1") await t.test("departed alias completes an existing return during vacancy", async () => {
    const {id} = await booking();
    assert.equal((await acquire(id,await prepare(id))).status,200);
    await associateFounder(db,renter.id,founders.one.person,true);
    await db.query("SELECT founder_decision.depart($1,$2,$3)",[founders.one.association,"Fixture departure","fixture mandate"]);
    assert.equal((await db.query("SELECT founder_decision.current_roster() AS roster")).rows[0].roster,null);
    assert.equal((await stage(id,"return",renter.cookie,evidence())).status,401);
    const login = await post("/api/auth/login","",{email:renter.email,password});
    assert.equal(login.status,200);
    renter.cookie = login.headers.get("set-cookie")!.split(";")[0];
    const returning = meetupFixture(base,owner.cookie,renter.cookie);
    await returning.arrivals(id,"RETURN");
    assert.equal((await stage(id,"return",renter.cookie,evidence())).status,200);
    const proof = await issue(id);
    assert.equal((await scan(id,proof)).status,200);
    assert.equal((await ack(id,proof.challengeId)).status,200);
    assert.ok((await custody(id)).receivedAt);
  });

});
