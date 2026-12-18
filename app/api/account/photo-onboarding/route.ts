import sharp from "sharp";
import { currentSessionToken, getCurrentUser } from "@/lib/auth";
import { authenticationLimit } from "@/lib/auth-rate-limit";
import { apiError, readJsonObject } from "@/lib/api-response";
import { photoComparisonEnabled } from "@/lib/identity/professor-onboarding";
import { photoOnboardingOrigin, photoRequestAllowed, photoSessionStep, recordPhotoAcknowledgement } from "@/lib/identity/portrait-workspace";
import { photoDocuments } from "@/lib/identity/practice-camera-frames";
import {
  maxPhotoBytes, photoConsentVersion, saveSignupPhotos, signupPhotoStorageEnabled, validAccountPhotoStep,
} from "@/lib/identity/signup-photos";
import { confirmSignupPortraits } from "@/lib/identity/signup-photo-match";
import { prisma } from "@/lib/prisma";

const maxBody = 2 * maxPhotoBytes + 8192;
const fields = ["step", "consent", "kind", "vertical", "idPhoto", "selfie"];
const done = () => new Response(null, { status: 204 });
const reopen = () => apiError("Reopen the camera in this session.", 403);

// Bound the stream even when the client omits or understates Content-Length.
async function photoForm(request: Request) {
  if (!request.body || Number(request.headers.get("content-length")) > maxBody) return null;
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBody) { await reader.cancel(); return null; }
      parts.push(value);
    }
    const raw = Buffer.concat(parts);
    try {
      const form = await new Response(raw, { headers: { "Content-Type": request.headers.get("content-type")! } }).formData();
      if ([...form.keys()].length !== fields.length || !fields.every(name => form.has(name))) return null;
      return form;
    } finally { raw.fill(0); }
  } catch { return null; }
  finally { reader.releaseLock(); }
}

// Accept only a decoded camera frame. Strip metadata, filenames and trailing data
// before either the model or storage sees it.
async function cameraJPEG(value: FormDataEntryValue | null) {
  if (!value || typeof value === "string" || value.type !== "image/jpeg" || !value.size || value.size > maxPhotoBytes) return null;
  const input = Buffer.from(await value.arrayBuffer());
  try {
    if (input[0] !== 0xff || input[1] !== 0xd8) return null;
    const frame = sharp(input, { limitInputPixels: 1600 * 1200, failOn: "warning" });
    const { format, width, height } = await frame.metadata();
    if (format !== "jpeg" || width < 800 || width > 1600 || height < 600 || height > 1200 ||
        Math.abs(width * 3 - height * 4) > 4) return null;
    const cleaned = await frame.jpeg({ quality: 94 }).toBuffer();
    if (cleaned.length <= maxPhotoBytes) return cleaned;
    cleaned.fill(0);
    return null;
  } catch { return null; }
  finally { input.fill(0); }
}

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
    const body = await readJsonObject(request);
    if (!body || Object.keys(body).length !== 1 || body.step !== step || !await photoComparisonEnabled(user)) return reopen();
    return await recordPhotoAcknowledgement(prisma, user.id, token) ? done() : reopen();
  }

  if (!await photoComparisonEnabled(user)) return reopen();
  const form = await photoForm(request);
  if (!form || form.get("consent") !== photoConsentVersion) return apiError("Photo consent is required.", 400);
  const proof = form.get("step");
  if (typeof proof !== "string") return reopen();
  const accountStep = proof === step ? undefined : proof;
  if (accountStep !== undefined && !validAccountPhotoStep(accountStep, user.id, token)) return reopen();
  const kind = photoDocuments.find(value => value === form.get("kind"));
  const vertical = form.get("vertical");
  if (!kind || (vertical !== "true" && vertical !== "false") || (vertical === "true" && kind !== "student"))
    return apiError("Invalid document framing.", 400);
  const onboarding = await prisma.photoOnboarding.findUnique({
    where: { userId: user.id }, select: { completedAt: true },
  });
  if (accountStep === undefined ? !onboarding : onboarding?.completedAt === null) return reopen();
  const limited = await authenticationLimit("signup-photo", String(user.id));
  if (limited) return limited;

  const idPhoto = await cameraJPEG(form.get("idPhoto"));
  const selfie = await cameraJPEG(form.get("selfie"));
  try {
    if (!idPhoto || !selfie || !await confirmSignupPortraits(idPhoto, selfie, kind, vertical === "true"))
      return apiError("Retake both photos.", 422);
    if (request.signal.aborted) return reopen();
    if (!await saveSignupPhotos(prisma, user.id, token, { idPhoto, selfie }, accountStep))
      return apiError("These photos could not be attached. Reload the page to check your account.", 409);
    return done();
  } finally {
    idPhoto?.fill(0);
    selfie?.fill(0);
  }
}

export async function POST(request: Request) {
  let response: Response;
  try { response = await submit(request); }
  catch { response = apiError("Photo setup unavailable. Please try again.", 503); }
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
