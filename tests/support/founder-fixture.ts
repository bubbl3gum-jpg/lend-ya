import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { Client, Pool } from "pg";
import { connectTestDatabase } from "./test-database";

type Actor = { id:number; cookie:string; password:string; email:string; name?:string };
type Query = Pick<Client | Pool,"query">;
export async function syntheticFounderAccount(db:Query,base:string,name:string):Promise<Actor> {
  const email = randomUUID()+"@fixture.test", password = "Owned-"+randomUUID()+"!";
  const response = await fetch(base+"/api/auth/register",{method:"POST",headers:{"Content-Type":"application/json",Origin:base},
    body:JSON.stringify({email,password,name})});
  assert.equal(response.status,201);
  const id = (await response.json()).user.id as number;
  await db.query('UPDATE "User" SET role=\'ADMIN\' WHERE id=$1',[id]);
  return {id,email,name,password,cookie:response.headers.get("set-cookie")!.split(";")[0]};
}
export async function associateFounder(db:Query,id:number,person=randomUUID(),existing=false) {
  const association=randomUUID();
  if(!existing) await db.query(`INSERT INTO "StaffPerson"(id,verification,"verificationSubjectHash","verificationRef","verifiedAt")
    VALUES($1,'VERIFIED',$2,$3,now())`,[person,createHash("sha256").update(person).digest("hex"),randomUUID()]);
  await db.query(`INSERT INTO "StaffAccountAssociation"(id,"personId","userId",state,"provenanceRef","verifiedAt")
    VALUES($1,$2,$3,'VERIFIED',$4,now())`,[association,person,id,randomUUID()]);
  return {person,association};
}
export async function founderFixture(base:string,designated?:Actor) {
  const db=await connectTestDatabase();
  try {
    const first=designated ?? await syntheticFounderAccount(db,base,"First Rental Founder");
    const second=await syntheticFounderAccount(db,base,"Second Rental Founder");
    const one=await associateFounder(db,first.id), two=await associateFounder(db,second.id);
    await db.query("SELECT founder_decision.appoint($1,$2,$3)",[[one.person,two.person],[one.association,two.association],"Synthetic rental mandate"]);
    async function post(id:number,actor:Pick<Actor,"cookie">,body:object) {
      return fetch(base+`/api/admin/disputes/${id}/decisions`,{method:"POST",headers:{Origin:base,Cookie:actor.cookie,"Content-Type":"application/json"},body:JSON.stringify(body)});
    }
    async function latest(id:number) {
      const reader=await connectTestDatabase();
      try {return (await reader.query("SELECT id FROM founder_decision.decision WHERE dispute=$1 ORDER BY revision DESC LIMIT 1",[id])).rows[0]?.id as string | undefined;}
      finally {await reader.end();}
    }
    const propose=async(id:number,payload:object)=>post(id,first,{operation:"PROPOSE",revision:(await latest(id))??null,...payload});
    const review=(id:number,revision:string,actor:Actor,choice="APPROVE")=>post(id,actor,{
      operation:choice,revision,reason:"Independent synthetic evidence review",password:actor.password});
    const execute=(id:number,revision:string,actor=first)=>post(id,actor,{operation:"EXECUTE",revision});
    async function resolve(id:number,payload:object) {
      const proposal=await propose(id,payload);
      if(!proposal.ok) return proposal;
      const revision=(await proposal.json()).id;
      for(const actor of [first,second]) {
        const vote=await review(id,revision,actor);
        if(!vote.ok) return vote;
      }
      return execute(id,revision);
    }
    return {first,second,one,two,post,latest,propose,review,execute,resolve};
  } finally {await db.end();}
}
