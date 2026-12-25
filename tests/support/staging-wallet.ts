import assert from "node:assert/strict";
import { inspect } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { readWallet, recordGrant } from "../../lib/wallet/ledger";

// Prisma's driver adapter can nest the PostgreSQL constraint message.
export function insufficientCredits(error: unknown) {
  assert.match(inspect(error, { depth: 8 }), /Insufficient simulated credits/);
  return true;
}

// Only exercised inside staging-database.integration.test's temporary cluster.
export async function exerciseStagingWallet(db: PrismaClient) {
  const { id: admin } = await db.user.findFirstOrThrow({ where: { role: "ADMIN" } });
  const { id: userId } = await db.user.create({ data: {
    email: "wallet@example.test", name: "Synthetic wallet", passwordHash: randomUUID(),
  } });
  const before = await db.booking.count();
  const token = randomUUID();
  const session = await db.authSession.create({ data: {
    userId: admin, tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 3600_000),
  } });
  const grant = { userId, amount: "123.45", reason: "Grant test", requestId: randomUUID() };
  assert.deepEqual(await readWallet(db, userId, false), { available: "0.00", entries: [] });
  assert.equal(await recordGrant(db, randomUUID(), admin, grant), undefined);
  assert.equal(await recordGrant(db, token, userId, grant), undefined);
  const give = (patch: Partial<typeof grant> = {}) => recordGrant(db, token, admin, { ...grant, ...patch });
  assert.equal((await give({ userId: admin }))?.outcome, "ineligible");
  assert.equal((await give({ userId: 2147483647 }))?.outcome, "ineligible");
  await db.user.update({ where: { id: userId }, data: { accountStatus: "SUSPENDED" } });
  assert.equal((await give())?.outcome, "ineligible");
  await db.user.update({ where: { id: userId }, data: { accountStatus: "ACTIVE" } });
  for (const amount of ["0", "-1", "1.001", "NaN", "10000000000"])
    assert.equal((await give({ amount }))?.outcome, "invalid");
  const receipts = await Promise.all([give(), give(), give()]);
  assert.deepEqual(receipts.map(r => r?.outcome).sort(), ["created", "replayed", "replayed"]);
  assert.equal(new Set(receipts.map(r => r?.grant_id)).size, 1);
  assert.equal((await give({ reason: "Another reason" }))?.outcome, "conflict");
  await db.user.update({ where: { id: userId }, data: { accountStatus: "SUSPENDED" } });
  const retry = await give();
  assert.ok(retry && receipts[0]);
  assert.equal(retry.outcome, "replayed");
  assert.equal(retry.grant_id, receipts[0].grant_id);
  assert.equal((await give({ requestId: randomUUID() }))?.outcome, "ineligible");
  await db.user.update({ where: { id: userId }, data: { accountStatus: "ACTIVE" } });
  const history = await readWallet(db, userId, true);
  assert.equal(history.available, grant.amount);
  assert.equal(history.entries.length, 1);
  assert.equal(history.entries[0].reason, grant.reason);
  assert.equal(history.entries[0].actorId, admin);
  const audit = await db.adminAuditLog.findMany({ where: { adminId: admin, action: "SIMULATED_CREDIT_GRANT", targetId: userId } });
  assert.equal(audit.length, 1);
  assert.equal(audit[0].reason, grant.reason);
  assert.deepEqual(audit[0].previousState, { simulatedCredits: "0.00" });
  assert.deepEqual(audit[0].newState, { simulatedCredits: grant.amount, amount: grant.amount, grantId: history.entries[0].id });
  await Promise.all(Array.from({ length: 51 }, () => give({ amount: "0.01", requestId: randomUUID() })));
  const own = await readWallet(db, userId, false);
  assert.equal(own.entries.length, 50);
  assert.equal(own.available, "123.96");
  assert.deepEqual(Object.keys(own.entries[0]).sort(), ["amount", "createdAt", "id", "kind"]);
  await db.authSession.delete({ where: { id: session.id } });
  assert.equal(await give({ requestId: randomUUID() }), undefined);
  assert.equal(await db.booking.count(), before);
}
