import { createHmac, timingSafeEqual } from "node:crypto";
import type { Client } from "pg";

// Public challenge, keyed by two independent high-entropy secrets. No account
// data is needed to detect a mismatched service reference or a lost key.
export function serviceProof(env: NodeJS.ProcessEnv) {
  const phone = Buffer.from(env.REGISTRATION_PHONE_ENCRYPTION_KEY ?? "", "base64");
  const photo = Buffer.from(env.SIGNUP_PHOTO_KEY ?? "", "base64url");
  if (phone.length !== 32 || photo.length !== 32 || phone.equals(photo) ||
      phone.toString("base64") !== env.REGISTRATION_PHONE_ENCRYPTION_KEY ||
      photo.toString("base64url") !== env.SIGNUP_PHOTO_KEY ||
      phone.equals(Buffer.from(env.RECOVERY_EMAIL_ENCRYPTION_KEY ?? "", "base64")))
    throw new Error("Missing or invalid staging keys.");
  return createHmac("sha256", phone).update("staging-return-contact-v2").update(photo).digest();
}

export async function checkSharedKeys(client: Pick<Client, "query">, env: NodeJS.ProcessEnv) {
  const proof = serviceProof(env);
  await client.query(`
    CREATE TABLE IF NOT EXISTS manual_panel.staging_service_proof (
      singleton boolean PRIMARY KEY CHECK(singleton), proof bytea NOT NULL CHECK(octet_length(proof)=32)
    );
    REVOKE ALL ON manual_panel.staging_service_proof FROM PUBLIC, lendya_staging_app;
    GRANT SELECT ON manual_panel.staging_service_proof TO lendya_staging_app;
  `);
  await client.query(`
    INSERT INTO manual_panel.staging_service_proof SELECT true,$1
      WHERE NOT EXISTS (SELECT FROM manual_panel.registration_phone WHERE version=2)
    ON CONFLICT DO NOTHING`, [proof]);
  const { rows: [row] } = await client.query("SELECT proof FROM manual_panel.staging_service_proof");
  if (!row || !timingSafeEqual(row.proof, proof)) throw new Error("Check existing staging key bindings.");
}
