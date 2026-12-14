import type { Client } from "pg";
import { parseEmail } from "../lib/api-validation";
import { hashPassword } from "../lib/password";
import { stagingOrigin } from "../lib/staging-config";

/** Called by staging-database inside the project-bound, owner-only setup transaction. */
export async function provisionStagingAdmin(owner: Client) {
  const email = parseEmail(process.env.STAGING_ADMIN_EMAIL);
  const password = process.env.STAGING_ADMIN_PASSWORD;
  if (!email && !password && !process.env.STAGING_ADMIN_EMAIL) return;
  if (!stagingOrigin() || !email || !password || !/^[A-Za-z0-9_-]{32,128}$/.test(password) ||
      password === process.env.STAGING_ACCESS_PASSWORD) {
    throw new Error("Invalid staging Admin bootstrap configuration.");
  }
  const { rows } = await owner.query(
    'SELECT id, email, role, "accountStatus" FROM public."User" WHERE role = $1 OR email = $2 FOR UPDATE',
    ["ADMIN", email],
  );
  if (rows.length) {
    // Never adopt a pre-registered user, change their password or re-enable revoked Admin access.
    if (rows.length === 1 && rows[0].email === email && rows[0].role === "ADMIN" &&
        rows[0].accountStatus === "ACTIVE") return;
    throw new Error("Existing account conflicts with staging bootstrap.");
  }
  // Allow initial provisioning only, before the staging workspace has any users.
  const result = await owner.query(
    'INSERT INTO public."User" (name, email, "passwordHash", role, "updatedAt") ' +
      'SELECT $1, $2, $3, $4, CURRENT_TIMESTAMP WHERE NOT EXISTS (SELECT 1 FROM public."User") RETURNING id',
    ["Staging Admin", email, await hashPassword(password), "ADMIN"],
  );
  if (result.rowCount !== 1) throw new Error("Staging bootstrap requires a fresh workspace.");
  console.log("Created the initial staging Admin during owner provisioning.");
}
