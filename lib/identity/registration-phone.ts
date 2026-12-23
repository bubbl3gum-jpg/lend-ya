import { createCipheriv, hkdfSync, randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { primaryStagingService } from "../staging-config";
import { stagingDatabaseBinding, verifiedStagingWorkspace } from "../staging-workspace";

// This is a self-reported contact, never an identifier or proof of ownership.
export function normalizeRegistrationPhone(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 32) return null;
  const number = value.replace(/[ -]/g, "");
  if (/^09[0-9]{8}$/.test(number)) return "+886" + number.slice(1);
  return /^\+[1-9][0-9]{7,14}$/.test(number) ? number : null;
}

function registrationKey(env: NodeJS.ProcessEnv) {
  const encoded = env.RECOVERY_EMAIL_ENCRYPTION_KEY ?? "";
  const root = Buffer.from(encoded, "base64");
  if (root.length !== 32 || root.toString("base64") !== encoded) return null;
  // Independent from the email outbox encryption key. Retain the original
  // secret for this version when planning future rotations.
  return Buffer.from(hkdfSync("sha256", root, "hustlen-staging", "registration-phone:v1", 32));
}

export function registrationPhoneEnabled(env = process.env): boolean {
  return primaryStagingService(env) && !!stagingDatabaseBinding(env) &&
    !env.STAGING_OWNER_DATABASE_URL && !!registrationKey(env);
}

// Prisma can fill a default timestamp from the web clock after hashing the
// password. Use the exact millisecond checked by the new-account INSERT policy.
export async function registrationStart(tx: Prisma.TransactionClient) {
  const [time] = await tx.$queryRaw<{ started: Date }[]>`
    SELECT (transaction_timestamp() AT TIME ZONE 'UTC')::timestamp(3) AS started`;
  return time.started;
}

async function encryptedContact(tx: Prisma.TransactionClient, userId: number, phone: string) {
  const key = registrationKey(process.env);
  if (!key || normalizeRegistrationPhone(phone) !== phone || !await verifiedStagingWorkspace(tx)) {
    throw new Error("Private contact storage unavailable.");
  }
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(`registration-phone:v1:${userId}`));
  const encrypted = Buffer.concat([cipher.update(phone, "ascii"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
}

export async function storeRegistrationPhone(tx: Prisma.TransactionClient, userId: number, phone: string) {
  const payload = await encryptedContact(tx, userId, phone);
  await tx.$executeRaw`INSERT INTO manual_panel.registration_phone (user_id, encrypted_phone)
    VALUES (${userId}, ${payload})`;
}

// The user ID comes from the password-verified session. Never look up a
// number, overwrite a prior entry, or disclose whether a contact exists.
export async function addFirstLoginPhone(tx: Prisma.TransactionClient, userId: number, phone: string) {
  const payload = await encryptedContact(tx, userId, phone);
  await tx.$executeRaw`INSERT INTO manual_panel.registration_phone (user_id, encrypted_phone)
    SELECT u.id, ${payload} FROM public."User" u
    WHERE u.id = ${userId} AND u.role = 'USER' AND u."accountStatus" = 'ACTIVE'
      AND NOT EXISTS (SELECT FROM public."StaffAccountAssociation" a WHERE a."userId" = u.id)
      AND NOT EXISTS (SELECT FROM public."ChatReviewer" r WHERE r."userId" = u.id)
    ON CONFLICT DO NOTHING`;
}
