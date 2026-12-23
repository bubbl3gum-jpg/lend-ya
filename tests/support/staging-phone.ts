import assert from "node:assert/strict";
import { createDecipheriv, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import type { Client } from "pg";
import type { PrismaClient } from "@prisma/client";
import { registrationStart, storeRegistrationPhone } from "../../lib/identity/registration-phone";

// Run only inside the synthetic staging cluster. The owner connection here
// verifies a round trip. The app has no phone retrieval endpoint or DB access.
export async function exerciseRegistrationPhone(runtime: PrismaClient, owner: Client) {
  const phone = "+12025550142";
  const account = { name: "Test", email: "phone@example.test", passwordHash: randomUUID() };
  const create = () => runtime.$transaction(async tx => {
    const createdAt = await registrationStart(tx);
    const user = await tx.user.create({ data: { ...account, createdAt } });
    assert.equal(user.createdAt.getTime(), createdAt.getTime());
    await storeRegistrationPhone(tx, user.id, phone);
    return user;
  });
  const root = randomBytes(32);
  const original = process.env.RECOVERY_EMAIL_ENCRYPTION_KEY;
  try {
    delete process.env.RECOVERY_EMAIL_ENCRYPTION_KEY;
    await assert.rejects(create(), /Private contact storage unavailable/);
    assert.equal(await runtime.user.count({ where: { email: account.email } }), 0);
    process.env.RECOVERY_EMAIL_ENCRYPTION_KEY = root.toString("base64");
    const oldUser = await runtime.user.findUniqueOrThrow({ where: { email: "person@example.test" } });
    await assert.rejects(runtime.$transaction(tx => storeRegistrationPhone(tx, oldUser.id, phone)), /42501/);
    const user = await create();
    assert.ok(!JSON.stringify(user).includes(phone));
    const { rows } = await owner.query("SELECT encrypted_phone, version FROM manual_panel.registration_phone WHERE user_id=$1", [user.id]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].version, 1);
    const payload: Buffer = rows[0].encrypted_phone;
    assert.ok(!payload.includes(phone));
    const key = Buffer.from(hkdfSync("sha256", root, "hustlen-staging", "registration-phone:v1", 32));
    const open = (id: number) => {
      const cipher = createDecipheriv("aes-256-gcm", key, payload.subarray(0, 12));
      cipher.setAAD(Buffer.from(`registration-phone:v1:${id}`));
      cipher.setAuthTag(payload.subarray(12, 28));
      return Buffer.concat([cipher.update(payload.subarray(28)), cipher.final()]).toString("ascii");
    };
    assert.equal(open(user.id), phone);
    assert.throws(() => open(oldUser.id));
  } finally {
    if (original === undefined) delete process.env.RECOVERY_EMAIL_ENCRYPTION_KEY;
    else process.env.RECOVERY_EMAIL_ENCRYPTION_KEY = original;
  }
}
