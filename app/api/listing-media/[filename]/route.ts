import { listingMediaResponse } from "@/lib/listing-media-response";
import { open } from "node:fs/promises";
import path from "node:path";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { apiError, internalServerError } from "@/lib/api-response";

type MediaContext = { params: Promise<{ filename: string }> };

function isMissingFile(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function openListingFile(filename: string) {
  try {
    return await open(path.join(process.cwd(), "storage", "listings", filename), "r");
  } catch (error) {
    if (!isMissingFile(error)) throw error;
    return open(path.join(process.cwd(), "public", "uploads", "listings", filename), "r");
  }
}

async function getListingMedia(request: Request, { params }: MediaContext) {
  const { filename } = await params;
  if (
    !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\.(jpg|png|webp|mp4|webm)$/.test(
      filename,
    )
  )
    return apiError("Media file not found.", 404);
  // One database round trip per image or video range, with the visibility
  // checks and file metadata read in the same snapshot. Never cache this.
  const [media] = await prisma.$queryRaw<{
    mimeType: string;
    id: number;
    ownerId: number;
    visible: boolean;
  }[]>`
    SELECT m."mimeType", l.id, l."ownerId",
      (l.status = 'ACTIVE' AND NOT l."adminRestricted" AND u."accountStatus" = 'ACTIVE') AS visible
    FROM "ListingMedia" m
      JOIN "Listing" l ON l.id = m."listingId"
      JOIN "User" u ON u.id = l."ownerId"
    WHERE m.url IN (${`/api/listing-media/${filename}`}, ${`/uploads/listings/${filename}`})
    LIMIT 1
  `;
  if (!media) return apiError("Media file not found.", 404);
  if (!media.visible) {
    const user = await getCurrentUser();
    const authorized =
      user &&
      (user.id === media.ownerId ||
        (user.role === "ADMIN" && user.accountStatus === "ACTIVE") ||
        (await prisma.booking.count({
          where: {
            listingId: media.id,
            OR: [{ ownerId: user.id }, { renterId: user.id }],
          },
        })) > 0);
    if (!authorized) return apiError("Media file not found.", 404);
  }
  return listingMediaResponse(request, await openListingFile(filename), media.mimeType);
}

export async function GET(request: Request, context: MediaContext): Promise<Response> {
  let response: Response;
  try {
    response = await getListingMedia(request, context);
  } catch (error) {
    response = isMissingFile(error)
      ? apiError("Media file not found.", 404)
      : internalServerError("Listing media", error);
  }
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Vary", "Cookie");
  return request.method === "HEAD"
    ? new Response(null, { status: response.status, headers: response.headers })
    : response;
}

export const HEAD = GET;
