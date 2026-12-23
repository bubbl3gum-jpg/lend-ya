import "server-only";
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import type { Prisma, PrismaClient, SignupPhotoPair } from "@prisma/client";
import { knownStagingService, primaryStagingOrigin } from "../staging-config";
import { photoOnboardingOrigin } from "./portrait-workspace";

export const photoConsentVersion = "voluntary-30d-v2";
export const registrationConsentVersion = "signup-30d-v2";
export const maxPhotoBytes = 2 * 1024 * 1024;
export type Photos = { idPhoto: Buffer; selfie: Buffer };

function photoKey() {
  const secret = process.env.SIGNUP_PHOTO_KEY;
  if (!secret || !/^[\w-]{43}$/.test(secret)) return null;
  const key = Buffer.from(secret, "base64url");
  return key.toString("base64url") === secret ? key : null;
}

export function signupPhotoStorageEnabled() {
  return !!photoOnboardingOrigin() && !process.env.HUSTLEN_PROFESSOR_ONBOARDING &&
    !process.env.PROFESSOR_DEMO_ORIGIN && !!photoKey();
}

// Never downgrade a storage-enabled signup to device-only if the key or
// origin is misconfigured. Both reviewed sites require the same key.
export function registrationPhotosRequired() {
  return process.env.SIGNUP_PHOTO_KEY !== undefined || knownStagingService() || !!primaryStagingOrigin();
}

function keyOrThrow() {
  const key = photoKey();
  if (!key) throw new Error("Signup photo storage unavailable.");
  return key;
}

// Only the account page issues this step. First-sign-in receipts cannot be
// reused to opt in after an earlier on-device comparison.
export function accountPhotoStep(userId: number, token: string, now = Date.now()) {
  const signingKey = hkdfSync("sha256", keyOrThrow(), "", "account-photo-step-v1", 32);
  const signature = createHmac("sha256", Buffer.from(signingKey))
    .update(`${userId}:${token}:${now}`).digest("hex");
  return `${now}.${signature}`;
}

export function validAccountPhotoStep(value: string, userId: number, token: string, now = Date.now()) {
  if (!/^[1-9]\d{12}\.[a-f0-9]{64}$/.test(value)) return false;
  const issued = Number(value.slice(0, 13));
  if (issued > now || now - issued >= 30 * 60_000) return false;
  return timingSafeEqual(Buffer.from(value), Buffer.from(accountPhotoStep(userId, token, issued)));
}

// Authenticate the account and the consent receipt along with the encrypted data.
// Layout: 12-byte nonce, encrypted [4-byte ID length, ID, selfie], 16-byte tag.
function associatedData(row: Omit<SignupPhotoPair, "ciphertext">) {
  return Buffer.from(JSON.stringify(["signup-photos", row.userId, row.consentedAt.toISOString(), row.consentVersion]));
}

function seal(row: Omit<SignupPhotoPair, "ciphertext">, photos: Photos) {
  const { idPhoto, selfie } = photos;
  if (![idPhoto, selfie].every(photo => photo.length > 0 && photo.length <= maxPhotoBytes))
    throw new Error("Invalid photo size.");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyOrThrow(), nonce);
  cipher.setAAD(associatedData(row));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(idPhoto.length);
  return Buffer.concat([nonce, cipher.update(length), cipher.update(idPhoto), cipher.update(selfie),
    cipher.final(), cipher.getAuthTag()]);
}

export function openSignupPhotos(row: SignupPhotoPair): Photos {
  const data = row.ciphertext;
  if (data.length < 34 || data.length > 2 * maxPhotoBytes + 32 ||
      (row.consentVersion !== photoConsentVersion && row.consentVersion !== registrationConsentVersion))
    throw new Error("Invalid signup photo record.");
  const decipher = createDecipheriv("aes-256-gcm", keyOrThrow(), data.subarray(0, 12));
  decipher.setAAD(associatedData(row));
  decipher.setAuthTag(data.subarray(-16));
  const payload = decipher.update(data.subarray(12, -16));
  try {
    decipher.final();
    const split = 4 + payload.readUInt32BE(0);
    if (split <= 4 || split >= payload.length || split - 4 > maxPhotoBytes || payload.length - split > maxPhotoBytes)
      throw new Error("Invalid signup photo record.");
    return { idPhoto: Buffer.from(payload.subarray(4, split)), selfie: Buffer.from(payload.subarray(split)) };
  } finally {
    payload.fill(0);
  }
}

async function insertPhotos(tx: Prisma.TransactionClient, userId: number, photos: Photos,
  consentedAt: Date, consentVersion: typeof registrationConsentVersion | typeof photoConsentVersion) {
  const row = { userId, consentedAt, consentVersion };
  await tx.signupPhotoPair.create({ data: { ...row, ciphertext: seal(row, photos) }, select: { userId: true } });
}

// Called only in the transaction creating a new user. The restricted staging
// role may only set completedAt by UPDATE after inserting the onboarding row.
export async function completePhotoRegistration(tx: Prisma.TransactionClient, userId: number, photos: Photos) {
  if (!signupPhotoStorageEnabled()) throw new Error("Signup photo storage unavailable.");
  const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  await insertPhotos(tx, userId, photos, now, registrationConsentVersion);
  await tx.photoOnboarding.update({ where: { userId }, data: { completedAt: now } });
}

function equal(a: Buffer, b: Buffer) {
  return a.length === b.length && timingSafeEqual(a, b);
}

// The camera endpoint calls this only after consent and a successful server comparison.
// The first saved pair wins across tabs and sessions. A voluntary retry never
// creates, reopens or rewrites a first-sign-in receipt.
export async function saveSignupPhotos(
  db: PrismaClient, userId: number, token: string, photos: Photos, accountStep?: string,
): Promise<boolean> {
  if (!signupPhotoStorageEnabled()) return false;
  const tokenHash = createHash("sha256").update(token).digest("hex");
  return db.$transaction(async tx => {
    if (accountStep !== undefined) {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
    }
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    const where = { userId, user: {
      role: "USER" as const, accountStatus: "ACTIVE" as const, staffAssociation: null, chatReviewer: null,
      authSessions: { some: { tokenHash, expiresAt: { gt: now } } },
    } };
    let retry: boolean;
    if (accountStep !== undefined) {
      if (!validAccountPhotoStep(accountStep, userId, token, now.getTime())) return false;
      const member = await tx.user.findFirst({
        where: { id: userId, ...where.user },
        select: { photoOnboarding: { select: { completedAt: true } }, signupPhotoPair: { select: { userId: true } } },
      });
      if (!member || member.photoOnboarding?.completedAt === null) return false;
      retry = !!member.signupPhotoPair;
    } else {
      const result = await tx.photoOnboarding.updateMany({
        where: { ...where, completedAt: null }, data: { completedAt: now },
      });
      retry = result.count === 0;
      if (retry && !await tx.photoOnboarding.findFirst({ where, select: { userId: true } })) return false;
    }
    if (retry) {
      // A lost response may be retried only with the same two images.
      const prior = await tx.signupPhotoPair.findUnique({ where: { userId } });
      if (!prior) return false;
      if (prior.consentedAt.getTime() + 30 * 86400_000 <= now.getTime() ||
          ![photoConsentVersion, registrationConsentVersion].includes(prior.consentVersion)) return false;
      const saved = openSignupPhotos(prior);
      try { return equal(saved.idPhoto, photos.idPhoto) && equal(saved.selfie, photos.selfie); }
      finally { saved.idPhoto.fill(0); saved.selfie.fill(0); }
    }
    await insertPhotos(tx, userId, photos, now, photoConsentVersion);
    return true;
  });
}
