import { serviceProof } from "./staging-key-check";
import { registrationPhoneEnabled } from "../lib/identity/registration-phone";
import { globalChatEnabled } from "../lib/chat/config";
import { secret, ttlSeconds, checkInTtlSeconds, confirmationTtlSeconds } from "../lib/meetup/config";
import { stagingDatabaseBinding, verifiedStagingWorkspace } from "../lib/staging-workspace";
import { knownStagingService, primaryStagingOrigin, stagingOrigin } from "../lib/staging-config";
import { cameraAssetsReady, photoOnboardingOrigin } from "../lib/identity/portrait-workspace";

// Only the private staging web process enrolls new members automatically.
// Never derive the callback origin from an incoming request or a forwarded header.
export function configureStagingOnboarding(env: NodeJS.ProcessEnv) {
  if ((knownStagingService(env) || primaryStagingOrigin(env)) && !env.SIGNUP_PHOTO_KEY) {
    throw new Error("Staging signup photo storage unavailable.");
  }
  const origin = stagingOrigin(env);
  const configured = env.PHOTO_ONBOARDING_ORIGIN ?? origin;
  if (!origin || !configured || photoOnboardingOrigin({ ...env, PHOTO_ONBOARDING_ORIGIN: configured }) !== origin) {
    throw new Error("Face comparison must use the staging origin.");
  }
  env.PHOTO_ONBOARDING_ORIGIN = origin;
}

export async function verificationReady() {
  if (!knownStagingService() || !stagingDatabaseBinding() || process.env.STAGING_ADMIN_PASSWORD ||
      process.env.STAGING_OWNER_DATABASE_URL || process.env.RECOVERY_GMAIL_REFRESH_TOKEN) {
    throw new Error("Staging environment rejected.");
  }
  secret();
  ttlSeconds();
  checkInTtlSeconds();
  confirmationTtlSeconds();
  const { prisma } = await import("../lib/prisma");
  try {
    if (!await verifiedStagingWorkspace(prisma) || !await prisma.mrtStation.count()) {
      throw new Error("Staging setup incomplete.");
    }
    const [features] = await prisma.$queryRaw<{ ready: boolean }[]>`
      SELECT has_function_privilege('manual_panel.request_handoff(text,int,int,text,int,int,text,text,timestamp,timestamp)','EXECUTE')
        AND has_table_privilege('manual_panel.handoff_history','SELECT')
        AND NOT has_table_privilege('manual_panel.handoff_answer','INSERT,UPDATE,DELETE')
        AND has_function_privilege('manual_panel.return_case_status(text,int,int)', 'EXECUTE')
        AND has_function_privilege('manual_panel.record_return_case(text,int,int,text,text)', 'EXECUTE')
        AND NOT has_any_column_privilege('manual_panel.return_case_event', 'SELECT,INSERT,UPDATE')
        AND has_column_privilege('manual_panel.registration_phone','encrypted_phone','INSERT')
        AND has_column_privilege('manual_panel.registration_phone','version','INSERT')
        AND has_function_privilege('manual_panel.self_registration_phone(text,int,text)', 'EXECUTE')
        AND to_regprocedure('manual_panel.review_return_identity(text,int,int,int)') IS NULL
        AND has_function_privilege('manual_panel.review_return_identity(text,int,int,int,text)', 'EXECUTE')
        AND has_function_privilege('manual_panel.delete_record(text,int,text,int,timestamp,text,text)', 'EXECUTE')
        AND has_column_privilege('manual_panel.admin_deletion','target_id','SELECT')
        AND has_column_privilege('manual_panel.admin_deletion','kind','SELECT')
        AND NOT has_column_privilege('manual_panel.admin_deletion','audit_id','SELECT')
        AND 2=(SELECT count(*) FROM pg_trigger WHERE tgname='protect_deleted' AND tgenabled IN ('O','A')
          AND tgrelid IN ('public."User"'::regclass,'public."Listing"'::regclass))
        AND NOT has_any_column_privilege('manual_panel.admin_deletion','UPDATE,INSERT')
        AND NOT has_table_privilege('manual_panel.admin_deletion','DELETE')
        AND has_function_privilege('manual_panel.purge_expired_signup_photos()', 'EXECUTE')
        AND EXISTS (SELECT FROM information_schema.columns WHERE table_schema='manual_panel'
          AND table_name='attendance_queue' AND column_name='decision_ready')
        AND EXISTS (SELECT FROM pg_attribute WHERE attrelid='manual_panel.attendance_schedule'::regclass
          AND attname='decision_at' AND NOT attisdropped)
        AND NOT has_any_column_privilege('manual_panel.registration_phone','SELECT,UPDATE')
        AND NOT has_table_privilege('manual_panel.registration_phone','DELETE')
        AND EXISTS (SELECT FROM pg_policies WHERE schemaname='manual_panel'
          AND tablename='registration_phone' AND policyname='register_phone' AND cmd='INSERT')
        AND NOT EXISTS (SELECT FROM pg_policies WHERE schemaname='manual_panel'
          AND tablename='registration_phone' AND policyname='first_login_phone')
        AND row_security_active('manual_panel.registration_phone') AS ready`;
    if (!features?.ready) throw new Error("Staging private contact and case permissions incomplete.");
    if (!registrationPhoneEnabled()) throw new Error("Staging private contact key unavailable.");
    const [shared] = await prisma.$queryRaw<{ matches: boolean }[]>`
      SELECT proof=${serviceProof(process.env)}::bytea AS matches FROM manual_panel.staging_service_proof`;
    if (!shared?.matches) throw new Error("Staging keys differ between services.");
    console.log("Staging shared keys verified.");
    console.log("Staging return case permissions and private signup phone configuration verified.");
    if (process.env.SIGNUP_PHOTO_KEY !== undefined) {
      const key = process.env.SIGNUP_PHOTO_KEY;
      const [access] = await prisma.$queryRaw<{ ready: boolean }[]>`
        SELECT has_table_privilege('public."SignupPhotoPair"', 'SELECT')
          AND has_table_privilege('public."SignupPhotoPair"', 'INSERT')
          AND NOT has_table_privilege('public."SignupPhotoPair"', 'UPDATE, DELETE, TRUNCATE')
          AND EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'public."SignupPhotoPair"'::regclass
            AND confrelid = 'public."User"'::regclass AND contype = 'f' AND confdeltype = 'c') AS ready
      `;
      if (!access?.ready || !/^[\w-]{43}$/.test(key) || Buffer.from(key, "base64url").toString("base64url") !== key) {
        throw new Error("Staging signup photo storage unavailable.");
      }
    }
    if (globalChatEnabled()) {
      // Verify actual runtime privileges without reading or writing member data.
      const [grants] = await prisma.$queryRaw<{ ready: boolean }[]>`
        SELECT bool_and(has_table_privilege(relation, operation)) AS ready
        FROM (VALUES ('"Conversation"'), ('"ConversationParticipant"'), ('"ChatMessage"')) AS tables(relation)
        CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE')) AS operations(operation)
      `;
      if (!grants?.ready) throw new Error("Staging chat permissions incomplete.");
    }
    configureStagingOnboarding(process.env);
    if (!await cameraAssetsReady()) throw new Error("Staging camera assets unavailable.");
  } finally {
    await prisma.$disconnect();
  }
}
