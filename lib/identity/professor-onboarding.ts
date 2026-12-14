import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { currentSessionToken, getCurrentUser } from "../auth";
import { prisma } from "../prisma";
import { portraitPracticeAvailable } from "./portrait-workspace";
import { ownsProfessorWorkspace } from "../professor-workspace";

function enabled() {
  return process.env.NODE_ENV === "development" &&
    process.env.HUSTLEN_PROFESSOR_ONBOARDING === "once" &&
    process.env.HUSTLEN_PORTRAIT_PRACTICE === "owned-sample-card" &&
    /^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(process.env.PROFESSOR_DEMO_ORIGIN ?? "");
}

// Record only the new signup. Existing participants never acquire a pending step.
export async function startProfessorOnboarding(tx: Prisma.TransactionClient, id: number) {
  if (!enabled()) return;
  if (!await ownsProfessorWorkspace(tx)) throw new Error("Demo ownership check failed.");
  await tx.$executeRaw`INSERT INTO manual_panel.onboarding(user_id) VALUES (${id})`;
}

type Actor = NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>;

// This is a UI exercise, never an authentication, trust, or rental permission.
// Bind the UI acknowledgement to the account that actually opened the camera.
export async function professorStep(user: Actor | null, includeCompleted = false) {
  if (!enabled() || !user || !await portraitPracticeAvailable(user, prisma)) return null;
  const [step] = await prisma.$queryRaw<{ pending: boolean }[]>`
    SELECT completed_at IS NULL AS pending FROM manual_panel.onboarding WHERE user_id = ${user.id}`;
  if (!step || (!step.pending && !includeCompleted)) return null;
  const token = await currentSessionToken();
  if (!token) return null;
  return createHash("sha256").update("demo-onboarding-v1:" + user.id + ":" + token).digest("hex");
}
