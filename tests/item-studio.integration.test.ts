import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID,createHash} from "node:crypto";
import {writeFile} from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import {expect} from "playwright/test";
import {connectTestDatabase} from "./support/test-database";
import {launchBrowser,collectBrowserErrors} from "./support/browser";
import {emptyDraft,type DraftData} from "../lib/item-studio/contracts";
import type {DocumentationChecklist} from "../lib/item-documentation/checklists";
type Summary={revision:number;data:DraftData;checklist:DocumentationChecklist;photos:{id:string;areaId:string;storedHash:string;quality:{warnings:string[]}}[];versions:{id:string;revision:number;data:DraftData;confirmedAt:string}[]};
test("13D-R1 persisted owner studio, immutable photos/version/audit, atomic rollback and real bilingual browser",{timeout:120000},async t=>{
 const db=await connectTestDatabase(),base=process.env.TEST_BASE_URL!,art=process.env.MRT_TEST_ARTIFACT_DIR!;t.after(async()=>{await db.end();});
 if(process.env.NODE_ENV==="production"){for(const route of ["/dev/item-studio","/api/dev/item-studio?kind=listing&id=1","/api/dev/item-studio/photos/"+randomUUID()])for(const method of ["GET","POST"]){const r=await fetch(base+route,{method,headers:{Origin:base,"X-Hustlen-Item-Studio":"1","Content-Type":"application/json"},...(method==="POST"?{body:JSON.stringify({confirmed:true,role:"ADMIN"})}:{})});assert.equal(r.status,404);assert.match(r.headers.get("cache-control")!,/no-store/);}return;}
 const actors=[];for(const name of ["Synthetic Studio Owner","Synthetic Studio Borrower","Synthetic Other Owner"]){const email=randomUUID()+"@fixture.test",password="Owned-studio-13dr1!";const r=await fetch(base+"/api/auth/register",{method:"POST",headers:{Origin:base,"Content-Type":"application/json"},body:JSON.stringify({name,email,password})});assert.equal(r.status,201);actors.push({id:(await r.json()).user.id,email,password,token:r.headers.get("set-cookie")!.match(/p2p_session=([^;]+)/)![1]});}
 const [owner,borrower,other]=actors;
 const listing=(await db.query(`INSERT INTO "Listing"("ownerId",title,description,category,price,condition,status,"updatedAt")VALUES($1,'Synthetic saved Studio camera','Owned test fixture','Cameras',10,'Original listing condition','INACTIVE',NOW())RETURNING id`,[owner.id])).rows[0].id;
 const listing2=(await db.query(`INSERT INTO "Listing"("ownerId",title,description,category,price,condition,status,"updatedAt")VALUES($1,'Synthetic photo-first tool','Owned test fixture','Tools',10,'Original','INACTIVE',NOW())RETURNING id`,[other.id])).rows[0].id;
 const headers=(token=owner.token)=>({Cookie:"p2p_session="+token,Origin:base,"Content-Type":"application/json","X-Hustlen-Item-Studio":"1"});
 const get=(id=listing,token=owner.token,kind="listing")=>fetch(base+`/api/dev/item-studio?kind=${kind}&id=${id}`,{headers:headers(token)});
 const post=(body:unknown,token=owner.token)=>fetch(base+"/api/dev/item-studio",{method:"POST",headers:headers(token),body:JSON.stringify(body)});
 const save=(revision:number,data:DraftData)=>post({action:"SAVE",listingId:listing,expectedRevision:revision,data});
 assert.equal((await fetch(base+`/api/dev/item-studio?kind=listing&id=${listing}`)).status,401);assert.equal((await get(listing,borrower.token)).status,404);
 const wrongOrigin=await fetch(base+"/api/dev/item-studio",{method:"POST",headers:{...headers(),Origin:"https://attacker.invalid"},body:JSON.stringify({action:"SAVE",listingId:listing,expectedRevision:0,data:emptyDraft()})});assert.equal(wrongOrigin.status,403);
 const noCsrf=await fetch(base+"/api/dev/item-studio",{method:"POST",headers:{Cookie:"p2p_session="+owner.token,Origin:base,"Content-Type":"application/json"},body:JSON.stringify({})});assert.equal(noCsrf.status,403);
 assert.equal((await post({action:"SAVE",listingId:listing,expectedRevision:0,data:emptyDraft(),ownerId:other.id})).status,400);
 const initial:Summary=await(await get()).json();assert.equal(initial.revision,0);
 const draft:DraftData={...emptyDraft(),accessoryStatement:"DECLARED",condition:"Known body wear",defects:"One known cosmetic scuff",accessories:[{name:"Cap",quantity:"1",declaration:"INCLUDED",visibility:"NOT_VISIBLE",photoId:null}]};
 let r=await save(0,draft);assert.equal(r.status,200);let s:Summary=await r.json();assert.equal(s.revision,1);assert.deepEqual((await(await get()).json()).data,draft);
 assert.equal((await post({action:"CONFIRM",listingId:listing,expectedRevision:1,confirmed:true})).status,400);
 const concurrent=await Promise.all([save(1,draft),save(1,draft)]);assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,409]);s=await(await get()).json();
 const pixels=await sharp({create:{width:800,height:800,channels:3,background:{r:120,g:110,b:90}}}).png().toBuffer();
 const upload=(id:number,revision:number,area:string,token=owner.token,bytes=pixels,mime="image/png")=>{const f=new FormData();f.set("listingId",String(id));f.set("expectedRevision",String(revision));f.set("areaId",area);f.set("photo",new Blob([new Uint8Array(bytes)],{type:mime}),"synthetic.png");return fetch(base+"/api/dev/item-studio",{method:"POST",headers:{Cookie:"p2p_session="+token,Origin:base,"X-Hustlen-Item-Studio":"1"},body:f});};
 assert.equal((await upload(listing,s.revision,"body",owner.token,Buffer.from("bad"))).status,400);
 assert.equal((await upload(listing,s.revision,"body",owner.token,pixels,"image/jpeg")).status,400);
 assert.equal((await upload(listing,s.revision,"foreign-area")).status,400);
 for(const area of s.checklist.areas){r=await upload(listing,s.revision,area.id);assert.equal(r.status,200);s=await r.json();}
 assert(s.photos[0].quality.warnings.includes("LOW_DETAIL"));const photo=s.photos[0];
 const photoR=await fetch(base+"/api/dev/item-studio/photos/"+photo.id,{headers:headers()});assert.equal(photoR.status,200);assert.equal(createHash("sha256").update(Buffer.from(await photoR.arrayBuffer())).digest("hex"),photo.storedHash);
 assert.equal((await fetch(base+"/api/dev/item-studio/photos/"+photo.id,{headers:headers(borrower.token)})).status,404);
 const photoFirst=await upload(listing2,0,"housing",other.token);assert.equal(photoFirst.status,200);const otherPhoto=(await photoFirst.json()).photos[0];
 const foreign={...s.data,photos:[{areaId:"body",photoId:otherPhoto.id},...s.data.photos.filter(p=>p.areaId!=="body")]};assert.equal((await save(s.revision,foreign)).status,400);
 const functions: NonNullable<DraftData["functions"]> = [
  {name:"Viewfinder",instructions:"Follow the manufacturer’s instructions.",observation:"NOT_TESTED"},
  {name:"Playback",instructions:"",observation:"UNKNOWN"},
 ];
 r=await save(s.revision,{...s.data,functions});assert.equal(r.status,200);s=await r.json();
 assert.deepEqual((await(await get()).json()).data.functions,functions);
 r=await post({action:"CONFIRM",listingId:listing,expectedRevision:s.revision,confirmed:true});assert.equal(r.status,200);s=await r.json();const originalVersion=JSON.parse(JSON.stringify(s.versions[0]));
 assert.deepEqual(originalVersion.data.functions,functions);
 const versionUrl = base + "/api/dev/item-studio?listingId=" + listing + "&versionId=" + originalVersion.id;
 for (const method of ["PUT", "DELETE"]) {
  const mutation = await fetch(versionUrl, {method,headers:headers()});
  assert.equal(mutation.status,405);
 }
 const changed: DraftData={...s.data,condition:"Later owner revision",functions:[{...functions[0],observation:"ISSUE_OBSERVED"}]};r=await save(s.revision,changed);assert.equal(r.status,200);s=await r.json();assert.deepEqual(s.versions[0],originalVersion);
 // Required event failure rolls back the draft write, not merely its log.
 await db.query(`CREATE FUNCTION studio_test_reject_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'owned synthetic audit failure'; END $$`);await db.query(`CREATE TRIGGER studio_test_event_failure BEFORE INSERT ON "DevItemEvent" FOR EACH ROW EXECUTE FUNCTION studio_test_reject_event()`);
 try{assert.equal((await save(s.revision,{...changed,defects:"Must roll back"})).status,503);}finally{await db.query('DROP TRIGGER studio_test_event_failure ON "DevItemEvent"');await db.query('DROP FUNCTION studio_test_reject_event()');}
 assert.equal((await(await get()).json()).revision,s.revision);assert.equal((await(await get()).json()).data.defects,changed.defects);
 for(const table of ["DevItemVersion","DevItemPhoto","DevItemEvent"]){await assert.rejects(db.query(`UPDATE "${table}" SET "listingId"="listingId" WHERE "listingId"=$1`,[listing]));await assert.rejects(db.query(`DELETE FROM "${table}" WHERE "listingId"=$1`,[listing]));await assert.rejects(db.query(`TRUNCATE "${table}" CASCADE`));}
 await assert.rejects(db.query('UPDATE "DevItemDraft" SET revision=revision+1 WHERE "listingId"=$1',[listing]));
 await db.query("BEGIN");try{await db.query("SELECT set_config('hustlen.item_studio','owned-studio-only',true),set_config('hustlen.item_actor',$1,true)",[String(owner.id)]);await db.query('UPDATE "DevItemDraft" SET revision=revision+1 WHERE "listingId"=$1',[listing]);await assert.rejects(db.query("COMMIT"));}finally{await db.query("ROLLBACK");}

 const station=(await db.query(`INSERT INTO "MrtStation"(code,name)VALUES('SYNSTUDIO','Synthetic studio station')RETURNING id`)).rows[0].id;
 const booking=(await db.query(`INSERT INTO "Booking"("listingId","ownerId","renterId","meetingStationId","startAt","endAt",status,"totalPrice","updatedAt")VALUES($1,$2,$3,$4,'2027-01-01','2027-01-02','CONFIRMED',10,NOW())RETURNING id`,[listing,owner.id,borrower.id,station])).rows[0].id;
 for(const actor of [owner,borrower]){const a=await(await get(booking,actor.token,"booking")).json();assert.equal(a.agreedDocumentation.creationAllowed,false);assert.equal(a.agreedDocumentation.snapshot,null);assert.equal(a.ownerConfirmed.length,actor===owner?1:0);}
 assert.equal((await get(booking,other.token,"booking")).status,404);
 await db.query('UPDATE "Listing" SET condition=\'Live listing changed\' WHERE id=$1',[listing]);assert.deepEqual((await(await get()).json()).versions[0],originalVersion);
 const browser=await launchBrowser();t.after(async()=>{await browser.close();});const context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:"reduce"}),errors:string[]=[],external:string[]=[];collectBrowserErrors(context,errors);context.on("request",r=>{if(new URL(r.url()).origin!==base)external.push(new URL(r.url()).origin);});const page=await context.newPage();
 await page.goto(base+"/login");await page.getByLabel("Email address",{exact:true}).fill(owner.email);await page.getByLabel("Password",{exact:true}).fill(owner.password);await page.getByRole("button",{name:"Log in",exact:true}).click();await expect(page).not.toHaveURL(/\/login$/, {timeout:30000});
 await page.goto(base+"/dev/item-studio");await page.getByLabel("Owned listing ID",{exact:true}).fill(String(listing));await page.getByRole("button",{name:"Open documentation",exact:true}).click();await expect(page.getByLabel("Declared condition",{exact:true})).toHaveValue("Later owner revision");
 await page.getByLabel("Declared condition",{exact:true}).fill("Browser saved condition");await expect(page.getByRole("status")).toContainText("Unsaved changes");await page.getByRole("button",{name:"Save draft",exact:true}).click();await expect(page.getByRole("status")).toContainText("Saved draft");await page.reload();await page.getByLabel("Owned listing ID",{exact:true}).fill(String(listing));await page.getByRole("button",{name:"Open documentation",exact:true}).click();await expect(page.getByLabel("Declared condition",{exact:true})).toHaveValue("Browser saved condition");
 await page.getByRole("combobox",{name:"Entry path",exact:true}).selectOption("photo");await page.getByLabel("Select / capture item photo",{exact:true}).first().setInputFiles({name:"browser-synthetic.png",mimeType:"image/png",buffer:pixels});await page.getByLabel("Select / capture item photo",{exact:true}).nth(1).setInputFiles({name:"browser-second.png",mimeType:"image/png",buffer:pixels});await page.getByRole("button",{name:"Save draft",exact:true}).click();await expect(page.getByRole("status")).toContainText("Unsaved changes");const uploaded=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/dev/item-studio"&&r.request().method()==="POST");await page.getByRole("button",{name:"Save photo for this area",exact:true}).first().click();assert.equal((await uploaded).status(),200);await expect(page.getByRole("status")).toContainText("Unsaved changes");await expect(page.getByRole("button",{name:"Save photo for this area",exact:true}).nth(1)).toBeEnabled();const secondUpload=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/dev/item-studio"&&r.request().method()==="POST");await page.getByRole("button",{name:"Save photo for this area",exact:true}).nth(1).click();assert.equal((await secondUpload).status(),200);await expect(page.getByRole("status")).toContainText("Saved draft");
 await page.getByRole("checkbox",{name:/I reviewed and confirm/}).check();await page.getByRole("button",{name:"Confirm saved version",exact:true}).click();await expect(page.locator('details')).toHaveCount(2);
 const confirmed: Summary = await (await get()).json();
 assert.notEqual(confirmed.versions[0].id, originalVersion.id);
 assert.deepEqual(confirmed.versions[0].data.functions, changed.functions);
 assert.deepEqual(confirmed.versions[1], originalVersion);await expect(page.locator("#experience-preferences")).toHaveAttribute("aria-busy","false");await page.screenshot({path:path.join(art,"studio-desktop-en.png"),fullPage:true});
 const inspection=await context.newPage();await inspection.goto(base+"/dev/inspection");await inspection.getByLabel("Your booking ID",{exact:true}).fill(String(booking));await inspection.getByRole("button",{name:"Load permitted rental",exact:true}).click();await expect(inspection.getByRole("heading",{name:"Owner-confirmed listing documentation (NOT agreed rental terms)",exact:true})).toBeVisible();await expect(inspection.getByText("Browser saved condition",{exact:true})).toBeVisible();await expect(inspection.locator("#experience-preferences")).toHaveAttribute("aria-busy","false");await inspection.screenshot({path:path.join(art,"studio-inspection-desktop.png"),fullPage:true});await inspection.close();
 await page.getByRole("combobox",{name:"Language",exact:true}).selectOption("zh-TW");for(const [name,width,height] of [["tablet",820,1100],["mobile",390,844]]as const){await page.setViewportSize({width,height});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:path.join(art,`studio-${name}-zh.png`),fullPage:true});}
 await page.keyboard.press("Tab");assert(await page.evaluate(()=>document.activeElement!==document.body));assert.deepEqual(errors,[]);assert.deepEqual(external,[]);await writeFile(path.join(art,"studio-browser.json"),JSON.stringify({nativeLogin:true,saveReload:true,explicitConfirmation:true,immutableVersionHistory:true,widths:[1440,820,390],locales:["en","zh-TW"],errors,externalOrigins:external},null,2));await context.close();
 assert.equal((await db.query('SELECT status FROM "Listing" WHERE id=$1',[listing])).rows[0].status,"INACTIVE");
 // A credential-style account lock followed by session revocation must not allow a queued write.
 const queued:Summary=await(await get()).json();await db.query("BEGIN");await db.query('SELECT id FROM "User" WHERE id=$1 FOR UPDATE',[owner.id]);const pending=save(queued.revision,queued.data);
 try{await expect.poll(async()=>{await db.query('SELECT pg_stat_clear_snapshot()');return Number((await db.query("SELECT count(*) n FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND wait_event_type='Lock' AND query LIKE '%User%' AND query LIKE '%FOR SHARE%'")).rows[0].n);}).toBeGreaterThan(0);await db.query('DELETE FROM "AuthSession" WHERE "tokenHash"=$1',[createHash("sha256").update(owner.token).digest("hex")]);await db.query("COMMIT");}finally{await db.query("ROLLBACK");}
 assert.equal((await pending).status,401);assert.equal((await db.query('SELECT revision FROM "DevItemDraft" WHERE "listingId"=$1',[listing])).rows[0].revision,queued.revision);
 await fetch(base+"/api/auth/logout",{method:"POST",headers:headers()});assert.equal((await get()).status,401);assert.equal((await fetch(base+"/api/dev/item-studio/photos/"+photo.id,{headers:headers()})).status,401);
 await db.query('UPDATE "AuthSession" SET "expiresAt"=NOW()-interval \'1 minute\' WHERE "tokenHash"=$1',[createHash("sha256").update(other.token).digest("hex")]);assert.equal((await get(listing2,other.token)).status,401);
 const rows=await db.query('SELECT count(*)::int n FROM "DevItemEvent" WHERE "listingId"=$1',[listing]);const final=(await db.query('SELECT revision FROM "DevItemDraft" WHERE "listingId"=$1',[listing])).rows[0].revision;assert.equal(rows.rows[0].n,final);
 await writeFile(path.join(art,"studio-persistence.json"),JSON.stringify({draftRevision:final,events:rows.rows[0].n,confirmedVersions:2,photosPersisted:5,originalVersionPreserved:true,photoBytesProtected:true,eventFailureRollback:true,immutableHistorySqlChecks:true,snapshotBlocked:true,noPublication:true},null,2));
});
