import { photoKey, purgeExpiredPhotos } from "../lib/identity/account-photos";
import { globalChatEnabled } from "../lib/chat/config";
import { secret, ttlSeconds, checkInTtlSeconds, confirmationTtlSeconds } from "../lib/meetup/config";
import { stagingDatabaseBinding, verifiedStagingWorkspace } from "../lib/staging-workspace";
import { stagingOrigin } from "../lib/staging-config";
import { cameraAssetsReady, photoOnboardingOrigin } from "../lib/identity/portrait-workspace";

// Only the private staging web process enrolls new members automatically.
// Never derive the callback origin from an incoming request or a forwarded header.
export function configureStagingOnboarding(env: NodeJS.ProcessEnv) {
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
    if (globalChatEnabled()) {
      // Verify actual runtime privileges without reading or writing member data.
      const [grants] = await prisma.$queryRaw<{ ready: boolean }[]>`
        SELECT bool_and(has_table_privilege(relation, operation)) AS ready
        FROM (VALUES ('"Conversation"'), ('"ConversationParticipant"'), ('"ChatMessage"')) AS tables(relation)
        CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE')) AS operations(operation)
      `;
      if (!grants?.ready) throw new Error("Staging chat permissions incomplete.");
    }
    if (photoKey()) {
      const [access] = await prisma.$queryRaw<{ allowed: boolean }[]>`
        SELECT has_table_privilege('"AccountPhotoPair"', 'INSERT')
          AND has_column_privilege('"AccountPhotoPair"', 'receipt', 'SELECT')
          AND NOT has_column_privilege('"AccountPhotoPair"', 'card', 'SELECT')
          AND NOT has_column_privilege('"AccountPhotoPair"', 'selfie', 'SELECT')
          AND NOT has_any_column_privilege('"AccountPhotoPair"', 'UPDATE')
          AND row_security_active('"AccountPhotoPair"') AS allowed`;
      if (!access?.allowed) throw Error("Private photo permissions are unavailable.");
    }
    await purgeExpiredPhotos(prisma);
    configureStagingOnboarding(process.env);
    if (!await cameraAssetsReady()) throw new Error("Staging camera assets unavailable.");
  } finally {
    await prisma.$disconnect();
  }
}
