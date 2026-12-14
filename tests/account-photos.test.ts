import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { photoKey, photoPermission } from "../lib/identity/account-photos";
import { photoSessionStep } from "../lib/identity/portrait-workspace";
import { maxPhotoBytes, readPhotoPair } from "../lib/identity/photo-check";

const step = "a".repeat(64);
const fields = { step, consent: "account-photos-v1", layout: "standard", card: "/9j/B//Z", selfie: "/9j/C//Z" };
const read = (data: unknown) => readPhotoPair(new Request("https://example.test/api/account/photo-onboarding", {
  method: "POST", body: typeof data === "string" ? data : JSON.stringify(data),
}), step);

test("photo permission is bound to the session, member and separate storage key", () => {
  const key = randomBytes(32);
  assert.equal(photoKey({ NODE_ENV: "development" }), null);
  assert.throws(() => photoKey({ NODE_ENV: "production", ACCOUNT_PHOTO_KEY: "invalid" }));
  assert.equal(photoPermission(step, null), undefined);
  const original = photoSessionStep(42, "first");
  const permission = photoPermission(original, key)!;
  assert.notEqual(permission.step, original);
  assert.notEqual(permission.step, photoPermission(photoSessionStep(42, "second"), key)?.step);
  assert.notEqual(permission.step, photoPermission(photoSessionStep(43, "first"), key)?.step);
  assert.notEqual(permission.step, photoPermission(original, randomBytes(32))?.step);
});

test("private endpoint accepts only the two bounded JPEG inputs and current consent", async () => {
  const valid = await read(fields);
  assert.equal(valid?.layout, "standard");
  assert.equal(valid?.card.toString("base64"), fields.card);
  assert.equal(valid?.selfie.toString("base64"), fields.selfie);
  for (const invalid of [
    { step }, { ...fields, consent: false }, { ...fields, step: step.slice(1) },
    { ...fields, userId: 12 }, { ...fields, image: "movement" }, { ...fields, layout: "unknown" },
    { ...fields, selfie: fields.card }, { ...fields, card: null }, { ...fields, card: fields.card + " " },
    { ...fields, selfie: "data:image/jpeg;base64," + fields.selfie }, { ...fields, card: "bm90LWpwZWc=" },
    JSON.stringify(fields).replace('{"step"', '{"step":"wrong","step"'),
    { ...fields, card: "/9j/" + "A".repeat(Math.ceil(maxPhotoBytes / 3) * 4) + "C//Z" },
    "X".repeat(6 * 1024 * 1024),
  ]) assert.equal(await read(invalid), null);
});
