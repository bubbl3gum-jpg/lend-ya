import { normalizeRegistrationPhone, registrationPhoneEnabled, registrationStart, storeRegistrationPhone } from "@/lib/identity/registration-phone";
import { startPhotoOnboarding } from "@/lib/identity/professor-onboarding";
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

export async function POST(request: Request): Promise<Response> {
  const invalidRequest = authenticationRequestError(request);
  if (invalidRequest) return invalidRequest;
  const body = await readJsonObject(request);
  if (!body) {
    return apiError("Request body must be a valid JSON object.", 400);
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

  const phone = body.phone == null || body.phone === "" ? null : normalizeRegistrationPhone(body.phone);
  if (body.phone != null && body.phone !== "" && !phone) {
    return apiError("Enter a Taiwan mobile number or use + and the country code.", 400);
  }
  if (phone && !registrationPhoneEnabled()) {
    return apiError("Private phone storage is unavailable. Leave the phone field blank to continue.", 503);
  }

  try {
    const limited = await authenticationLimit("register", email);
    if (limited) return limited;
    const credential = newSessionCredential();
    const user = await prisma.$transaction(async (transaction) => {
      const createdUser = await transaction.user.create({
        data: {
          name,
          email,
          passwordHash: await hashPassword(password),
          ...(phone ? { createdAt: await registrationStart(transaction) } : {}),
          role: "USER",
          verificationStatus: "UNVERIFIED",
        },
        select: safeUserSelect,
      });

      await startPhotoOnboarding(transaction, createdUser.id);
      if (phone) await storeRegistrationPhone(transaction, createdUser.id, phone);
      await persistSession(createdUser.id, credential, transaction);
      return createdUser;
    });

    await setSessionCookie(credential);
    return Response.json({ user }, { status: 201 });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return apiError("An account with this email already exists.", 409);
    }
    return internalServerError("POST /api/auth/register", error);
  }
}
