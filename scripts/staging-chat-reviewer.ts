import type { Client } from "pg";
import { parseEmail } from "../lib/api-validation";
import { stagingOrigin } from "../lib/staging-config";

// One operator request for the existing bootstrap Admin on the primary staging
// service. The other web service shares the database but must never provision.
export function reviewerReleaseTarget(env: NodeJS.ProcessEnv) {
  return stagingOrigin(env) === "https://lendya-staging.up.railway.app" &&
    env.RAILWAY_PROJECT_ID === "a8c3d67d-3862-4a45-b0b7-19af6c7d498f" &&
    env.RAILWAY_ENVIRONMENT_ID === "40222e7d-7bc5-45a7-80f1-4652ded1149b" &&
    env.RAILWAY_SERVICE_ID === "3da417ce-89cb-4b21-b004-366c65c5adba";
}

const reason = "Founder-requested staging chat moderation test (primary service, release 1)";

/** Inside the owner's existing locked staging setup transaction, before bootstrap. */
export async function grantExistingStagingReviewer(owner: Client, configuredEmail: string | undefined) {
  const email = parseEmail(configuredEmail);
  if (!email) throw new Error("Missing staging Admin configuration.");
  const admin = await owner.query(
    `SELECT id FROM public."User"
     WHERE email=$1 AND role='ADMIN' AND "accountStatus"='ACTIVE' FOR UPDATE`, [email]);
  if (admin.rowCount !== 1) throw new Error("Expected an existing active staging Admin.");
  const id: number = admin.rows[0].id;

  // Never re-enable a revoked grant, even if its row was later removed.
  const created = await owner.query(`
    INSERT INTO public."ChatReviewer" ("userId",enabled)
    SELECT $1::integer,true WHERE NOT EXISTS (
      SELECT FROM public."AdminAuditLog" WHERE action='CHAT_REVIEWER_GRANT'
        AND "targetType"='USER' AND "targetId"=$1)
    ON CONFLICT ("userId") DO NOTHING`, [id]);
  if (created.rowCount === 1) {
    await owner.query(`
      INSERT INTO public."AdminAuditLog"
        ("adminId",action,"targetType","targetId",reason,"previousState","newState")
      VALUES ($1,'CHAT_REVIEWER_GRANT','USER',$1,$2,'{"chatReviewer":false}','{"chatReviewer":true}')`,
      [id, reason]);
  }
  return id;
}

/** Use the web login to verify committed state without reading any case or message. */
export async function verifyStagingReviewer(runtime: Client, id: number) {
  const result = await runtime.query(`
    SELECT EXISTS (
      SELECT FROM public."User" u JOIN public."ChatReviewer" r ON r."userId"=u.id
      WHERE u.id=$1 AND u.role='ADMIN' AND u."accountStatus"='ACTIVE' AND r.enabled
    ) AS enabled, EXISTS (
      SELECT FROM public."AdminAuditLog" WHERE "targetId"=$1 AND "targetType"='USER'
        AND action='CHAT_REVIEWER_GRANT' AND "newState"->>'chatReviewer'='true'
    ) AS audited`, [id]);
  return result.rows[0] as { enabled: boolean; audited: boolean };
}
