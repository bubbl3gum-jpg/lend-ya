import { createCipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { lockPasswordAccount } from "../password-account";
import type { PhotoPair } from "./photo-check";

export const consentVersion = "account-photos-v1";
const days = 30;

// Server-side only. No fallback to a session, email or meetup secret.
export function photoKey(env: NodeJS.ProcessEnv = process.env) {
  const value = env.ACCOUNT_PHOTO_KEY;
  if (value === undefined || value === "") return null;
  if (!/^[0-9a-f]{64}$/.test(value)) throw Error("Invalid account photo configuration.");
  return Buffer.from(value, "hex");
}

export function photoPermission(step: string, key = photoKey()) {
  if (!key) return undefined;
  // A receipt from a page that promised local-only handling is not consent.
  const bound = createHmac("sha256", key).update([consentVersion, days, step].join(":")).digest("hex");
  return { step: bound, days };
}

export function pairReceipt(key: Buffer, userId: number, pair: PhotoPair) {
  return createHmac("sha256", key).update("receipt:" + userId + ":" + pair.card.length + ":")
    .update(pair.card).update(pair.selfie).digest("hex");
}

function seal(key: Buffer, context: string, image: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(context));
  const encrypted = Buffer.concat([cipher.update(image), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}

export async function existingReceipt(db: Pick<PrismaClient, "accountPhotoPair">, userId: number) {
  return db.accountPhotoPair.findUnique({ where: { userId }, select: { receipt: true, expiresAt: true } });
}

// This is called only for the normalized bytes accepted by the server matcher.
// The immutable insert and any pending onboarding completion commit together.
export async function saveMatchedPair(
  db: PrismaClient, userId: number, token: string, pair: PhotoPair, key: Buffer, receipt: string, signal: AbortSignal,
) {
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const encryptionKey = createHmac("sha256", key).update("account-photos-aes-v1").digest();
  const savedAt = new Date();
  const expiresAt = new Date(savedAt.getTime() + days * 86400000);
  const context = [consentVersion, userId, savedAt.toISOString(), expiresAt.toISOString(), receipt].join(":");
  const card = seal(encryptionKey, context + ":card", pair.card);
  const selfie = seal(encryptionKey, context + ":selfie", pair.selfie);
  encryptionKey.fill(0);

  return db.$transaction(async tx => {
    // Prisma's pg adapter can bind offset-free dates. Pin this transaction
    // even if the login or host defaults to another time zone.
    await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
    await lockPasswordAccount(tx, userId);
    signal.throwIfAborted();
    // Recheck the same live session and eligibility *after* model inference.
    const active = await tx.user.findFirst({ where: {
      id: userId, role: "USER", accountStatus: "ACTIVE", staffAssociation: null, chatReviewer: null,
      authSessions: { some: { tokenHash, expiresAt: { gt: new Date() } } },
    }, select: { id: true } });
    if (!active) return false;
    const prior = await existingReceipt(tx, userId);
    if (prior) return prior.receipt === receipt && prior.expiresAt > new Date();

    // createMany uses INSERT without RETURNING either encrypted photo.
    await tx.accountPhotoPair.createMany({ data: [{ userId, card, selfie, savedAt, expiresAt, receipt, consentVersion }] });
    await tx.photoOnboarding.updateMany({ where: { userId, completedAt: null }, data: { completedAt: savedAt } });
    signal.throwIfAborted();
    return true;
  });
}

export async function purgeExpiredPhotos(db: Pick<PrismaClient, "$executeRaw">) {
  return db.$executeRaw`DELETE FROM "AccountPhotoPair" WHERE "expiresAt" <= now()`;
}
