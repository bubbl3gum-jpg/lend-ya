import { secret, ttlSeconds, checkInTtlSeconds, confirmationTtlSeconds } from "../lib/meetup/config";
import { stagingDatabaseBinding, verifiedStagingWorkspace } from "../lib/staging-workspace";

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
  } finally {
    await prisma.$disconnect();
  }
}
