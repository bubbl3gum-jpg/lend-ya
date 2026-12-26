import { apiError, internalServerError } from "@/lib/api-response";
import { readEvidenceBody } from "@/lib/booking-evidence";
import { RentalError } from "@/lib/rental-errors";
import { currentSessionToken, getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { primaryStagingService, stagingOrigin } from "@/lib/staging-config";
import { stagingLocationRequest } from "@/lib/meetup/managed-location";
import { verifiedStagingWorkspace } from "@/lib/staging-workspace";

export async function POST(request: Request) {
  try {
    const origin = stagingOrigin();
    if (
      !origin ||
      !primaryStagingService(process.env) ||
      !stagingLocationRequest(request, origin)
    )
      return apiError("Use the report form.", 403);
    const user = await getCurrentUser(),
      token = await currentSessionToken();
    if (
      !user ||
      !token ||
      user.accountStatus !== "ACTIVE" ||
      !(await verifiedStagingWorkspace(prisma))
    )
      return apiError("Sign in to continue.", 403);
    const { body, photos, hasPreparationCameraPhoto } =
      await readEvidenceBody(request);
    if (hasPreparationCameraPhoto || photos.length > 3)
      return apiError("Attach up to three report photos.", 400);
    const files = photos.map((p) => ({
      mime: p.mimeType,
      data: Buffer.from(p.data).toString("base64"),
    }));
    const { booking, revision, action, note, contact = "", confirmed } = body;
    if (
      typeof booking !== "number" ||
      !Number.isInteger(booking) ||
      booking <= 0 ||
      booking > 2147483647 ||
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision >= 2147483647 ||
      typeof action !== "string" ||
      typeof note !== "string" ||
      !note.trim() ||
      note.length > 2000 ||
      typeof contact !== "string" ||
      contact.length > 1000 ||
      (action === "REPORT" && !contact.trim())
    )
      return apiError("Check the required details.", 400);
    const [row] = await prisma.$queryRaw<{ result: string }[]>`
      SELECT manual_panel.submit_theft(${token},${user.id}::int,${booking}::int,${revision}::int,
      ${action},${note.trim()},${contact.trim()},${confirmed === true},${JSON.stringify(files)}::jsonb) AS result`;
    if (row.result === "limit")
      return apiError(
        "You can attach up to eight photos per case. Send a text update instead.",
        400,
      );
    if (row.result === "created") return Response.json({ saved: true });
    if (row.result === "invalid")
      return apiError("Check your statement and confirmation.", 400);
    if (row.result === "conflict")
      return apiError(
        "The case or booking has changed. Refresh before trying again.",
        409,
      );
    return apiError("You cannot perform this action.", 403);
  } catch (error) {
    if (error instanceof RentalError)
      return apiError(error.message, error.status);
    return internalServerError("POST theft reports", error);
  }
}
