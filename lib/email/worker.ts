import { randomUUID } from "node:crypto";
import type { PrismaClient, EmailOutbox } from "@prisma/client";
import { deliveryHealthId, recipientAllowed, type EmailConfig } from "./config";
import { decryptEmail } from "./crypto";
import { sendWithGmail, type GmailTransport } from "./gmail";
import { sendWithGmailApi } from "./gmail-api";
import { sendWithResend, type DeliveryResult } from "./resend";
import type { EmailMessage } from "./templates";

import { lockPasswordAccount, recoveryAccountEligible } from "../password-account";

import { assertRecoveryWorkspace, deliverLocalMessage } from "./local-inbox";

const retryDelays = [30_000, 120_000, 300_000, 900_000, 1_800_000, 3_600_000, 10_800_000];
type Sender = (apiKey: string, id: string, message: EmailMessage) => Promise<DeliveryResult>;

export async function emailWorkerHeartbeat(database: PrismaClient, healthId: string): Promise<void> {
  await database.$executeRaw`
    INSERT INTO "EmailDeliveryHealth" (id, "heartbeatAt") VALUES (${healthId}, clock_timestamp())
    ON CONFLICT (id) DO UPDATE SET "heartbeatAt" = clock_timestamp()
  `;
}

export async function purgeExpiredEmails(database: PrismaClient): Promise<void> {
  await database.$executeRaw`
    UPDATE "EmailOutbox" SET status = 'CANCELLED', "encryptedPayload" = NULL, "leaseToken" = NULL, "leaseUntil" = NULL
    WHERE status IN ('PENDING', 'PROCESSING') AND "expiresAt" <= clock_timestamp()
  `;
}

/** Process at most one email. Only Resend can safely replay a lost acknowledgement. */
export async function processNextEmail(
  database: PrismaClient, config: EmailConfig, resend: Sender = sendWithResend, gmail?: GmailTransport,
  gmailApiFetch?: typeof fetch,
): Promise<string> {
  await assertRecoveryWorkspace(database, config);
  const unknownDelivery = config.mode === "gmail-api" ? "GMAIL_DELIVERY_UNKNOWN"
    : config.mode === "professor-gmail" ? "SMTP_DELIVERY_UNKNOWN" : null;
  const healthId = deliveryHealthId(config);
  await emailWorkerHeartbeat(database, healthId);
  // Payload cleanup also runs while the provider is paused. Backups need the same retention policy.
  await purgeExpiredEmails(database);
  const [health] = await database.$queryRaw<{ paused: boolean }[]>`
    SELECT COALESCE("pausedUntil" > clock_timestamp(), false) AS paused FROM "EmailDeliveryHealth" WHERE id = ${healthId}
  `;
  if (health?.paused) return "paused";
  const job = await database.$transaction(async (transaction) => {
    const [candidate] = await transaction.$queryRaw<{ id: string; status: string }[]>`
      SELECT id, status::text AS status FROM "EmailOutbox"
      WHERE "expiresAt" > clock_timestamp() AND "nextAttemptAt" <= clock_timestamp()
      AND (status = 'PENDING' OR (status = 'PROCESSING' AND "leaseUntil" <= clock_timestamp()))
      ORDER BY "nextAttemptAt", id FOR UPDATE SKIP LOCKED LIMIT 1
    `;
    if (!candidate) return null;
    if (unknownDelivery && candidate.status === "PROCESSING") {
      return transaction.emailOutbox.update({ where: { id: candidate.id }, data: {
        status: "FAILED", lastErrorCode: unknownDelivery, encryptedPayload: null,
        leaseToken: null, leaseUntil: null,
      } });
    }
    const [clock] = await transaction.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    return transaction.emailOutbox.update({ where: { id: candidate.id }, data: {
      status: "PROCESSING", leaseToken: randomUUID(),
      leaseUntil: new Date(clock.now.getTime() + 60_000), attempts: { increment: 1 },
    } });
  });
  if (!job) return "idle";
  if (job.status === "FAILED") return "failed";
  const ownership = { id: job.id, status: "PROCESSING" as const, leaseToken: job.leaseToken };
  const clearLease = { leaseToken: null, leaseUntil: null };
  async function finish(status: "CANCELLED" | "FAILED", code?: string) {
    await database.emailOutbox.updateMany({ where: ownership, data: {
      status, encryptedPayload: null, ...clearLease, lastErrorCode: code ?? null,
    } });
    return status.toLowerCase();
  }
  const ready = await database.$transaction(async (transaction) => {
    // Same lock order as issuance/reset: account first, then outbox. Never hold locks over the network.
    await lockPasswordAccount(transaction, job.userId);
    await transaction.$queryRaw`SELECT id FROM "User" WHERE id = ${job.userId} FOR UPDATE`;
    const currentJob = await transaction.emailOutbox.findFirst({ where: ownership });
    const [clock] = await transaction.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    if (!currentJob?.encryptedPayload || currentJob.expiresAt <= clock.now) return false;
    if (job.kind === "RECOVERY") {
      if (!(await recoveryAccountEligible(transaction, job.userId))) return false;
      const recovery = await transaction.passwordRecovery.findUnique({ where: { userId: job.userId } });
      if (!recovery || recovery.tokenHash !== job.recoveryTokenHash || recovery.expiresAt <= clock.now) return false;
    }
    return true;
  });
  if (!ready) return finish("CANCELLED");
  if (job.attempts > 8) return finish("FAILED", "RETRY_EXHAUSTED");

  let message: EmailMessage;
  try { message = decryptEmail(job.encryptedPayload!, config.encryptionKey, job.id); }
  catch { return finish("FAILED", "INVALID_PAYLOAD"); }
  // Resuming a workspace with a different sender must not send old mail under the new key.
  if (message.from !== config.from) return finish("CANCELLED", "SENDER_CHANGED");
  if (config.mode === "gmail-api") {
    const path = job.kind === "RECOVERY" ? "/reset-password#token=" : "/login";
    if (!message.text.includes(config.origin + path) || !message.html.includes(config.origin + path))
      return finish("CANCELLED", "ORIGIN_CHANGED");
  }
  // Never redirect a real user's recovery message to a developer's inbox.
  if (message.to.length !== 1 || !recipientAllowed(config, message.to[0]))
    return finish("CANCELLED", "TEST_RECIPIENT_BLOCKED");
  const user = await database.user.findUnique({ where: { id: job.userId }, select: { email: true } });
  if (!user || user.email !== message.to[0]) return finish("CANCELLED", "RECIPIENT_CHANGED");

  let result: DeliveryResult;
  try {
    result = config.mode === "local-inbox" ? await deliverLocalMessage(config, job.id, message)
      : config.mode === "gmail-api" ? await sendWithGmailApi(config.gmailApi, job.id, message, gmailApiFetch)
      : config.mode === "professor-gmail" ? await sendWithGmail(config.gmail, job.id, message, gmail)
      : await resend(config.apiKey, job.id, message);
  } catch {
    result = unknownDelivery
      ? { outcome: "permanent", code: unknownDelivery }
      : { outcome: "unavailable", code: "PROVIDER_NETWORK", retryAfterMs: 30_000 };
  }
  if (result.outcome === "accepted") {
    await database.emailOutbox.updateMany({ where: ownership, data: {
      status: "ACCEPTED", providerId: result.providerId, encryptedPayload: null, lastErrorCode: null, ...clearLease,
    } });
    // A concurrent worker's outage observation must not be erased by this success.
    return "accepted";
  }
  if (result.outcome === "permanent") return finish("FAILED", result.code);
  if (result.outcome === "unavailable") {
    const pause = Math.max(result.retryAfterMs ?? 30_000, 30_000);
    await database.$executeRaw`
      UPDATE "EmailDeliveryHealth" SET
        "pausedUntil" = GREATEST(COALESCE("pausedUntil", clock_timestamp()), clock_timestamp() + (${pause} * interval '1 millisecond')),
        "lastErrorCode" = ${result.code} WHERE id = ${healthId}
    `;
  }
  if (job.attempts >= 8) return finish("FAILED", "RETRY_EXHAUSTED");
  const delay = Math.max(retryDelays[Math.min(job.attempts - 1, retryDelays.length - 1)], result.retryAfterMs ?? 0);
  const [clock] = await database.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  const nextAttemptAt = new Date(clock.now.getTime() + delay);
  if (nextAttemptAt >= job.expiresAt) return finish("CANCELLED", "RETRY_DEADLINE");
  await database.emailOutbox.updateMany({ where: ownership, data: {
    status: "PENDING", ...clearLease, nextAttemptAt, lastErrorCode: result.code,
  } });
  return "retry";
}

/** Safe operational metadata: no recipient, body, key or recovery link. */
export function emailJobSummary(job: Pick<EmailOutbox, "status" | "kind" | "attempts" | "lastErrorCode">) {
  return { status: job.status, kind: job.kind, attempts: job.attempts, lastErrorCode: job.lastErrorCode };
}
