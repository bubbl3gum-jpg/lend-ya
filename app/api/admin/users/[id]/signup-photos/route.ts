import { createHash } from "node:crypto";
import { AdminInputError } from "@/lib/admin/auth";
import { adminRecordId } from "@/lib/admin/query";
import { apiError, internalServerError, readJsonObject } from "@/lib/api-response";
import { currentSessionToken, getCurrentUser } from "@/lib/auth";
import { photoOnboardingOrigin, photoRequestAllowed } from "@/lib/identity/portrait-workspace";
import { openSignupPhotos, signupPhotoStorageEnabled } from "@/lib/identity/signup-photos";
import { prisma } from "@/lib/prisma";

async function review(request: Request, accountId: string) {
  const origin = photoOnboardingOrigin();
  if (!origin || !signupPhotoStorageEnabled()) return apiError("Unavailable.", 404);
  if (!photoRequestAllowed(request, origin)) return apiError("Use the application origin.", 403);

  const admin = await getCurrentUser();
  const token = await currentSessionToken();
  if (!admin || !token) return apiError("Sign in again.", 401);
  const userId = adminRecordId(accountId);
  if (admin.role !== "ADMIN" || admin.accountStatus !== "ACTIVE" || admin.id === userId)
    return apiError("Photo access denied.", 403);

  const body = await readJsonObject(request);
  if (!body || Object.keys(body).length !== 2 ||
      (body.purpose !== "ACCOUNT_SECURITY" && body.purpose !== "IDENTITY_REVIEW"))
    return apiError("Choose a reason for this review.", 400);
  if (body.viewerId !== admin.id) return apiError("Reopen this account and try again.", 403);
  const purpose = body.purpose;
  const tokenHash = createHash("sha256").update(token).digest("hex");

  return prisma.$transaction(async tx => {
    // Lock role/status changes during the read. A stale admin page grants no access.
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${admin.id} FOR SHARE`;
    const session = await tx.authSession.findFirst({
      where: {
        tokenHash, userId: admin.id, expiresAt: { gt: new Date() },
        user: { role: "ADMIN", accountStatus: "ACTIVE" },
      },
      select: { id: true },
    });
    if (!session) return apiError("Photo access denied.", 403);

    const record = await tx.signupPhotoPair.findUnique({
      where: { userId, user: { role: "USER" } },
      select: { userId: true, consentedAt: true, consentVersion: true, ciphertext: true },
    });
    if (!record) return apiError("No saved signup photos for this account.", 404);

    // The response cannot leave the transaction unless this audit entry commits.
    await tx.adminAuditLog.create({
      data: {
        adminId: admin.id, action: "SIGNUP_PHOTOS_VIEWED", targetType: "USER",
        targetId: userId, reason: purpose, previousState: {}, newState: {},
      },
    });
    const pair = openSignupPhotos(record);
    try {
      const data = new FormData();
      data.set("consentedAt", record.consentedAt.toISOString());
      for (const key of ["idPhoto", "selfie"] as const) {
        const bytes = Uint8Array.from(pair[key]);
        data.set(key, new Blob([bytes], { type: "image/jpeg" }), key + ".jpg");
        bytes.fill(0);
      }
      return new Response(data);
    } finally {
      pair.idPhoto.fill(0);
      pair.selfie.fill(0);
    }
  });
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  let response: Response;
  try {
    response = await review(request, (await params).id);
  } catch (error) {
    response = error instanceof AdminInputError
      ? apiError(error.message, error.status)
      : internalServerError("Signup photo review", error);
  }
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Vary", "Cookie");
  response.headers.set("Cross-Origin-Resource-Policy", "same-origin");
  response.headers.set("X-Content-Type-Options", "nosniff");
  return response;
}
