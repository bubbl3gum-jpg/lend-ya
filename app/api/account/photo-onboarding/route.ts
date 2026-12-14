import { currentSessionToken, getCurrentUser } from "@/lib/auth";
import { apiError, readJsonObject } from "@/lib/api-response";
import { authenticationLimit } from "@/lib/auth-rate-limit";
import { photoComparisonEnabled } from "@/lib/identity/professor-onboarding";
import { photoOnboardingOrigin, photoRequestAllowed, photoSessionStep, recordPhotoAcknowledgement } from "@/lib/identity/portrait-workspace";
import { existingReceipt, pairReceipt, photoKey, photoPermission, saveMatchedPair } from "@/lib/identity/account-photos";
import { checkPhotoPair, clearPair, readPhotoPair } from "@/lib/identity/photo-check";
import { prisma } from "@/lib/prisma";

const denied = () => apiError("Reopen the camera in this session.", 403);
const done = () => new Response(null, { status: 204, headers: { "Cache-Control": "private, no-store" } });
const unavailable = () => apiError("Could not save the photos. Try again.", 503);

export async function POST(request: Request) {
  const origin = photoOnboardingOrigin();
  if (!origin) return apiError("Unavailable.", 404);
  if (!photoRequestAllowed(request, origin)) return apiError("Use the application origin.", 403);
  const user = await getCurrentUser();
  const token = await currentSessionToken();
  if (!user || !token) return apiError("Sign in again.", 401);
  if (!await photoComparisonEnabled(user)) return denied();
  const step = photoSessionStep(user.id, token);
  try {
    const key = photoKey();
    if (!key) {
      // The isolated professor launcher retains only a completion time.
      const body = await readJsonObject(request);
      if (!body || Object.keys(body).length !== 1 || body.step !== step) return denied();
      return await recordPhotoAcknowledgement(prisma, user.id, token) ? done() : denied();
    }
    const permission = photoPermission(step, key)!;
    const input = await readPhotoPair(request, permission.step);
    if (!input) return denied();
    try {
      const receipt = pairReceipt(key, user.id, input);
      const prior = await existingReceipt(prisma, user.id);
      if (prior) return prior.receipt === receipt && prior.expiresAt > new Date() ? done() : denied();
      const limit = await authenticationLimit("photo", String(user.id));
      if (limit) return limit;
      const result = await checkPhotoPair(input, request.signal);
      if (result === "mismatch") return apiError("Please retake the photos.", 422);
      if (result === "busy" || result === "unavailable") return unavailable();
      try {
        return await saveMatchedPair(prisma, user.id, token, result, key, receipt, request.signal) ? done() : denied();
      } finally {
        clearPair(result);
      }
    } finally {
      key.fill(0);
      clearPair(input);
    }
  } catch {
    // Do not log request contents, image bytes, inference or storage errors.
    return unavailable();
  }
}
