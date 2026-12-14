import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { readEmailConfig } from "../../lib/email/config";
import { emailDeliveryAvailable, enqueuePasswordChangedEmail, queueRecoveryRequest } from "../../lib/email/outbox";
import { processNextEmail } from "../../lib/email/worker";
import { resetRecoveredPassword } from "../../lib/password-recovery";

// Called only by the temporary cluster regression. A local stub consumes every
// provider request, including the OAuth exchange.
export async function exerciseStagingMail(db: PrismaClient) {
  const webEnv = {
    ...process.env, RECOVERY_EMAIL_MODE: "gmail-api", RECOVERY_APP_ORIGIN: process.env.STAGING_ORIGIN,
    RECOVERY_EMAIL_FROM: "synthetic.sender@gmail.com", RECOVERY_TRUSTED_IP_HEADER: "x-real-ip",
    RECOVERY_EMAIL_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  };
  const web = readEmailConfig(webEnv, false)!;
  const worker = readEmailConfig({
    ...webEnv, RECOVERY_GMAIL_CLIENT_ID: randomUUID() + ".apps.googleusercontent.com",
    RECOVERY_GMAIL_CLIENT_SECRET: randomUUID(), RECOVERY_GMAIL_REFRESH_TOKEN: randomUUID(),
  })!;
  const email = "applicant@fictional.demo";
  const user = await db.user.create({ data: { name: "Test", email, passwordHash: randomUUID() } });
  const sent: string[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    if (url === "https://oauth2.googleapis.com/token")
      return Response.json({ token_type: "Bearer", access_token: randomUUID(), scope: "https://www.googleapis.com/auth/gmail.send" });
    assert.equal(url, "https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
    const raw = JSON.parse(String(init?.body)).raw;
    sent.push(Buffer.from(raw, "base64url").toString("utf8").replace(/=\r?\n/g, "").replace(/=3D/g, "="));
    return Response.json({ id: randomBytes(8).toString("hex") });
  };
  const tick = () => processNextEmail(db, worker, async () => { throw Error("Unexpected provider"); }, undefined, fetcher);
  assert.equal(await emailDeliveryAvailable(db, web), false);
  assert.equal(await tick(), "idle");
  assert.equal(await emailDeliveryAvailable(db, web), true);
  const ipAddress = "192.0.2.43";
  await queueRecoveryRequest(db, web, { email: "unregistered@fictional.demo", ipAddress });
  assert.equal(await tick(), "idle");
  await queueRecoveryRequest(db, web, { email, ipAddress });
  assert.equal(await tick(), "accepted");
  assert.equal(sent.length, 1);
  assert.ok(sent[0].includes("To: " + email));
  assert.ok(sent[0].includes(web.origin + "/reset-password#token="));
  const token = /#token=([A-Za-z0-9_-]{43})/.exec(sent[0])?.[1];
  assert.ok(token);
  const result = await resetRecoveredPassword(db, token, randomUUID(),
    (tx, change) => enqueuePasswordChangedEmail(tx, web, change));
  assert.equal(result?.userId, user.id);
  assert.equal(await resetRecoveredPassword(db, token, randomUUID()), null);
  assert.equal(await tick(), "accepted");
  assert.equal(sent.length, 2);
  assert.ok(sent[1].includes(web.origin + "/login"));
  // A crash after sending leaves an expired lease. Do not resend.
  const change = await db.emailOutbox.findFirstOrThrow({ where: { userId: user.id, kind: "PASSWORD_CHANGED" } });
  await db.emailOutbox.update({ where: { id: change.id }, data: {
    status: "PROCESSING", leaseToken: randomUUID(), leaseUntil: new Date(0),
  } });
  assert.equal(await tick(), "failed");
  const failed = await db.emailOutbox.findUniqueOrThrow({ where: { id: change.id } });
  assert.equal(failed.lastErrorCode, "GMAIL_DELIVERY_UNKNOWN");
  assert.equal(failed.encryptedPayload, null);
  assert.equal(sent.length, 2);
}
