import { getCurrentUser } from "@/lib/auth";
import { apiError, readJsonObject } from "@/lib/api-response";
import { professorStep } from "@/lib/identity/professor-onboarding";
import { prisma } from "@/lib/prisma";

export async function POST(request: Request) {
  const origin = process.env.PROFESSOR_DEMO_ORIGIN;
  if (process.env.NODE_ENV !== "development" || !origin) return apiError("Unavailable.", 404);
  if (request.headers.get("origin") !== origin || request.headers.get("host") !== new URL(origin).host ||
      request.headers.get("content-type") !== "application/json")
    return apiError("Use the local demo.", 403);
  const user = await getCurrentUser();
  if (!user) return apiError("Sign in again.", 401);
  const step = await professorStep(user, true);
  const body = await readJsonObject(request);
  if (!step || !body || Object.keys(body).length !== 1 || body.step !== step)
    return apiError("Reopen the exercise in the current session.", 403);

  // Only remembers that this browser reported finishing the walkthrough.
  // No recognition result, image, template, score, or identity status is stored.
  await prisma.$executeRaw`UPDATE manual_panel.onboarding SET completed_at = clock_timestamp()
    WHERE user_id = ${user.id} AND completed_at IS NULL`;
  return new Response(null, { status: 204, headers: { "Cache-Control": "private, no-store" } });
}
