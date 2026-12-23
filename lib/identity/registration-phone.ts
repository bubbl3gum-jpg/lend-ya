import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { knownStagingService, primaryStagingService, stagingOrigin } from "../staging-config";
import { stagingDatabaseBinding, verifiedStagingWorkspace } from "../staging-workspace";

// This is a self-reported contact, never an identifier or proof of ownership.
export function normalizeRegistrationPhone(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 32) return null;
  const number = value.replace(/[ -]/g, "");
  if (/^09[0-9]{8}$/.test(number)) return "+886" + number.slice(1);
  return /^\+[1-9][0-9]{7,14}$/.test(number) ? number : null;
}

const phoneConsentVersion = "unresolved-return-v1";

function registrationKey(env: NodeJS.ProcessEnv) {
  // Both sites can share a dedicated phone key. A malformed configured value
  // must never cause a silent switch back to the legacy derivation.
  const dedicated = env.REGISTRATION_PHONE_ENCRYPTION_KEY;
  const mail = env.RECOVERY_EMAIL_ENCRYPTION_KEY ?? "";
  const encoded = dedicated ?? mail;
  const root = Buffer.from(encoded, "base64");
  if (root.length !== 32 || root.toString("base64") !== encoded) return null;
  if (dedicated !== undefined) return root.equals(Buffer.from(mail, "base64")) ? null : root;
  // Existing primary installations may still use their original subkey.
  // Preview must never derive a phone key from mail credentials.
  if (knownStagingService(env) && !primaryStagingService(env)) return null;
  return Buffer.from(hkdfSync("sha256", root, "hustlen-staging", "registration-phone:v1", 32));
}

export function registrationPhoneEnabled(env = process.env): boolean {
  return knownStagingService(env) && !!stagingDatabaseBinding(env) &&
    !env.STAGING_OWNER_DATABASE_URL && !!registrationKey(env);
}

// Missing keys or an invalid deployment binding must never make contact
// storage optional for a staging signup.
export function signupPhoneMode(env = process.env) {
  if (env.LENDYA_STAGING !== "1") return "off";
  return registrationPhoneEnabled(env) ? "required" : "unavailable";
}

export function signupContact(request: Request, body: Record<string, unknown>, env = process.env) {
  const mode = signupPhoneMode(env);
  if (mode === "unavailable") return { error: "Private phone storage is unavailable. Try again later.", status: 503 };
  if (mode === "required" && (body.phone == null || body.phone === "")) {
    return { error: "Enter a phone number to create your account.", status: 400 };
  }
  return registrationContact(request, body, env);
}

// Existing users may still sign in without adding a contact.
// Phone numbers never identify an account or replace sign-in credentials.
export function registrationContact(request: Request, body: Record<string, unknown>, env = process.env):
  { phone?: string } | { error: string; status: number } {
  if (body.phone == null || body.phone === "") {
    return body.phoneConsent == null ? {} : { error: "Enter a phone number or remove the phone consent.", status: 400 };
  }
  const phone = normalizeRegistrationPhone(body.phone);
  if (!phone) return { error: "Enter a Taiwan mobile number or use + and the country code.", status: 400 };
  if (body.phoneConsent !== phoneConsentVersion) {
    return { error: "Agree to the private use of this number.", status: 400 };
  }
  const origin = stagingOrigin(env);
  if (!origin || !registrationPhoneEnabled(env)) {
    return { error: "Private phone storage is unavailable. Try again later.", status: 503 };
  }
  if (request.headers.get("origin") !== origin || request.headers.get("host") !== new URL(origin).host ||
      new URL(request.url).search || (request.headers.has("sec-fetch-site") && request.headers.get("sec-fetch-site") !== "same-origin")) {
    return { error: "Use the staging site to add a phone number.", status: 403 };
  }
  return { phone };
}

// Prisma can fill a default timestamp from the web clock after hashing the
// password. Use the exact millisecond checked by the new-account INSERT policy.
export async function registrationStart(tx: Prisma.TransactionClient) {
  const [time] = await tx.$queryRaw<{ started: Date }[]>`
    SELECT (transaction_timestamp() AT TIME ZONE 'UTC')::timestamp(3) AS started`;
  return time.started;
}

// Version 2 attests to the separate unresolved-return consent. Bind it to
// the ciphertext so changing a legacy row's version cannot confer consent.
const associatedData = (userId: number) => Buffer.from(`registration-phone:v2:${userId}`);

async function encryptedContact(tx: Prisma.TransactionClient, userId: number, phone: string) {
  const key = registrationKey(process.env);
  if (!key || normalizeRegistrationPhone(phone) !== phone || !await verifiedStagingWorkspace(tx)) {
    throw new Error("Private contact storage unavailable.");
  }
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(associatedData(userId));
  const encrypted = Buffer.concat([cipher.update(phone, "ascii"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
}

// Called only on the server after case eligibility, investigator permission
// and audit have been checked. Unsupported versions remain private.
export function openRegistrationPhone(userId: number, version: number, payload: Uint8Array): string | null {
  if (version !== 2 || !Number.isSafeInteger(userId) || userId < 1 ||
      payload.length < 37 || payload.length > 44 || !registrationPhoneEnabled()) return null;
  const key = registrationKey(process.env);
  if (!key) return null;
  const decipher = createDecipheriv("aes-256-gcm", key, payload.subarray(0, 12));
  decipher.setAAD(associatedData(userId));
  decipher.setAuthTag(payload.subarray(12, 28));
  const plain = decipher.update(payload.subarray(28));
  try {
    decipher.final();
    const phone = plain.toString("utf8");
    return normalizeRegistrationPhone(phone) === phone ? phone : null;
  } catch { return null; }
  finally { plain.fill(0); }
}

export async function storeRegistrationPhone(tx: Prisma.TransactionClient, userId: number, phone: string) {
  const payload = await encryptedContact(tx, userId, phone);
  const inserted = await tx.$executeRaw`INSERT INTO manual_panel.registration_phone (user_id, encrypted_phone, version)
    VALUES (${userId}, ${payload}, 2)`;
  if (inserted !== 1) throw new Error("Private contact storage unavailable.");
}

// The user ID comes from the password-verified session. Never look up a
// number, overwrite a prior entry, or disclose whether a contact exists.
export async function addFirstLoginPhone(tx: Prisma.TransactionClient, userId: number, phone: string) {
  const payload = await encryptedContact(tx, userId, phone);
  await tx.$executeRaw`INSERT INTO manual_panel.registration_phone (user_id, encrypted_phone, version)
    SELECT u.id, ${payload}, 2 FROM public."User" u
    WHERE u.id = ${userId} AND u.role = 'USER' AND u."accountStatus" = 'ACTIVE'
      AND NOT EXISTS (SELECT FROM public."StaffAccountAssociation" a WHERE a."userId" = u.id)
      AND NOT EXISTS (SELECT FROM public."ChatReviewer" r WHERE r."userId" = u.id)
    ON CONFLICT DO NOTHING`;
}
