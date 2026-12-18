import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { PrismaClient, SignupPhotoPair } from "@prisma/client";
import { photoOnboardingOrigin } from "./portrait-workspace";

export const photoConsentVersion = "account-lifetime-v1";
export const maxPhotoBytes = 2 * 1024 * 1024;
type Photos = { idPhoto: Buffer; selfie: Buffer };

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

function keyOrThrow() {
  const key = photoKey();
  if (!key) throw new Error("Signup photo storage unavailable.");
  return key;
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
  if (data.length < 34 || data.length > 2 * maxPhotoBytes + 32 || row.consentVersion !== photoConsentVersion)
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

function equal(a: Buffer, b: Buffer) {
  return a.length === b.length && timingSafeEqual(a, b);
}

// The camera endpoint calls this only after consent and a successful server comparison.
// The first completion wins, including when the user chooses local-only completion.
export async function saveSignupPhotos(db: PrismaClient, userId: number, token: string, photos: Photos): Promise<boolean> {
  if (!signupPhotoStorageEnabled()) return false;
  const tokenHash = createHash("sha256").update(token).digest("hex");
  return db.$transaction(async tx => {
    const now = new Date();
    const where = { userId, user: {
      role: "USER" as const, accountStatus: "ACTIVE" as const, staffAssociation: null, chatReviewer: null,
      authSessions: { some: { tokenHash, expiresAt: { gt: now } } },
    } };
    const result = await tx.photoOnboarding.updateMany({
      where: { ...where, completedAt: null }, data: { completedAt: now },
    });
    if (!result.count) {
      // A network retry must never replace a previous pair or opt in retroactively.
      if (!await tx.photoOnboarding.findFirst({ where, select: { userId: true } })) return false;
      const prior = await tx.signupPhotoPair.findUnique({ where: { userId } });
      if (!prior) return false;
      const saved = openSignupPhotos(prior);
      try { return equal(saved.idPhoto, photos.idPhoto) && equal(saved.selfie, photos.selfie); }
      finally { saved.idPhoto.fill(0); saved.selfie.fill(0); }
    }
    const row = { userId, consentedAt: now, consentVersion: photoConsentVersion };
    await tx.signupPhotoPair.create({ data: { ...row, ciphertext: seal(row, photos) }, select: { userId: true } });
    return true;
  });
}
