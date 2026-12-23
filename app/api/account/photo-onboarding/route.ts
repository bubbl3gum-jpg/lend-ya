import { currentSessionToken, getCurrentUser } from "@/lib/auth";
import { authenticationLimit } from "@/lib/auth-rate-limit";
import { apiError, readJsonObject } from "@/lib/api-response";
import { photoComparisonEnabled } from "@/lib/identity/professor-onboarding";
import { photoOnboardingOrigin, photoRequestAllowed, photoSessionStep, recordPhotoAcknowledgement } from "@/lib/identity/portrait-workspace";
import { matchedPhotos, photoForm } from "@/lib/identity/signup-photo-upload";
import {
  photoConsentVersion, registrationPhotosRequired, saveSignupPhotos, signupPhotoStorageEnabled, validAccountPhotoStep,
} from "@/lib/identity/signup-photos";
import { prisma } from "@/lib/prisma";

const done = () => new Response(null, { status: 204 });
const reopen = () => apiError("Reopen the camera in this session.", 403);

async function submit(request: Request) {
  const origin = photoOnboardingOrigin();
  const multipart = request.headers.get("content-type")?.toLowerCase().startsWith("multipart/") === true;
  if (!origin || (multipart && !signupPhotoStorageEnabled())) return apiError("Unavailable.", 404);
  if (!photoRequestAllowed(request, origin, multipart)) return apiError("Use the application origin.", 403);
  const user = await getCurrentUser();
  const token = await currentSessionToken();
  if (!user || !token) return apiError("Sign in again.", 401);
  const step = photoSessionStep(user.id, token);
  if (!multipart) {
    if (registrationPhotosRequired()) return apiError("A matched ID and selfie are required.", 403);
    const body = await readJsonObject(request);
    if (!body || Object.keys(body).length !== 1 || body.step !== step || !await photoComparisonEnabled(user)) return reopen();
    return await recordPhotoAcknowledgement(prisma, user.id, token) ? done() : reopen();
  }

  if (!await photoComparisonEnabled(user)) return reopen();
  const form = await photoForm(request, "account");
  if (!form || form.get("consent") !== photoConsentVersion) return apiError("Photo consent is required.", 400);
  const proof = form.get("step");
  if (typeof proof !== "string") return reopen();
  const accountStep = proof === step ? undefined : proof;
  if (accountStep !== undefined && !validAccountPhotoStep(accountStep, user.id, token)) return reopen();
  const onboarding = await prisma.photoOnboarding.findUnique({
    where: { userId: user.id }, select: { completedAt: true },
  });
  if (accountStep === undefined ? !onboarding : onboarding?.completedAt === null) return reopen();
  const limited = await authenticationLimit("signup-photo", String(user.id));
  if (limited) return limited;

  const photos = await matchedPhotos(form);
  if (!photos) return apiError("Retake both photos.", 422);
  try {
    if (request.signal.aborted) return reopen();
    if (!await saveSignupPhotos(prisma, user.id, token, photos, accountStep))
      return apiError("These photos could not be attached. Reload the page to check your account.", 409);
    return done();
  } finally {
    photos.idPhoto.fill(0);
    photos.selfie.fill(0);
  }
}

export async function POST(request: Request) {
  let response: Response;
  try { response = await submit(request); }
  catch { response = apiError("Photo setup unavailable. Please try again.", 503); }
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
