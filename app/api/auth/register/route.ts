import { signupContactConfig, signupContactsRequired, verifiedSignupContacts } from "@/lib/identity/signup-contacts";
import { startPhotoOnboarding } from "@/lib/identity/professor-onboarding";
import { photoOnboardingOrigin, photoRequestAllowed } from "@/lib/identity/portrait-workspace";
import { matchedPhotos, photoForm } from "@/lib/identity/signup-photo-upload";
import {
  completePhotoRegistration, registrationConsentVersion, registrationPhotosRequired, signupPhotoStorageEnabled,
  type Photos,
} from "@/lib/identity/signup-photos";
import { authenticationRequestError } from "@/lib/auth-request";
import { authenticationLimit } from "@/lib/auth-rate-limit";
import { Prisma } from "@prisma/client";
import {
  apiError,
  internalServerError,
  readJsonObject,
} from "@/lib/api-response";
import {
  hashPassword,
  newSessionCredential,
  persistSession,
  setSessionCookie,
} from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  parseEmail,
  parsePassword,
  parseRequiredString,
} from "@/lib/api-validation";

const safeUserSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  verificationStatus: true,
  createdAt: true,
} as const;

async function register(request: Request): Promise<Response> {
  let body: Record<string, unknown>;
  let form: FormData | null = null;
  const contacts = signupContactsRequired();
  if (registrationPhotosRequired() || contacts) {
    const origin = photoOnboardingOrigin();
    if (!origin || !signupPhotoStorageEnabled()) return apiError("Photo signup is unavailable. Try again later.", 503);
    if (!photoRequestAllowed(request, origin, true)) return apiError("Use the signup camera on this site.", 403);
    form = await photoForm(request, contacts ? "registration-with-contacts" : "registration");
    if (!form || form.get("consent") !== registrationConsentVersion)
      return apiError("Agree to save your ID photo and selfie before signing up.", 400);
    body = { name: form.get("name"), email: form.get("email"), password: form.get("password") };
  } else {
    const invalidRequest = authenticationRequestError(request);
    if (invalidRequest) return invalidRequest;
    const json = await readJsonObject(request);
    if (!json) return apiError("Request body must be a valid JSON object.", 400);
    body = json;
  }

  const name = parseRequiredString(body.name, 120);
  const email = parseEmail(body.email);
  const password = parsePassword(body.password, 8);
  if (!name || !email || !password) {
    return apiError(
      "Provide a name (up to 120 characters), valid email, and password between 8 and 128 characters.",
      400,
    );
  }

  const config = contacts ? await signupContactConfig(prisma) : null;
  if (contacts && !config) return apiError("Contact verification unavailable.", 503);
  const saveContacts = config && verifiedSignupContacts(config, email, form?.get("phone"), form?.get("contactProof"));
  if (contacts && !saveContacts) return apiError("Verify both contact details again.", 403);

  const limited = await authenticationLimit("register", email);
  if (limited) return limited;
  // No reusable face-match receipt. Recheck the two actual images on each
  // request and use that result only for the account in this transaction.
  let photos: Photos | null = null;
  try {
    if (form) {
      try {
        photos = await matchedPhotos(form);
      } catch {
        return apiError("Photo comparison is unavailable. Try again shortly.", 503);
      }
      if (!photos) return apiError("Retake both photos.", 422);
    }
    const passwordHash = await hashPassword(password);
    request.signal.throwIfAborted();
    const credential = newSessionCredential();
    const user = await prisma.$transaction(async (transaction) => {
      const createdUser = await transaction.user.create({
        data: {
          name,
          email,
          passwordHash,
          role: "USER",
          verificationStatus: "UNVERIFIED",
        },
        select: safeUserSelect,
      });

      await startPhotoOnboarding(transaction, createdUser.id);
      if (photos) await completePhotoRegistration(transaction, createdUser.id, photos);
      if (saveContacts) await saveContacts(transaction, createdUser.id);
      await persistSession(createdUser.id, credential, transaction);
      request.signal.throwIfAborted();
      return createdUser;
    });

    await setSessionCookie(credential);
    return Response.json({ user }, { status: 201 });
  } finally {
    photos?.idPhoto.fill(0);
    photos?.selfie.fill(0);
  }
}

export async function POST(request: Request): Promise<Response> {
  let response: Response;
  try {
    response = await register(request);
  } catch (error) {
    response = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002"
      ? apiError("An account with this email already exists.", 409)
      : internalServerError("POST /api/auth/register", error);
  }
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
