import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { BookingStatus } from "@prisma/client";
import { bookingGroups } from "../lib/booking-navigation";

import { parseChecklist, checklistItems } from "../lib/rental-checklist";
import {
  parseEvidence,
  readRentalSubmission,
  readEvidenceBody,
  validatePrivatePhotos,
} from "../lib/booking-evidence";
test("dashboard classification covers the schema and keeps unresolved custody/disputes active", () => {
  assert.deepEqual(Object.keys(bookingGroups).sort(), Object.values(BookingStatus).sort());
  for (const state of ["PENDING", "CONFIRMED", "HANDOFF_PENDING", "IN_USE", "RETURN_PENDING", "INSPECTION", "DISPUTED"] as const)
    assert.equal(bookingGroups[state], "active", `${state} must remain discoverable as active regardless of date`);
  for (const state of ["COMPLETED", "CANCELLED", "ADMIN_CLOSED"] as const)
    assert.equal(bookingGroups[state], "history");
});
const checklist = Object.fromEntries(
  Object.keys(checklistItems).map((key) => [key, "unknown"]),
);
test("checklist supports failures, uncertainty and not applicable, but requires all fields", () => {
  assert.ok(
    parseChecklist({
      ...checklist,
      matchesItem: "no",
      accessoriesChecked: "not_applicable",
    }),
  );
  for (const invalid of [
    null,
    [],
    {},
    { ...checklist, extra: "yes" },
    { ...checklist, functionTested: true },
    { ...checklist, visuallyInspected: "perfect" },
  ])
    assert.equal(parseChecklist(invalid), null);
});
test("evidence rejects external URLs, wrong text types and oversized notes; never infers consent", () => {
  assert.equal(parseEvidence({ checklist }).conditionConfirmed, false);
  assert.equal(parseEvidence({ checklist }).returnConfirmed, false);
  for (const invalid of [
    { photos: ["https://example.com/private.jpg"] },
    { conditionNotes: [] },
    { conditionNotes: "x".repeat(2001) },
    { serialNumber: "x".repeat(121) },
    { acceptable: "true" },
  ])
    assert.throws(() => parseEvidence({ checklist, ...invalid }));
});
test("still images are decoded and sanitized; forged image data and SVG are rejected", async () => {
  const source = await sharp({
    create: { width: 3, height: 2, channels: 3, background: "red" },
  })
    .png()
    .toBuffer();
  const appended = Buffer.concat([
    source,
    Buffer.from("<script>alert(1)</script>"),
  ]);
  const [photo] = await validatePrivatePhotos([
    new File([appended], "untrusted-name.html", { type: "image/png" }),
  ]);
  assert.equal(photo.mimeType, "image/png");
  assert.equal((await sharp(photo.data).metadata()).width, 3);
  assert.equal(
    Buffer.from(photo.data).includes(Buffer.from("<script>")),
    false,
  );
  await assert.rejects(
    validatePrivatePhotos([
      new File(["not an image"], "x.png", { type: "image/png" }),
    ]),
  );
  await assert.rejects(
    validatePrivatePhotos([
      new File([source], "x.jpg", { type: "image/jpeg" }),
    ]),
  );
  await assert.rejects(
    validatePrivatePhotos([
      new File(["<svg/>"], "x.svg", { type: "image/svg+xml" }),
    ]),
  );
});
test("submission limits are enforced even without Content-Length", async () => {
  const oversized = new Request("http://test/evidence", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ checklist, conditionNotes: "x".repeat(40000) }),
  });
  await assert.rejects(readRentalSubmission(oversized), /too large/);
  const invalid = new Request("http://test/evidence", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "[1]",
  });
  await assert.rejects(readRentalSubmission(invalid), /JSON object/);
});

test("only the dedicated multipart camera field identifies the primary photo", async () => {
  const form = new FormData();
  form.set("payload", JSON.stringify({ checklist, hasPreparationCameraPhoto: true }));
  const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: "blue" } })
    .png().toBuffer();
  const image = new File([new Uint8Array(png)], "detail.png", { type: "image/png" });
  form.append("photos", image);
  const read = () => readRentalSubmission(new Request("http://test/evidence", { method: "POST", body: form }));
  assert.equal((await read()).hasPreparationCameraPhoto, undefined);
  form.append("cameraPhoto", image);
  const capture = await read();
  assert.equal(capture.hasPreparationCameraPhoto, true);
  assert.equal(capture.photos.length, 2);
  form.append("cameraPhoto", image);
  await assert.rejects(read(), /valid evidence submission/);
});

test("return receipt uploads keep independent verification and validated camera bytes", async () => {
  const form = new FormData();
  const receipt = {meetupChallengeId:"69bc9127-1af2-499f-a063-193260aca142",physicalReceipt:true};
  form.set("payload",JSON.stringify(receipt));
  const read = () => readEvidenceBody(new Request("http://test/receipt",{method:"POST",body:form}));
  assert.equal((await read()).hasPreparationCameraPhoto,undefined);
  const png=await sharp({create:{width:3,height:4,channels:3,background:"green"}}).png().toBuffer();
  form.append("cameraPhoto",new File([new Uint8Array(png)],"return.png",{type:"image/png"}));
  const result=await read();
  assert.deepEqual(result.body,receipt);
  assert.ok(result.hasPreparationCameraPhoto);
  assert.equal(result.photos.length,1);
});

test("damage cost must be positive, bounded and precise to cents",async()=>{
  const read=(damageRequested:unknown)=>readRentalSubmission(new Request("http://test/inspection",{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({checklist,damageRequested}),
  }));
  for(const invalid of [0,"0","-1","1.239","10000000000","1e2","NaN"]) await assert.rejects(read(invalid),/positive damage/);
  assert.equal((await read("350.55")).damageRequested,"350.55");
});

test("many video references stay distinct from required camera evidence and other reports",async()=>{
  const ids=Array.from({length:125},()=>crypto.randomUUID());
  function request(clips:string[],payload:object={checklist}){
    const data=new FormData();
    data.set("payload",JSON.stringify(payload));
    for(const id of clips)data.append("videoId",id);
    return new Request("https://example.invalid",{method:"POST",body:data});
  }
  const parsed=await readRentalSubmission(request(ids));
  assert.deepEqual(parsed.videoIds,ids);
  assert.equal(parsed.hasPreparationCameraPhoto,undefined);
  assert.equal(parsed.photos.length,0);
  assert.equal(parsed.returnConfirmed,false);
  await assert.rejects(readRentalSubmission(request([ids[0],ids[0]])));
  await assert.rejects(readRentalSubmission(request(["../image.mp4"])));
  await assert.rejects(readRentalSubmission(request([],{checklist,videoIds:ids})));
  await assert.rejects(readEvidenceBody(request(ids)));
});
