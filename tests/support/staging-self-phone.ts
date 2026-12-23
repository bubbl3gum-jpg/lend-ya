import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import type { Client } from "pg";
import type { PrismaClient } from "@prisma/client";
import { registrationStart, storeRegistrationPhone } from "../../lib/identity/registration-phone";
import { hashPassword } from "../../lib/password";

// Use the disposable staging cluster's restricted role. No plaintext contact
// can be returned to a process without the additional live-service binding.
export async function exerciseSelfPhone(runtime: PrismaClient, owner: Client) {
  const { newSessionCredential, persistSession } = await import("../../lib/auth");
  const { phoneViewTag, readOwnEncryptedPhone } = await import("../../lib/identity/self-phone");
  const password = randomUUID();
  const passwordHash = await hashPassword(password);
  const original = process.env.REGISTRATION_PHONE_ENCRYPTION_KEY;
  process.env.REGISTRATION_PHONE_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  try {
    const create = async (phone: string) => runtime.$transaction(async tx => {
      const createdAt = await registrationStart(tx);
      const { id } = await tx.user.create({ data: {
        email: randomUUID() + "@example.test", name: "Self contact", createdAt, passwordHash,
      } });
      await storeRegistrationPhone(tx, id, phone);
      const session = newSessionCredential();
      await persistSession(id, session, tx);
      return { id, token: session.token };
    });
    // Both members even share a password. The session alone picks whose row to access.
    const alice = await create("+12025550101");
    const bob = await create("+12025550102");
    const sql = (token: string, id: number, snapshot = passwordHash) => runtime.$queryRaw<{phone: Uint8Array | null}[]>`
      SELECT phone FROM manual_panel.self_registration_phone(${token}::text,${id}::int,${snapshot}::text)`;
    assert.notEqual(phoneViewTag(alice.token), phoneViewTag(bob.token));
    assert.deepEqual(await sql(alice.token, bob.id), []);
    assert.deepEqual(await sql(bob.token, alice.id), []);
    assert.deepEqual(await sql(alice.token, alice.id, randomUUID()), []);
    assert.deepEqual(await sql(newSessionCredential().token, alice.id), []);
    const own = (token: string, attempt: string = password) => readOwnEncryptedPhone(runtime, token, attempt);
    assert.equal((await own(alice.token, "wrong")).status, 400);
    const result = await own(alice.token);
    assert.equal(result.status, 200);
    assert.equal(result.id, alice.id);
    assert.ok(result.encrypted?.byteLength);
    assert.deepEqual(result.encrypted, (await sql(alice.token, alice.id))[0].phone);
    assert.notDeepEqual(result.encrypted, (await sql(bob.token, bob.id))[0].phone);

    for (let i = 0; i < 3; i++) assert.equal((await own(alice.token, "wrong")).status, 400);
    assert.equal((await own(alice.token)).status, 429);
    await owner.query("UPDATE manual_panel.registration_phone SET version=1 WHERE user_id=$1", [bob.id]);
    assert.deepEqual(await own(bob.token), { status: 200, id: bob.id, encrypted: null });
    const admin = await runtime.user.findFirstOrThrow({ where: { role: "ADMIN" } });
    const adminSession = newSessionCredential();
    await persistSession(admin.id, adminSession, runtime);
    assert.equal((await own(adminSession.token)).status, 403);
    assert.deepEqual(await sql(adminSession.token, admin.id, admin.passwordHash), []);
    assert.deepEqual(await sql(adminSession.token, alice.id), []);
    const expired = newSessionCredential();
    await persistSession(bob.id, { ...expired, expiresAt: new Date(0) }, runtime);
    assert.deepEqual(await sql(expired.token, bob.id), []);
    await runtime.authSession.deleteMany({ where: { userId: bob.id } });
    assert.equal((await own(bob.token)).status, 401);
    assert.deepEqual(await sql(bob.token, bob.id), []);
  } finally {
    if (original === undefined) delete process.env.REGISTRATION_PHONE_ENCRYPTION_KEY;
    else process.env.REGISTRATION_PHONE_ENCRYPTION_KEY = original;
  }
}
