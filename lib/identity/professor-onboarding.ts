import "server-only";
import type { Prisma } from "@prisma/client";
import { currentSessionToken, type getCurrentUser } from "../auth";
import { prisma } from "../prisma";
import { cameraAssetsReady, photoOnboardingOrigin, photoSessionStep, photoWorkspaceReady, portraitAvailable } from "./portrait-workspace";

type Actor = Awaited<ReturnType<typeof getCurrentUser>>;

// Only invoked within the existing registration transaction.
export async function startPhotoOnboarding(tx: Prisma.TransactionClient, userId: number) {
  if (!photoOnboardingOrigin()) return;
  if (!await photoWorkspaceReady(tx)) throw new Error("Demo ownership check failed.");
  // Do not silently exempt a registration during a temporary asset outage.
  await tx.photoOnboarding.create({ data: { userId } });
}

export async function photoComparisonEnabled(user: Actor) {
  return await portraitAvailable(user, prisma) && await cameraAssetsReady();
}

export async function professorStep(user: Actor) {
  if (!user || !photoOnboardingOrigin() || !await photoComparisonEnabled(user)) return null;
  const step = await prisma.photoOnboarding.findUnique({ where: { userId: user.id } });
  if (!step || step.completedAt) return null;
  const token = await currentSessionToken();
  return token ? photoSessionStep(user.id, token) : null;
}
