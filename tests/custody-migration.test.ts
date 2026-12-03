import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {cp,mkdir,readdir,writeFile} from "node:fs/promises";
import path from "node:path";
import {test} from "node:test";
import {connectTestDatabase} from "./support/test-database";
import {historicalMeetupProof} from "./support/historical-meetup-proof";

test("upgrade populated R03 custody histories while preserving every original field",async t=>{
  const db=await connectTestDatabase();t.after(()=>db.end());
  const folder=path.join(process.env.MRT_TEST_ARTIFACT_DIR!,"r03");
  const root=path.resolve("prisma/migrations"), migr="20261203090000_independent_rental_custody";
  const names=(await readdir(root)).filter(n=>/^\d/.test(n)&&n<migr).sort();
  assert.equal(names.length,33);
  await mkdir(path.join(folder,"migrations"),{recursive:true});
  for(const name of [...names,"migration_lock.toml"])await cp(path.join(root,name),path.join(folder,"migrations",name),{recursive:true});
  const config=path.join(folder,"prisma.config.ts");
  await writeFile(config,`import {defineConfig} from ${JSON.stringify(path.resolve("node_modules/prisma/config.js"))};export default defineConfig({schema:${JSON.stringify(path.resolve("prisma/schema.prisma"))},migrations:{path:${JSON.stringify(path.join(folder,"migrations"))}},datasource:{url:process.env.DATABASE_URL}});`);
  const deploy=(file:string)=>execFileSync(process.execPath,["node_modules/prisma/build/index.js","migrate","deploy","--config",file],{stdio:"pipe"});
  deploy(config);
  const user=async(name:string)=>(await db.query(`INSERT INTO "User"(name,email,"passwordHash","updatedAt") VALUES($1,$2,'owned historical fixture',now()) RETURNING id`,[name,name+"@fixture.test"])).rows[0].id;
  const owner=await user("owner"),renter=await user("renter");
  const listing=(await db.query(`INSERT INTO "Listing" ("ownerId",title,description,category,price,condition,"updatedAt") VALUES($1,'Owned fixture','sample','Cameras',10,'good',now()) RETURNING id`,[owner])).rows[0].id;
  const station=(await db.query('SELECT id FROM "MrtStation" ORDER BY id LIMIT 1')).rows[0].id;
  const day=86400000, now=Date.now(), pickup=new Date(now-2*day), receipt=new Date(now-day);
  const scenarios=[
    ["held","IN_USE"],["submission","RETURN_PENDING"],["enrolled receipt","INSPECTION"],["inspected","COMPLETED"],
    ["legacy bilateral","COMPLETED"],["legacy inspection only","INSPECTION"],["case","DISPUTED"],["orphan case label","DISPUTED"],
    ["received closure","ADMIN_CLOSED"],["status closure","ADMIN_CLOSED"],["status complete","COMPLETED"],
    ["wrong actor","IN_USE"],["uncorroborated receipt","INSPECTION"],["prepared","HANDOFF_PENDING"],
  ] as const;
  const ids=new Map<string,number>();
  for(const [label,status] of scenarios){
    const id=(await db.query(`INSERT INTO "Booking" ("listingId","ownerId","renterId","meetingStationId","startAt","endAt",status,"totalPrice","updatedAt")
      VALUES($1,$2,$3,$4,'2023-12-01','2023-12-02',$5,10,now()) RETURNING id`,[listing,owner,renter,station,status])).rows[0].id;
    ids.set(label,id);
    if(label.startsWith("status")||label==="orphan case label")continue;
    const enrolled=!label.startsWith("legacy");
    if(enrolled)await db.query('INSERT INTO "MeetupSession" ("bookingId","enabledBy") VALUES($1,$2)',[id,owner]);
    await db.query(`INSERT INTO "Handoff" ("bookingId","performedBy","confirmedBy","ownerConditionConfirmed","conditionConfirmed","timestamp","confirmedAt","updatedAt")
      VALUES($1,$2,$3,true,$4,$5,$6,now())`,[id,owner,label==="prepared"?null:label==="wrong actor"?owner:renter,label!=="prepared",new Date(now-3*day),label==="prepared"?null:pickup]);
    if(label==="prepared")continue;
    if(enrolled)await historicalMeetupProof(db,id,owner,renter,"PICKUP",pickup);
    if(label==="case")await db.query(`INSERT INTO "Dispute" ("bookingId","openedBy",reason,description) VALUES($1,$2,'Historical concern','Original dispute')`,[id,renter]);
    if(["held","case","wrong actor"].includes(label))continue;
    const historical=label==="legacy bilateral", inspected=label==="inspected"||label==="legacy inspection only";
    await db.query(`INSERT INTO "Return" ("bookingId","initiatedBy","returnConfirmed","timestamp","confirmedBy","confirmedAt","conditionConfirmed","inspectedBy","inspectedAt","inspectionAccepted","updatedAt")
      VALUES($1,$2,true,$3,$4,$5,$6,$7,$8,$9,now())`,[id,renter,new Date(now-1.5*day),historical?owner:null,historical?receipt:null,historical,inspected?owner:null,inspected?receipt:null,inspected?true:null]);
    if(["enrolled receipt","inspected","received closure","uncorroborated receipt"].includes(label)){
      await historicalMeetupProof(db,id,label==="uncorroborated receipt"?renter:owner,label==="uncorroborated receipt"?owner:renter,"RETURN",receipt);
    }
  }
  async function snapshot(after:boolean){
    const rows:Record<string,unknown>={};
    for(const table of ["User","Listing","Booking","Handoff","Return","Dispute","MeetupSession","MeetupChallenge","MeetupCheckIn","MeetupEvent"]){
      const strip=after&&table==="Booking"?"-'returnVerificationRevision'":after&&table==="MeetupChallenge"?"-'returnContext'":"";
      rows[table]=(await db.query(`SELECT to_jsonb(t)${strip} AS row FROM "${table}" t ORDER BY 1`)).rows;
    }
    return rows;
  }
  const checksums=async()=>(await db.query('SELECT migration_name,checksum FROM "_prisma_migrations" WHERE migration_name<$1 ORDER BY 1',[migr])).rows;
  const before=await snapshot(false),original=await checksums();deploy(path.resolve("prisma7.config.ts"));
  assert.deepEqual(await snapshot(true),before);assert.deepEqual(await checksums(),original);
  assert.equal((await db.query('SELECT FROM "Booking" WHERE "returnVerificationRevision"<>0')).rowCount,0);
  assert.equal((await db.query('SELECT FROM "MeetupChallenge" WHERE "returnContext" IS NOT NULL')).rowCount,0);
  for(const [label] of scenarios){
    const [c]=(await db.query('SELECT * FROM "RentalCustody" WHERE "bookingId"=$1',[ids.get(label)])).rows;
    assert.equal(c.ambiguous,["wrong actor","legacy inspection only","status complete","status closure","orphan case label","uncorroborated receipt"].includes(label),label);
    assert.equal(c.openCase,label==="case",label);
    const verified=["enrolled receipt","inspected","received closure"].includes(label);
    assert.deepEqual(c.receivedAt,verified||label==="legacy bilateral"?receipt:null,label);
    assert.equal(c.receiptProvenance,verified?"LOCATION":label==="legacy bilateral"?"HISTORICAL":null,label);
    assert.equal(c.inspected,["inspected","legacy inspection only"].includes(label),label);
    if(label==="prepared")assert.equal(c.pickupAt,null);
  }
  assert.ok((await db.query('SELECT FROM "RentalCustody" WHERE "listingId"=$1 AND "pickupAt" IS NOT NULL AND "receivedAt" IS NULL',[listing])).rows.length>1);
});
