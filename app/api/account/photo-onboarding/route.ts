import { currentSessionToken, getCurrentUser } from "@/lib/auth";
import { apiError, readJsonObject } from "@/lib/api-response";
import { photoComparisonEnabled } from "@/lib/identity/professor-onboarding";
import { photoOnboardingOrigin, photoRequestAllowed, photoSessionStep, recordPhotoAcknowledgement } from "@/lib/identity/portrait-workspace";
import { prisma } from "@/lib/prisma";

export async function POST(request: Request) {
  const origin = photoOnboardingOrigin();
  if (!origin) return apiError("Unavailable.", 404);
  if (!photoRequestAllowed(request, origin)) return apiError("Use the application origin.", 403);
  const body = await readJsonObject(request);
  const user = await getCurrentUser();
  const token = await currentSessionToken();
  if (!user || !token) return apiError("Sign in again.", 401);
  if (!body || Object.keys(body).length !== 1 || body.step !== photoSessionStep(user.id, token) ||
      !await photoComparisonEnabled(user)) return apiError("Reopen the camera in this session.", 403);

  if (!await recordPhotoAcknowledgement(prisma, user.id, token))
    return apiError("Reopen the camera in this session.", 403);
  return new Response(null, { status: 204, headers: { "Cache-Control": "private, no-store" } });
}
