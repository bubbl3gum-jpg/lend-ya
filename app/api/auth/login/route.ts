import { normalizeRegistrationPhone, registrationPhoneEnabled } from "@/lib/identity/registration-phone";
import { stagingOrigin } from "@/lib/staging-config";
import { authenticationRequestError } from "@/lib/auth-request";
import { authenticationLimit } from "@/lib/auth-rate-limit";
import {
  apiError,
  internalServerError,
  readJsonObject,
} from "@/lib/api-response";
import {
  CredentialChangedError,
  createSession,
  verifyPassword,
} from "@/lib/auth";
import { createOwnedSupportSession } from "@/lib/support-staff-candidate/login";
import { prisma } from "@/lib/prisma";
import { parseEmail, parsePassword } from "@/lib/api-validation";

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

  const email = parseEmail(body.email);
  const password = parsePassword(body.password, 1);
  if (!email || !password) {
    return apiError("Provide a valid email and password.", 400);
  }

  let phone: string | undefined;
  if (body.phone != null && body.phone !== "") {
    const origin = stagingOrigin();
    if (!origin || !registrationPhoneEnabled()) {
      return apiError("Private phone storage is unavailable. Leave the phone field blank to continue.", 503);
    }
    if (request.headers.get("origin") !== origin || request.headers.get("host") !== new URL(origin).host ||
        (request.headers.has("sec-fetch-site") && request.headers.get("sec-fetch-site") !== "same-origin")) {
      return apiError("Sign in from the staging site to add a phone number.", 403);
    }
    const normalized = normalizeRegistrationPhone(body.phone);
    if (!normalized) return apiError("Enter a Taiwan mobile number or use + and the country code.", 400);
    phone = normalized;
  }

  try {
    const limited = await authenticationLimit("login", email);
    if (limited) return limited;
    const user = await prisma.user.findUnique({
      where: { email },
      select: { ...safeUserSelect, passwordHash: true },
    });

    const valid = await verifyPassword(
      password,
      user?.passwordHash ?? `scrypt$unregistered-account$${"0".repeat(128)}`,
    );
    if (!user || !valid) {
      return apiError("Invalid email or password.", 401);
    }

    if (
      process.env.NODE_ENV === "development" &&
      process.env.HUSTLEN_SUPPORT_STAFF_CANDIDATE === "owned-synthetic-only"
    )
      await createOwnedSupportSession(email, password);
    else await createSession(user.id, user.passwordHash, phone);
    return Response.json({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        verificationStatus: user.verificationStatus,
        createdAt: user.createdAt,
      },
    });
  } catch (error) {
    if (error instanceof CredentialChangedError)
      return apiError("Invalid email or password.", 401);
    return internalServerError("POST /api/auth/login", error);
  }
}
