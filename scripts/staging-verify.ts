import { globalChatEnabled } from "../lib/chat/config";
import { secret, ttlSeconds, checkInTtlSeconds, confirmationTtlSeconds } from "../lib/meetup/config";
import { stagingDatabaseBinding, verifiedStagingWorkspace } from "../lib/staging-workspace";
import { primaryStagingOrigin, stagingOrigin } from "../lib/staging-config";
import { cameraAssetsReady, photoOnboardingOrigin } from "../lib/identity/portrait-workspace";

// Only the private staging web process enrolls new members automatically.
// Never derive the callback origin from an incoming request or a forwarded header.
export function configureStagingOnboarding(env: NodeJS.ProcessEnv) {
  if (primaryStagingOrigin(env) && !env.SIGNUP_PHOTO_KEY) {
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
  if (!stagingDatabaseBinding() || process.env.STAGING_ADMIN_PASSWORD ||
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
