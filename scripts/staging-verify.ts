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
    configureStagingOnboarding(process.env);
    if (!await cameraAssetsReady()) throw new Error("Staging camera assets unavailable.");
  } finally {
    await prisma.$disconnect();
  }
}
