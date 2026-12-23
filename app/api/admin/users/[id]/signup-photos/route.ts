import { openRegistrationPhone } from "@/lib/identity/registration-phone";
import { knownStagingService } from "@/lib/staging-config";
import { verifiedStagingWorkspace } from "@/lib/staging-workspace";
import { AdminInputError } from "@/lib/admin/auth";
import { adminRecordId } from "@/lib/admin/query";
import { apiError, internalServerError, readJsonObject } from "@/lib/api-response";
import { currentSessionToken, getCurrentUser } from "@/lib/auth";
import { photoOnboardingOrigin, photoRequestAllowed } from "@/lib/identity/portrait-workspace";
import { openSignupPhotos, signupPhotoStorageEnabled } from "@/lib/identity/signup-photos";
import { prisma } from "@/lib/prisma";

async function review(request: Request, accountId: string) {
  const admin = await getCurrentUser();
  const token = await currentSessionToken();
  if (!admin || !token) return apiError("Sign in again.", 401);
  const userId = adminRecordId(accountId);
  if (admin.role !== "ADMIN" || admin.accountStatus !== "ACTIVE" || admin.id === userId)
    return apiError("Photo access denied.", 403);

  const origin = photoOnboardingOrigin();
  if (!origin || !signupPhotoStorageEnabled()) return apiError("Unavailable.", 404);
  if (!photoRequestAllowed(request, origin)) return apiError("Use the application origin.", 403);

  const body = await readJsonObject(request);
  if (!body || !Object.hasOwn(body, "viewerId") ||
      Object.keys(body).some(k => k !== "viewerId" && k !== "bookingId" && k !== "documentRequest"))
    return apiError("Invalid review request.", 400);
  if (body.viewerId !== admin.id) return apiError("Reopen the booking and try again.", 403);
  if (typeof body.bookingId !== "number" || !Number.isInteger(body.bookingId) ||
      body.bookingId < 1 || body.bookingId > 2147483647) return apiError("A booking is required.", 400);
  const bookingId = body.bookingId;
  const documents = body.documentRequest === "THEFT_DOCUMENTS";
  if ("documentRequest" in body && !documents) return apiError("Invalid review request.", 400);
  if (!knownStagingService()) return apiError("Review unavailable.", 404);

  return prisma.$transaction(async tx => {
    if (!await verifiedStagingWorkspace(tx)) return apiError("Review unavailable.", 404);
    // The database checks the session, reviewer, renter, outstanding case and
    // consent under lock. Audit and decryption must both succeed before release.
    const [review] = await tx.$queryRaw<{ phone: Uint8Array | null; photo: boolean }[]>`
      SELECT * FROM manual_panel.review_return_identity(
        ${token}::text,${admin.id}::int,${bookingId}::int,${userId}::int,
        ${documents ? "THEFT_DOCUMENTS" : "PHOTOS"}::text)`;
    if (!review) return apiError("Review unavailable.", 404);
    if (documents ? !review.phone || review.photo : review.phone || !review.photo)
      throw new Error("Private review returned unexpected fields.");
    const data = new FormData();
    if (review.phone) {
      const phone = openRegistrationPhone(userId, 2, review.phone);
      if (!phone) throw new Error("Private contact unavailable.");
      data.set("phone", phone);
    }
    if (!review.photo) return new Response(data);
    const [record] = await tx.$queryRaw<import("@prisma/client").SignupPhotoPair[]>`
      SELECT "userId","consentVersion","consentedAt",ciphertext FROM "SignupPhotoPair"
      WHERE "userId"=${userId} AND "consentedAt">clock_timestamp()-interval '720 hours'`;
    if (!record) throw new Error("Photo window elapsed.");
    const pair = openSignupPhotos(record);
    try {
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
