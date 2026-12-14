import assert from "node:assert/strict";
import { createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { Client } from "pg";
import { existingReceipt, pairReceipt, purgeExpiredPhotos, saveMatchedPair } from "../../lib/identity/account-photos";

export async function exercisePhotoStorage(db: PrismaClient, owner: Client) {
  const key = randomBytes(32);
  const token = randomUUID();
  const userId = (await db.user.create({ data: {
    email: "photo-storage@example.test", name: "Private photos", passwordHash: randomUUID(),
  } })).id;
  const session = await db.authSession.create({ data: {
    userId, tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 3600_000),
  } });
  await db.photoOnboarding.create({ data: { userId } });
  const completion = async () => (await db.photoOnboarding.findUniqueOrThrow({ where: { userId } })).completedAt;
  const pair = { card: randomBytes(300), selfie: randomBytes(400) };
  const save = (credential: string = token, data = pair, signal = new AbortController().signal) =>
    saveMatchedPair(db, userId, credential, data, key, pairReceipt(key, userId, data), signal);

  assert.equal(await save("another-session"), false);
  await assert.rejects(save(token, pair, AbortSignal.abort()));
  await assert.rejects(save(token, { ...pair, card: Buffer.alloc(0) }));
  assert.equal(await existingReceipt(db, userId), null);
  assert.equal(await completion(), null);
  await owner.query(`UPDATE "User" SET "accountStatus"='SUSPENDED' WHERE id=$1`, [userId]);
  assert.equal(await save(), false);
  await owner.query(`UPDATE "User" SET "accountStatus"='ACTIVE' WHERE id=$1`, [userId]);
  assert.deepEqual(await Promise.all([save(), save()]), [true, true]);
  const first = await completion();
  assert.ok(first);
  assert.equal(await save(token, { ...pair, selfie: randomBytes(400) }), false);
  assert.equal(await save(), true);
  assert.deepEqual(await completion(), first);
  assert.equal(await purgeExpiredPhotos(db), 0);

  const rows = (await owner.query('SELECT * FROM "AccountPhotoPair" WHERE "userId"=$1', [userId])).rows;
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.consentVersion, "account-photos-v1");
  assert.equal(row.expiresAt.getTime() - row.savedAt.getTime(), 30 * 86400000);
  const encryptionKey = createHmac("sha256", key).update("account-photos-aes-v1").digest();
  function open(blob: Buffer, id: number, purpose: string) {
    const context = [row.consentVersion, id, row.savedAt.toISOString(), row.expiresAt.toISOString(), row.receipt, purpose].join(":");
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey, blob.subarray(0, 12));
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(blob.subarray(12, 28));
    return Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]);
  }
  for (const name of ["card", "selfie"] as const) {
    assert.ok(!row[name].includes(pair[name]));
    assert.ok(open(row[name], userId, name).equals(pair[name]));
    assert.throws(() => open(row[name], userId + 1, name));
    assert.throws(() => open(row[name], userId, name === "card" ? "selfie" : "card"));
  }
  await assert.rejects(db.accountPhotoPair.findUnique({ where: { userId } }));
  assert.equal((await db.accountPhotoPair.deleteMany({ where: { userId } })).count, 0);
  await db.authSession.delete({ where: { id: session.id } });
  assert.equal(await save(), false);
  await owner.query(`UPDATE "AccountPhotoPair" SET "savedAt"="savedAt"-interval '744 hours',
    "expiresAt"="expiresAt"-interval '744 hours' WHERE "userId"=$1`, [userId]);
  assert.equal(await purgeExpiredPhotos(db), 1);
  assert.equal(await existingReceipt(db, userId), null);
  assert.deepEqual(await completion(), first);
  await owner.query('DELETE FROM "User" WHERE id=$1', [userId]);
}
