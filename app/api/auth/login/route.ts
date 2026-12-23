import { registrationContact } from "@/lib/identity/registration-phone";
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

  // The shared signup/login form also sends a display name. It has no
  // authority. Never accept an account ID, role or session from this body.
  if (Object.keys(body).some((key) => !["email", "password", "name", "phone", "phoneConsent"].includes(key)) ||
      (body.name !== undefined && typeof body.name !== "string")) {
    return apiError("Provide a valid email and password.", 400);
  }
  const email = parseEmail(body.email);
  const password = parsePassword(body.password, 1);
  if (!email || !password) {
    return apiError("Provide a valid email and password.", 400);
  }

  const contact = registrationContact(request, body);
  if ("error" in contact) return apiError(contact.error, contact.status);
  const { phone } = contact;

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
