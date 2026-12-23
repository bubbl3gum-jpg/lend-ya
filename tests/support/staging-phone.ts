import assert from "node:assert/strict";
import { createDecipheriv, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import type { Client } from "pg";
import type { PrismaClient } from "@prisma/client";
import { addFirstLoginPhone, registrationStart, storeRegistrationPhone } from "../../lib/identity/registration-phone";

// Run only inside the synthetic staging cluster. The owner connection here
// verifies a round trip. The app has no direct table read access.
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
    // The old writer omitted version and cannot attest to case-review consent.
    await assert.rejects(runtime.$transaction(async tx => {
      const createdAt = await registrationStart(tx);
      const member = await tx.user.create({ data: { ...account, createdAt } });
      await tx.$executeRaw`INSERT INTO manual_panel.registration_phone (user_id, encrypted_phone)
        VALUES (${member.id}, ${randomBytes(40)})`;
    }), /42501/);
    const user = await create();
    assert.ok(!JSON.stringify(user).includes(phone));
    const { rows } = await owner.query("SELECT encrypted_phone, version FROM manual_panel.registration_phone WHERE user_id=$1", [user.id]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].version, 2);
    const payload: Buffer = rows[0].encrypted_phone;
    assert.ok(!payload.includes(phone));
    const key = Buffer.from(hkdfSync("sha256", root, "hustlen-staging", "registration-phone:v1", 32));
    const open = (id: number, bytes = payload) => {
      const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      cipher.setAAD(Buffer.from(`registration-phone:v2:${id}`));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString("ascii");
    };
    assert.equal(open(user.id), phone);
    assert.throws(() => open(oldUser.id));

    // Use the same password-snapshot check, session transaction and restricted
    // database login as the web service. Only the synthetic owner reads back.
    const { newSessionCredential, persistVerifiedSession, persistSession } = await import("../../lib/auth");
    const saved = async (id: number): Promise<Buffer | undefined> =>
      (await owner.query("SELECT encrypted_phone FROM manual_panel.registration_phone WHERE user_id=$1", [id]))
        .rows[0]?.encrypted_phone;
    const signIn = (member: typeof user, contact?: string) =>
      persistVerifiedSession(member.id, member.passwordHash, newSessionCredential(), runtime, contact);
    const sessions = () => runtime.authSession.count({ where: { userId: oldUser.id } });
    const other = "+12025550143";
    await signIn(oldUser);
    assert.equal(await saved(oldUser.id), undefined);
    // An earlier sign-in or a fresh session for a different user is insufficient.
    await assert.rejects(runtime.$transaction(tx => addFirstLoginPhone(tx, oldUser.id, phone)), /42501/);
    await assert.rejects(runtime.$transaction(async tx => {
      await persistSession(user.id, newSessionCredential(), tx);
      await addFirstLoginPhone(tx, oldUser.id, phone);
    }), /42501/);
    const before = await sessions();
    await assert.rejects(signIn({ ...oldUser, passwordHash: randomUUID() }, other), /Credentials changed/);
    await assert.rejects(signIn(oldUser, "invalid"), /Private contact storage unavailable/);
    assert.equal(await sessions(), before);
    assert.equal(await saved(oldUser.id), undefined);
    await signIn(oldUser, other);
    const first = await saved(oldUser.id);
    assert.ok(first && !first.includes(other));
    assert.equal(open(oldUser.id, first), other);
    await signIn(oldUser, phone);
    assert.deepEqual(await saved(oldUser.id), first);
    await signIn(user, other);
    assert.deepEqual(await saved(user.id), payload);
    const admin = await runtime.user.findFirstOrThrow({ where: { role: "ADMIN" } });
    await signIn(admin, phone);
    assert.equal(await saved(admin.id), undefined);

    const racing = await runtime.user.create({ data: { ...account, email: "race-phone@example.test" } });
    await Promise.all([signIn(racing, phone), signIn(racing, other)]);
    const concurrent = await saved(racing.id);
    assert.ok(concurrent && [phone, other].includes(open(racing.id, concurrent)));
    assert.equal(await runtime.authSession.count({ where: { userId: racing.id } }), 2);
  } finally {
    if (original === undefined) delete process.env.RECOVERY_EMAIL_ENCRYPTION_KEY;
    else process.env.RECOVERY_EMAIL_ENCRYPTION_KEY = original;
  }
}
