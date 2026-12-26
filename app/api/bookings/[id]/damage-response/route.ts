import { attachVideos } from "@/lib/handoff-videos";
import { getCurrentUser, currentSessionToken } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { parsePathId } from "@/lib/api-validation";
import { readEvidenceBody } from "@/lib/booking-evidence";
import { RentalError } from "@/lib/rental-errors";
import { rentalFailure } from "@/lib/rental-route";
import { primaryStagingService, stagingOrigin } from "@/lib/staging-config";
import { stagingLocationRequest } from "@/lib/meetup/managed-location";
import { verifiedStagingWorkspace } from "@/lib/staging-workspace";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await getCurrentUser(),
      token = await currentSessionToken(),
      id = parsePathId((await params).id);
    const origin = stagingOrigin();
    if (
      !user ||
      !token ||
      !id ||
      !origin ||
      !primaryStagingService(process.env) ||
      !stagingLocationRequest(request, origin) ||
      !(await verifiedStagingWorkspace(prisma))
    )
      throw new RentalError("Use the booking page to respond.", 403);
    const { body, photos, hasPreparationCameraPhoto } =
      await readEvidenceBody(request, true);
    const { position, offer, explanation } = body;
    if (
      hasPreparationCameraPhoto ||
      typeof position !== "string" ||
      typeof explanation !== "string" ||
      !explanation.trim() ||
      explanation.length > 2000 ||
      (position === "COUNTER"
        ? typeof offer !== "string" || !/^\d{1,10}(?:\.\d{1,2})?$/.test(offer)
        : offer !== null)
    )
      throw new RentalError("Check your response and proposed amount.", 400);
    await prisma.$transaction(async (tx) => {
      const participant =
        await tx.$queryRaw`SELECT id FROM "Booking" WHERE id=${id} AND "renterId"=${user.id} AND status='DISPUTED' FOR UPDATE`;
      if (!Array.isArray(participant) || !participant.length)
        throw new RentalError("This response is unavailable.", 403);
      await attachVideos(tx, id, user.id, "DAMAGE_RESPONSE", body.videoIds);
      const ids: string[] = [];
      for (const photo of photos) {
        const saved = await tx.bookingEvidencePhoto.create({
          data: {
            bookingId: id,
            uploaderId: user.id,
            stage: "RETURN_BORROWER",
            ...photo,
          },
          select: { id: true },
        });
        ids.push(saved.id);
      }
      const [result] = await tx.$queryRaw<
        { ok: boolean }[]
      >`SELECT manual_panel.reply_damage(
        ${token},${user.id}::int,${id}::int,${position},${offer}::numeric,${explanation.trim()},${ids}::text[]) AS ok`;
      if (!result.ok)
        throw new RentalError(
          "Check the proposed amount or refresh to see whether responses are still open.",
        );
    });
    return Response.json({ saved: true });
  } catch (error) {
    return rentalFailure(error, "Damage response");
  }
}
