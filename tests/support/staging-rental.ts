import { readMeetupActivity } from "../../lib/admin/read-meetup-activity";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { insufficientCredits } from "./staging-wallet";
import type { PrismaClient } from "@prisma/client";
import type { Client } from "pg";
import { historicalMeetupProof } from "./historical-meetup-proof";
import { withPreparationPhoto } from "./preparation-photo";
import { isSerializationConflict } from "../../lib/database-conflicts";
import { scoreHistory } from "../../lib/trust/policy";
import { requireActiveAccounts } from "../../lib/marketplace-permissions";
import { activateNewBooking } from "../../lib/meetup/enrollment";
import { approveRental, readWallet, recordGrant } from "../../lib/wallet/ledger";

// Disposable staging cluster only. Exercise the triggers as the restricted web
// role, without substituting these status fixtures for the real handoff tests.
export async function exerciseRentalBilling(db: PrismaClient, app: Client, fixture: Client) {
  const { id: admin } = await db.user.findFirstOrThrow({ where: { role: "ADMIN" } });
  const member = (name: string) => db.user.create({ data: {
    name, email: name + "@example.test", passwordHash: randomUUID(),
  } });
  const { id: ownerId } = await member("billing-owner");
  const { id: renterId } = await member("billing-renter");
  const token = randomUUID(), memberToken = randomUUID(), ownerToken = randomUUID();
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  const expiresAt = new Date(Date.now() + 3600_000);
  await db.authSession.createMany({ data: [
    { userId: admin, tokenHash: hash(token), expiresAt },
    { userId: ownerId, tokenHash: hash(ownerToken), expiresAt },
    { userId: renterId, tokenHash: hash(memberToken), expiresAt },
  ] });
  const { id: meetingStationId } = await db.mrtStation.findFirstOrThrow({ where: { operational: true } });
  const hour = 3_600_000;
  const pickupAt = new Date("2025-01-10T12:30Z");
  const request = async (
    title: string, price = "300.00", deposit: string | null = "500.05",
    beforeInsert?: () => Promise<void>, isolationLevel: "ReadCommitted" | "Serializable" = "ReadCommitted",
  ) => {
    const { id: listingId } = await db.listing.create({ data: {
      ownerId, title, description: "Temporary billing fixture", category: "Camping",
      price, deposit, condition: "Good", status: "ACTIVE",
      supportedStations: { create: [{ stationId: meetingStationId }] },
      media: { create: [{ kind: "PHOTO", url: "/fixture.jpg", mimeType: "image/jpeg" }] },
    } });
    return db.$transaction(async tx => {
      await requireActiveAccounts(tx, [ownerId, renterId]);
      await beforeInsert?.();
      const booking = await tx.booking.create({ data: {
        listingId, ownerId, renterId, meetingStationId, status: "PENDING",
        startAt: pickupAt, endAt: new Date(+pickupAt + 24 * hour),
        dailyPrice: price, totalPrice: price, deposit,
      } });
      await activateNewBooking(tx, booking);
      return booking.id;
    }, { isolationLevel });
  };
  const billing = async (id: number) => {
    const [row] = await db.$queryRaw<{
      accepted: boolean; held: boolean; disputed: boolean; billed: boolean; approved: boolean;
    }[]>`SELECT accepted, held, disputed, completed_at IS NOT NULL AS billed, approved_at IS NOT NULL AS approved
          FROM manual_panel.rental_state WHERE booking_id = ${id}`;
    return row;
  };
  const initial = { accepted: false, held: true, disputed: false, billed: false, approved: false };
  const approve = (id: number) => approveRental(db, token, admin, id);
  const rewards = (id: number) => db.$queryRaw<{ user_id: number; points: number }[]>`
    SELECT user_id, points FROM manual_panel.trust_event
    WHERE booking_id=${id} AND stage='COMPLETE' ORDER BY user_id`;
  const balance = async (available: string, held: string, movements: number) => {
    const wallet = await readWallet(db, renterId, false);
    assert.equal(wallet.available, available);
    assert.equal(wallet.held ?? "0.00", held);
    assert.equal(wallet.entries.length, movements);
  };
  const grant = { userId: renterId, amount: "800.05", reason: "Deposit and rental estimate", requestId: randomUUID() };
  assert.equal((await recordGrant(db, token, admin, grant))?.outcome, "created");
  await balance("800.05", "0.00", 1);

  // Race different listings so their row locks cannot prevent a double spend.
  // Both transactions have started before either attempts to reserve funds.
  const competingRequests = async (isolation: "ReadCommitted" | "Serializable") => {
    const ready = Promise.withResolvers<void>();
    let waiting = 0;
    const synchronize = () => {
      if (++waiting === 2) ready.resolve();
      return ready.promise;
    };
    const attempts = await Promise.allSettled(["First tent", "Second tent"].map(title =>
      request(title, "300.00", "500.05", synchronize, isolation)));
    const success = attempts.find(result => result.status === "fulfilled");
    const failure = attempts.find(result => result.status === "rejected");
    assert.ok(success && failure);
    if (isolation === "ReadCommitted") insufficientCredits(failure.reason);
    else assert.ok(isSerializationConflict(failure.reason));
    return success.value;
  };
  const accepted = await competingRequests("ReadCommitted");
  assert.deepEqual(await db.booking.findMany({ where: { renterId }, select: { id: true, status: true } }),
    [{ id: accepted, status: "PENDING" }]);
  assert.equal((await db.meetupSession.findUniqueOrThrow({ where: { bookingId: accepted } })).bookingVersion, 0);
  assert.deepEqual(await billing(accepted), initial);
  await balance("300.00", "500.05", 2);
  assert.equal(await approveRental(db, memberToken, renterId, accepted), undefined);
  assert.equal(await approveRental(db, memberToken, admin, accepted), undefined);
  assert.equal(await approveRental(db, randomUUID(), admin, accepted), undefined);
  assert.equal((await approve(accepted))?.outcome, "unavailable");
  assert.equal((await approve(2147483647))?.outcome, "unavailable");

  await db.booking.update({ where: { id: accepted }, data: { status: "CONFIRMED" } });
  const held = { ...initial, accepted: true };
  assert.deepEqual(await billing(accepted), held);
  await balance("300.00", "500.05", 2);
  assert.equal((await approve(accepted))?.outcome, "unavailable");
  assert.equal((await recordGrant(db, token, admin, grant))?.available, "300.00");

  // Retrying a cancellation must not release the same deposit twice.
  const cancel = () => db.booking.updateMany({
    where: { id: accepted, status: "CONFIRMED" },
    data: { status: "CANCELLED", cancelledBy: renterId, cancelledAt: new Date() },
  });
  assert.deepEqual((await Promise.all([cancel(), cancel()])).map(x => x.count).sort(), [0, 1]);
  await balance("800.05", "0.00", 3);
  assert.deepEqual(await billing(accepted), { ...held, held: false });
  assert.equal((await approve(accepted))?.outcome, "unavailable");

  // Use the same synthetic check-ins, challenges and receipt events as the
  // custody tests, under the staging application login. Leave a gap between
  // receipt and inspection so charging for inspection time would fail the test.
  // pg serializes dates in local time for timestamp-without-zone columns.
  // Match the UTC wall clock Prisma writes, including on Macs in Taipei.
  const pgClock = (instant: Date) => new Date(instant.toISOString().slice(0, -1));
  async function attachClip(bid:number,step:string,owner:boolean){
    const clip=randomUUID(), key=owner?ownerToken:memberToken, uid=owner?ownerId:renterId;
    const [draft]=await db.$queryRaw<{ok:boolean}[]>`SELECT manual_panel.stage_video(${key},${uid}::int,${bid}::int,${step},${clip}::uuid) ok`;
    assert.equal(draft.ok,true,step);
    const [saved]=await db.$queryRaw<{ok:boolean}[]>`SELECT manual_panel.attach_videos(${key},${uid}::int,${bid}::int,${step},${[clip]}::uuid[]) ok`;
    assert.equal(saved.ok,true,step);
    return clip;
  }
  const inspectRental = async (
    bookingId: number, elapsed: number, acceptable: boolean, location: "LOCATION" | "TEST_LOCATION" = "LOCATION",
    beforeReturn?: () => Promise<void>,
  ) => {
    const receipt = elapsed < 0;
    const receivedAt = receipt ? new Date(Date.now()+elapsed) : new Date(+pickupAt + elapsed);
    const where = { id: bookingId };
    // The required preparation photo only. No optional photos at either handoff.
    const image = withPreparationPhoto({}).get("cameraPhoto");
    assert.ok(image instanceof Blob);
    await db.bookingEvidencePhoto.create({ data: {
      bookingId, uploaderId: ownerId, stage: "HANDOFF_OWNER", preparationRole: "CAMERA",
      mimeType: "image/png", data: new Uint8Array(await image.arrayBuffer()),
    } });
    await db.handoff.create({ data: {
      bookingId, timestamp: new Date(+pickupAt - 60000), performedBy: ownerId, ownerConditionConfirmed: true,
    } });
    await db.booking.update({ where, data: { status: "HANDOFF_PENDING" } });
    await attachClip(bookingId,"HANDOFF_BORROWER",false);
    await historicalMeetupProof(app, bookingId, ownerId, renterId, "PICKUP", pgClock(pickupAt), location);
    await db.handoff.update({ where: { bookingId }, data: {
      confirmedBy: renterId, conditionConfirmed: true, confirmedAt: pickupAt,
    } });
    await db.booking.update({ where, data: { status: "IN_USE" } });
    await attachClip(bookingId,"RETURN_BORROWER",false);
    await beforeReturn?.();
    await db.return.create({ data: {
      bookingId, timestamp: new Date(+receivedAt - 60000), initiatedBy: renterId, returnConfirmed: true,
    } });
    await db.booking.update({ where, data: { status: "RETURN_PENDING" } });
    await attachClip(bookingId,"RECEIPT_OWNER",true);
    await historicalMeetupProof(app, bookingId, ownerId, renterId, "RETURN", pgClock(receivedAt), location);
    if (receipt) {
      const photo=await db.bookingEvidencePhoto.create({data:{
        bookingId,uploaderId:ownerId,stage:"INSPECTION_OWNER",mimeType:"image/png",data:new Uint8Array(await image.arrayBuffer())
      }});
      const save = async (actor:number,ids:string[]) => (await app.query(
        "SELECT manual_panel.return_photos($1,$2,$3) ok",[bookingId,actor,ids])).rows[0].ok;
      assert.equal(await save(ownerId,[]),false);
      assert.equal(await save(renterId,[photo.id]),false);
      const result = await db.$transaction(async tx=>{
        await tx.$queryRaw`SELECT set_config('lendya.handoff_tests','on',true) FROM pg_advisory_xact_lock_shared(73491,2)`;
        const [saved] = await tx.$queryRaw<{ok:boolean}[]>`SELECT manual_panel.return_photos(
          ${bookingId}::int,${ownerId}::int,${[photo.id]}::text[]) AS ok`;
        return saved;
      });
      assert.equal(result.ok,true);
    }
    await db.booking.update({ where, data: { status: "INSPECTION" } });
    if (!receipt) {
      const activity = await db.$transaction(tx=>readMeetupActivity(tx,bookingId,admin,token));
      assert.ok(activity?.enrolled);
      for (const phase of activity.stages) {
        assert.deepEqual(phase.periods[0].rows.map(r=>r.order),
          location==="TEST_LOCATION" ? [null,null] : ["Same time","Same time"]);
        assert.ok(phase.timeline.some(e=>e.label==="Physical receipt confirmed"));
        assert.ok(phase.timeline.some(e=>e.label==="Video evidence submitted"));
        assert.equal(phase.timeline.filter(e=>e.check).length,2);
      }
      assert.doesNotMatch(JSON.stringify(activity),/requestHash|requestKey|challengeId|policyVersion|accuracyMeters|distanceBand|latitude|longitude|tokenHash/);
      assert.equal(await readMeetupActivity(db,bookingId,renterId,memberToken),null);
      assert.equal((await app.query("SELECT * FROM manual_panel.meetup_activity($1,$2,$3)",[memberToken,admin,bookingId])).rowCount,0);
    }
    if (receipt) return;
    const [proof] = await db.$queryRaw<unknown[]>`SELECT "pickupAt", "receivedAt", ambiguous, "pickupProvenance", "receiptProvenance"
      FROM "RentalCustody" WHERE "bookingId" = ${bookingId}`;
    assert.deepEqual(proof, { pickupAt, receivedAt, ambiguous: false, pickupProvenance: location, receiptProvenance: location });
    assert.equal((await approve(bookingId))?.outcome, "unavailable");
    assert.deepEqual(await rewards(bookingId), []);
    await attachClip(bookingId,"INSPECTION_OWNER",true);
    const inspectedAt = new Date(+receivedAt + 3 * hour);
    await db.$transaction(async tx => {
      await tx.return.update({ where: { bookingId }, data: {
        inspectedAt, inspectedBy: ownerId, inspectionAccepted: acceptable,
        ...(acceptable ? { confirmedAt: inspectedAt, confirmedBy: ownerId, conditionConfirmed: true } : {}),
      } });
      if (acceptable) await tx.booking.update({ where, data: { status: "COMPLETED" } });
    });
  };

  // The API uses SERIALIZABLE. Both snapshots predate either hold, so the
  // stale writer must fail instead of committing against the old balance.
  const pending = await competingRequests("Serializable");
  await balance("300.00", "500.05", 4);
  // A negative inspection and an open case must both leave the funds protected.
  await db.booking.update({ where: { id: pending }, data: { status: "CONFIRMED" } });
  await inspectRental(pending, 24 * hour, false);
  assert.equal((await approve(pending))?.outcome, "unavailable");
  assert.deepEqual(await rewards(pending), []);
  await balance("300.00", "500.05", 4);
  assert.deepEqual(await billing(pending), held);
  await db.$transaction([
    db.dispute.create({ data: {
      bookingId: pending, openedBy: ownerId, reason: "Damage", description: "Synthetic inspection issue",
    } }),
    db.booking.update({ where: { id: pending }, data: { status: "DISPUTED" } }),
  ]);
  assert.equal((await approve(pending))?.outcome, "unavailable");
  assert.deepEqual(await rewards(pending), []);
  await balance("300.00", "500.05", 4);
  assert.deepEqual(await billing(pending), { ...held, disputed: true });
  assert.equal((await readWallet(db, ownerId, false)).entries.length, 0);

  // Keep the first dispute open. A second booking may only release its own
  // deposit. A 24-hour quote turns into a 74-hour bill from the two receipts.
  const grantMore = async (amount: string) => {
    assert.equal((await recordGrant(db, token, admin, {
      ...grant, requestId: randomUUID(), reason: "Rental funding", amount,
    }))?.outcome, "created");
  };
  await grantMore("500.05");
  const completed = await request("Longer than scheduled");
  await db.booking.update({ where: { id: completed }, data: { status: "CONFIRMED" } });
  await balance("300.00", "1000.10", 6);
  await inspectRental(completed, 74 * hour, true, "TEST_LOCATION");
  assert.deepEqual(await rewards(completed), []);
  const invoice = (id: number) => db.$queryRaw<unknown[]>`
    SELECT days, extra_hours::int AS hours, fee::text, quoted_fee::text AS quote
    FROM manual_panel.rental_state WHERE booking_id=${id} AND clean AND completed_at IS NOT NULL`;
  assert.deepEqual(await invoice(completed), [{ days: 3, hours: 2, fee: "925.00", quote: "300.00" }]);
  const queued = { ...held, billed: true };
  assert.deepEqual(await billing(completed), queued);
  assert.equal((await approve(completed))?.outcome, "insufficient");
  assert.deepEqual(await rewards(completed), []);
  await balance("300.00", "1000.10", 6);
  await grantMore("124.94");
  assert.equal((await approve(completed))?.outcome, "insufficient");
  assert.deepEqual(await rewards(completed), []);
  await balance("424.94", "1000.10", 7);
  await grantMore("0.01");
  assert.equal(await approveRental(db, memberToken, renterId, completed), undefined);
  assert.deepEqual(await billing(completed), queued);
  await balance("424.95", "1000.10", 8);
  const audit = () => db.adminAuditLog.findMany({ where: {
    action: "SIMULATED_RENTAL_APPROVED", targetType: "BOOKING", targetId: completed,
  } });
  assert.deepEqual(await audit(), []);
  assert.deepEqual(await rewards(completed), []);
  const approvals = await Promise.all([approve(completed), approve(completed)]);
  assert.deepEqual(approvals.map(x => x?.outcome).sort(), ["created", "replayed"]);
  assert.deepEqual(approvals.map(x => x?.fee), ["925.00", "925.00"]);
  assert.deepEqual(await billing(completed), { ...queued, approved: true, held: false });
  const awarded = await rewards(completed);
  assert.deepEqual(awarded, [{ user_id: ownerId, points: 2 }, { user_id: renterId, points: 2 }]);
  for (const memberId of [ownerId, renterId]) {
    const deltas = awarded.filter(e => e.user_id === memberId).map(e => e.points);
    assert.equal(scoreHistory(null, deltas).score, 82);
  }
  assert.equal((await approve(completed))?.outcome, "replayed");
  assert.deepEqual(await rewards(completed), awarded);
  assert.deepEqual(await rewards(pending), []);
  assert.deepEqual(await billing(pending), { ...held, disputed: true });
  await balance("0.00", "500.05", 10);
  const movements = (await readWallet(db, renterId, false)).entries
    .filter(e => e.kind !== "GRANT" && e.bookingId === completed)
    .map(e => [e.kind, e.amount]).sort();
  assert.deepEqual(movements, [
    ["DEPOSIT_HOLD", "-500.05"], ["DEPOSIT_RELEASE", "500.05"], ["RENTAL_FEE", "-925.00"],
  ]);
  const owner = await readWallet(db, ownerId, false);
  assert.equal(owner.available, "925.00");
  assert.deepEqual(owner.entries.map(e => [e.kind, e.amount]), [["OWNER_PAYOUT", "925.00"]]);
  const records = await audit();
  assert.equal(records.length, 1);
  assert.equal(records[0].adminId, admin);
  assert.deepEqual(records[0].previousState, { billing: "PENDING_APPROVAL", available: "424.95" });
  assert.deepEqual(records[0].newState, {
    billing: "PAID", available: "0.00", amount: "925.00", depositReleased: "500.05",
    renterId, ownerId, days: 3, extraHours: 2,
  });

  // One millisecond into the next hour rounds time up. Round the total to
  // cents once, since rounding each hourly component would give 108.34.
  await grantMore("100.00");
  const rounded = await request("Hourly rounding", "100.00", null);
  await db.booking.update({ where: { id: rounded }, data: { status: "CONFIRMED" } });
  await inspectRental(rounded, 25 * hour + 1, true);
  assert.deepEqual(await invoice(rounded), [{ days: 1, hours: 2, fee: "108.33", quote: "100.00" }]);
  assert.equal((await approve(rounded))?.outcome, "insufficient");
  await balance("100.00", "500.05", 11);

  await grantMore("10000.00");
  const damageRental = async (elapsed:number) => {
    const id = await request("Return review "+randomUUID(),"0.01","200.00");
    await db.booking.update({where:{id},data:{status:"CONFIRMED"}});
    await inspectRental(id,elapsed,false);
    return id;
  };
  const expired=await damageRental(-25*hour);
  assert.equal((await approve(expired))?.outcome,"created");
  assert.equal((await db.return.findUniqueOrThrow({where:{bookingId:expired}})).inspectedAt,null);
  const mode = async (on:boolean) => {
    const {rows}=await app.query("SELECT enabled FROM manual_panel.change_location_mode($1,$2,(SELECT revision FROM manual_panel.location_event ORDER BY id DESC LIMIT 1),$3)",[token,admin,on]);
    assert.equal(rows[0].enabled,on);

  };
  await mode(true);
  const fast=await damageRental(-61000);
  assert.equal((await approve(fast))?.outcome,"created");
  for (const [finding,cost,award,conduct,points] of [
    ["REPAIR",40,40,"SIGNIFICANT",8],["LOSS",350,200,"ACCIDENT",0],["INSUFFICIENT",0,0,"NONE",0],
    ["EXISTING",0,0,"FALSE_CLAIM",15]
  ] as const) {
    const id=await damageRental(-10000);
    assert.equal((await approve(id))?.outcome,"unavailable");
    const dispute=await db.$transaction(async tx=>{
      await tx.return.update({where:{bookingId:id},data:{
        inspectedAt:new Date(),inspectedBy:ownerId,inspectionAccepted:false,inspectionChecklist:{sample:true}
      }});
      const d=await tx.dispute.create({data:{bookingId:id,openedBy:ownerId,reason:"Return damage",description:"Synthetic test"}});
      await tx.booking.update({where:{id},data:{status:"DISPUTED"}});
      const [row]=await tx.$queryRaw<{ok:boolean}[]>`SELECT manual_panel.open_damage(${d.id}::int,350) ok`;
      assert.ok(row.ok);
      return d.id;
    });
    const responseClip=await attachClip(id,"DAMAGE_RESPONSE",false);
    const adminClips=await app.query("SELECT * FROM manual_panel.video_list($1,$2,$3,$4)",[token,admin,id,dispute]);
    assert.ok(adminClips.rows.some(row=>row.id===responseClip));
    assert.equal((await app.query("SELECT * FROM manual_panel.video_list($1,$2,$3,$4)",[token,admin,id,dispute+1])).rowCount,0);
    const timing=(await app.query(`SELECT fast,EXTRACT(EPOCH FROM respond_by-delivered_at)::int AS response,
      EXTRACT(EPOCH FROM review_by-respond_by)::int AS review FROM manual_panel.damage_status WHERE booking_id=$1`,[id])).rows[0];
    assert.deepEqual(timing,finding==="REPAIR"?{fast:true,response:120,review:60}:{fast:false,response:172800,review:172800});
    if(finding==="REPAIR") await mode(false);
    const revision=async()=> (await app.query("SELECT revision FROM manual_panel.dispute_review WHERE dispute_id=$1",[dispute])).rows[0].revision;
    const initial=await revision();
    const decide=async (rev:string, amount:number,secret=token,actor=admin) => (await app.query(
      "SELECT manual_panel.decide_damage($1,$2,$3,$4,$5,$6,$7,$8,'Checked evidence',true) result",
      [secret,actor,dispute,rev,finding,amount,conduct,conduct==="SIGNIFICANT"])).rows[0].result;
    assert.equal(await decide(initial,cost),"conflict");
    assert.equal((await app.query("SELECT manual_panel.decide_dispute($1,$2,$3,$4,'DISMISS',null,0,'Bypass') result",
      [token,admin,dispute,initial])).rows[0].result,"unavailable");
    const reply=async (actor:number) => (await app.query(
      "SELECT manual_panel.reply_damage($1,$2,$3,'COUNTER',20,'See pickup') ok",[memberToken,actor,id])).rows[0].ok;
    assert.equal(await reply(ownerId),false);
    if (finding==="INSUFFICIENT") {
      // Owner access to the disposable cluster only. Runtime cannot backdate a deadline.
      await assert.rejects(app.query("UPDATE manual_panel.damage_claim SET respond_by=now() WHERE booking_id=$1",[id]));
      await fixture.query("UPDATE manual_panel.damage_claim SET respond_by=now()-interval '49 hours' WHERE booking_id=$1",[id]);
      assert.equal(await reply(renterId),false);
      assert.equal((await approve(id))?.outcome,"unavailable");
    } else {
      assert.equal(await reply(renterId),true);
      assert.equal(await reply(renterId),false);
      assert.equal(await decide(initial,cost),"conflict");
    }
    const rev=await revision();
    assert.equal(await decide(rev,cost,memberToken,renterId),"denied");
    assert.notEqual(await decide(rev,351),"created");
    assert.equal(await decide(rev,cost),"created");
    assert.equal(await decide(rev,cost),"conflict");
    const account=async(member:number)=>Math.round(Number((await readWallet(db,member,false)).available)*100);
    const before=await account(renterId),income=await account(ownerId);
    const row=(await app.query("SELECT fee,held,damage FROM manual_panel.rental_state WHERE booking_id=$1",[id])).rows[0];
    assert.equal(row.held,true);
    assert.equal(Number(row.damage),award);
    const fees=Math.round(Number(row.fee)*100);
    const approvals=await Promise.all([approve(id),approve(id)]);
    assert.deepEqual(approvals.map(a=>a?.outcome).sort(),["created","replayed"]);
    assert.equal(await account(renterId),before+20000-award*100-fees);
    assert.equal(await account(ownerId),income+award*100+fees);
    const events=(await app.query("SELECT user_id,points FROM manual_panel.trust_event WHERE booking_id=$1",[id])).rows;
    assert.deepEqual(events,points?[{user_id:conduct==="FALSE_CLAIM"?ownerId:renterId,points:-points}]:[]);
  }

  // Two independent, explicit owner reports. Only an unrelated reviewer can pause borrowing.
  const reportAction = async (key:string, user:number, source:string, ref:number, version:number, verb:string, confirmed=true) =>
    (await app.query("SELECT manual_panel.report_action($1,$2,$3,$4,$5,$6,$7,$8) result",
      [key,user,source,ref,version,verb,"Private fixture statement",confirmed])).rows[0].result;
  const reports = async (key:string,user:number,source:string) =>
    (await app.query("SELECT manual_panel.report_list($1,$2,'ALL',$3,0) item",[key,user,source])).rows.map(row=>row.item);
  const submit = (verb:string,subject=renterId) => reportAction(ownerToken,ownerId,"MEMBER",subject,0,verb);
  assert.equal(await submit("SAFETY",ownerId),"denied");
  assert.equal(await submit("SAFETY"),"created");
  assert.equal(await submit("SAFETY"),"duplicate");
  assert.equal(await submit("SCAM"),"created");
  const cases=await reports(token,admin,"MEMBER");
  assert.equal(cases[0].priority,1);
  assert.equal(cases[0].category,"SAFETY");
  assert.equal((await reports(memberToken,renterId,"MEMBER")).length,0);
  assert.equal((await reports(ownerToken,ownerId,"MEMBER"))[0].statement,undefined);
  assert.equal((await reports(token,renterId,"MEMBER")).length,0);
  const warnings=async(key:string,actor:number)=>(await app.query("SELECT manual_panel.my_warnings($1,$2) item",[key,actor])).rows;
  for(const row of cases){
    const step=(version:number,verb:string,confirm=true)=>reportAction(token,admin,"MEMBER",row.ref,version,verb,confirm);
    assert.equal(await reportAction(ownerToken,ownerId,"MEMBER",row.ref,0,"DISMISS"),"denied");
    assert.equal(await step(0,"FABRICATION"),"conflict");
    assert.equal(await step(0,"REVIEW"),"created");
    assert.equal(await step(0,"UPHOLD"),"conflict");
    assert.equal(await step(1,"DISMISS"),"created");
    assert.equal((await warnings(ownerToken,ownerId)).length,cases.indexOf(row));
    assert.equal(await step(2,"FABRICATION",false),"conflict");
    assert.equal(await step(2,"FABRICATION"),"created");
    assert.equal(await step(3,"FABRICATION"),"conflict");
  }
  assert.equal((await warnings(ownerToken,ownerId)).length,2);
  assert.equal((await reports(token,admin,"MEMBER"))[0].strikes,2);
  const repeat = (key:string,actor:number)=>app.query("SELECT manual_panel.report_list($1,$2,'REPEATED','ALL',0) item",[key,actor]);
  assert.equal((await repeat(token,admin)).rowCount,1);
  assert.equal((await repeat(ownerToken,ownerId)).rowCount,0);
  const oldListing = await db.listing.findFirstOrThrow({where:{ownerId}});
  const listingCase=await db.listingReport.create({data:{listingId:oldListing.id,reporterId:renterId,reason:"Safety concern"}});
  const listingRow=(await reports(token,admin,"LISTING")).find(row=>row.ref===listingCase.id);
  assert.equal(listingRow.priority,1);
  assert.equal(await reportAction(token,admin,"LISTING",listingCase.id,0,"STANDARD"),"invalid");
  assert.equal((await reports(ownerToken,ownerId,"LISTING")).length,0);
  const meetingRows=await reports(token,admin,"MEETUP");
  assert.ok(meetingRows.some(row=>row.priority===1));
  const unassigned=meetingRows.find(row=>!row.assigned);
  assert.ok(unassigned && !unassigned.scoped && !unassigned.history);
  assert.equal(await reportAction(token,admin,"MEETUP",unassigned.ref,0,"URGENT"),"denied");
  assert.ok((await reports(token,admin,"CHAT")).length>0);
  // Change the fixture grant via the disposable cluster owner, then query as the web role.
  await fixture.query('UPDATE "ChatReviewer" SET enabled=false WHERE "userId"=$1',[admin]);
  try {
    assert.equal((await reports(token,admin,"MEETUP")).length,0);
    assert.equal((await reports(token,admin,"CHAT")).length,0);
  } finally { await fixture.query('UPDATE "ChatReviewer" SET enabled=true WHERE "userId"=$1',[admin]); }
  assert.equal(await submit("HARASSMENT"),"created");
  const openCase=(await reports(token,admin,"MEMBER"))[0].ref;
  assert.equal(await reportAction(token,admin,"MEMBER",openCase,0,"URGENT"),"created");
  assert.equal(await reportAction(token,admin,"MEMBER",openCase,1,"REVIEW"),"created");
  assert.equal(await reportAction(token,admin,"MEMBER",openCase,2,"UPHOLD"),"created");
  assert.equal((await warnings(memberToken,renterId)).length,1);
  await assert.rejects(app.query("SELECT * FROM manual_panel.report_warning"));
  const action = async (id:number, revision:number, verb:string, key=token, actor=admin, confirmed=true) =>
    (await app.query("SELECT manual_panel.theft_action($1,$2,$3,$4,$5,$6,$7,$8) result",
      [key,actor,id,revision,verb,"Private statement by "+actor,verb==="REPORT"?"Contact attempts":"",confirmed])).rows[0].result;
  const feed = async (id:number,key=token,actor=admin) =>
    (await app.query("SELECT manual_panel.theft_feed($1,$2,$3) item",[key,actor,id])).rows[0]?.item;
  const paused = async () => (await app.query("SELECT manual_panel.borrowing_paused($1) paused",[renterId])).rows[0].paused;
  const item = async () => request("Report test "+randomUUID(),"0.01","1.00");
  const accept = (id:number) => db.booking.update({where:{id},data:{status:"CONFIRMED"}});
  const first = await item(), second = await item();
  await accept(first);
  await accept(second);
  {
    const step="HANDOFF_OWNER", a=randomUUID(), b=randomUUID(), stale=randomUUID();
    const stage=async(clip:string,key=ownerToken,user=ownerId)=>(await app.query(
      "SELECT manual_panel.stage_video($1,$2,$3,$4,$5) ok",[key,user,first,step,clip])).rows[0].ok;
    const attach=async(ids:string[],booking=first,phase=step)=>(await app.query(
      "SELECT manual_panel.attach_videos($1,$2,$3,$4,$5) ok",[ownerToken,ownerId,booking,phase,ids])).rows[0].ok;
    const list=async(key:string,user:number,dispute=0)=>(await app.query(
      "SELECT * FROM manual_panel.video_list($1,$2,$3,$4)",[key,user,first,dispute])).rows;
    await assert.rejects(app.query("SELECT * FROM manual_panel.handoff_video"));
    assert.equal(await stage(a,memberToken,renterId),false);
    assert.equal(await stage(a,memberToken,ownerId),false);
    for(const id of [a,b,stale]) assert.equal(await stage(id),true);
    assert.equal(await attach([a],second),false);
    assert.equal(await attach([a],first,"RETURN_BORROWER"),false);
    assert.equal(await attach([a,b,randomUUID()]),false);
    assert.deepEqual(await list(ownerToken,ownerId),[]);
    await app.query("BEGIN");
    assert.equal(await attach([a,b]),true);
    await app.query("ROLLBACK");
    assert.deepEqual(await list(memberToken,renterId),[]);
    assert.equal(await attach([a,b]),true);
    assert.equal(await attach([a]),false);
    assert.deepEqual((await list(memberToken,renterId)).map(row=>row.id).sort(),[a,b].sort());
    assert.deepEqual(await list(token,admin),[]);
    assert.deepEqual(await list(token,admin,999999),[]);
    assert.deepEqual(await list(memberToken,ownerId),[]);
    await fixture.query("UPDATE manual_panel.handoff_video SET created_at=now()-interval '25 hours' WHERE booking_id=$1",[first]);
    assert.equal(await attach([stale]),false);
    assert.deepEqual((await app.query("SELECT manual_panel.expire_videos() id")).rows,[{id:stale}]);
    assert.equal((await list(ownerToken,ownerId)).length,2);
  }
  const report = (id:number) => action(id,0,"REPORT",ownerToken,ownerId);
  assert.equal(await report(first),"conflict");
  await assert.rejects(app.query("SELECT * FROM manual_panel.theft_event"));
  await inspectRental(first,-10000,false,"LOCATION",async()=>{
    assert.equal(await action(first,0,"REPORT",memberToken,renterId),"denied");
    assert.equal(await action(first,0,"REPORT",ownerToken,ownerId,false),"invalid");
    const evidence = (data:string) => app.query("SELECT manual_panel.submit_theft($1,$2,$3,0,'REPORT','private text','private contact',true,$4::jsonb) result",
      [ownerToken,ownerId,first,JSON.stringify([{mime:"image/png",data}])]);
    await assert.rejects(evidence(""));
    assert.equal(await feed(first),undefined);
    assert.equal((await evidence("YWJj")).rows[0].result,"created");
    const pid=(await feed(first)).events[0].photos[0];
    const photo=async(key:string,user:number)=>(await app.query("SELECT * FROM manual_panel.open_report_photo($1,$2,$3)",[key,user,pid])).rowCount;
    assert.equal(await photo(ownerToken,ownerId),1);
    assert.equal(await photo(token,admin),1);
    assert.equal(await photo(memberToken,renterId),0);
    await assert.rejects(app.query("SELECT * FROM manual_panel.report_photo"));
    const document=async(key:string,user:number)=>(await app.query("SELECT manual_panel.investigation_record($1,$2,$3) record",[key,user,first])).rows[0].record;
    assert.equal(await document(memberToken,renterId),null);
    assert.equal((await document(ownerToken,ownerId)).booking,first);
    assert.doesNotMatch(JSON.stringify(await document(token,admin)),/private|@example|YWJj/);
    assert.equal((await reports(ownerToken,ownerId,"THEFT"))[0].ref,first);
    assert.equal(await report(first),"conflict");
    assert.equal(await feed(first,memberToken,renterId),undefined);
    assert.equal(await action(first,1,"PAUSE"),"conflict");
    assert.equal(await action(first,1,"REVIEW",ownerToken,ownerId),"denied");
    assert.equal(await action(first,1,"REVIEW",memberToken,admin),"denied");
    assert.equal(await action(first,1,"REVIEW"),"created");
    assert.equal(await paused(),false);
    const pendingId = await item();
    assert.equal(await action(first,2,"PAUSE",token,admin,false),"invalid");
    assert.equal(await action(first,2,"PAUSE"),"created");
    assert.equal(await paused(),true);
    await assert.rejects(item(),/Borrowing unavailable/);
    await assert.rejects(accept(pendingId),/Borrowing unavailable/);
    assert.deepEqual(await billing(pendingId),initial);
    assert.equal(await action(first,3,"RESPOND",memberToken,renterId),"created");
    assert.equal(await action(first,3,"LIFT"),"conflict");
    assert.equal((await feed(first,memberToken,renterId)).events.length,1);
    assert.equal((await feed(first,ownerToken,ownerId)).events.length,1);
    assert.equal((await feed(first)).events.length,4);
    assert.equal((await feed(0)).events.length,0);
    assert.equal((await feed(0)).latest.action,"RESPOND");
    assert.equal(await action(first,4,"LIFT"),"created");
    await accept(pendingId);
    assert.equal(await action(first,5,"PAUSE"),"created");
    await inspectRental(second,-10000,false,"LOCATION",async()=>{
      assert.equal(await report(second),"created");
      assert.equal(await action(second,1,"REVIEW"),"created");
      assert.equal(await action(second,2,"PAUSE"),"created");
      assert.equal(await action(second,3,"DISMISS"),"created");
      assert.equal(await paused(),true);
    });
    assert.equal(await paused(),true);
  });
  assert.equal(await paused(),false);
  assert.equal((await feed(first)).received,true);
  assert.equal(await action(first,6,"RESOLVE"),"created");
  assert.equal(await action(first,7,"PAUSE"),"conflict");
  assert.equal(await db.adminAuditLog.count({where:{targetId:first,action:"THEFT_REPORT_PAUSE"}}),2);
  await item();
  await db.authSession.deleteMany({ where: { tokenHash: { in: [hash(token), hash(memberToken),hash(ownerToken)] } } });
  assert.equal(await approve(pending), undefined);
}
