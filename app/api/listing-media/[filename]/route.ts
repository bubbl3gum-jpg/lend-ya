import { open } from "node:fs/promises";
import path from "node:path";
import { getCurrentUser } from "@/lib/auth";
import { deletedIds } from "@/lib/admin/deleted-records";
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

function parseByteRange(header: string, size: number) {
  // Unrecognized units and multipart ranges fall back to the complete response.
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return undefined;
  const [, first, last] = match;
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
  return start > end ? "unsatisfiable" : { start, end };
}

async function serveListingFile(request: Request, filename: string, mimeType: string) {
  const file = await openListingFile(filename);
  try {
    const { size } = await file.stat();
    const headers = new Headers({
      "Content-Type": mimeType,
      "Content-Length": String(size),
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    });
    const video = mimeType === "video/mp4" || mimeType === "video/webm";
    if (video) headers.set("Accept-Ranges", "bytes");
    if (request.method === "HEAD") return new Response(null, { headers });

    // This route emits no representation validator for If-Range to match.
    const range = video && !request.headers.has("If-Range")
      ? parseByteRange(request.headers.get("Range") ?? "", size)
      : undefined;
    if (range === "unsatisfiable") {
      headers.set("Content-Range", `bytes */${size}`);
      headers.set("Content-Length", "0");
      return new Response(null, { status: 416, headers });
    }
    const start = range?.start ?? 0;
    const length = range ? range.end - start + 1 : size;
    if (range) {
      headers.set("Content-Range", `bytes ${start}-${range.end}/${size}`);
      headers.set("Content-Length", String(length));
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    while (offset < length) {
      const { bytesRead } = await file.read(bytes, offset, length - offset, start + offset);
      if (bytesRead === 0) throw new Error("Unexpected end of listing media.");
      offset += bytesRead;
    }
    return new Response(bytes, { status: range ? 206 : 200, headers });
  } finally {
    await file.close();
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
  const media = await prisma.listingMedia.findFirst({
    where: {
      url: {
        in: [
          `/api/listing-media/${filename}`,
          `/uploads/listings/${filename}`,
        ],
      },
    },
    select: {
      mimeType: true,
      listing: {
        select: {
          id: true,
          ownerId: true,
          status: true,
          adminRestricted: true,
          owner: { select: { accountStatus: true } },
        },
      },
    },
  });
  if (!media) return apiError("Media file not found.", 404);
  const listing = media.listing;
  if (
    listing.status !== "ACTIVE" ||
    listing.adminRestricted ||
    listing.owner.accountStatus !== "ACTIVE"
  ) {
    const user = await getCurrentUser();
    if (!user) return apiError("Media file not found.", 404);
    const admin = user.role === "ADMIN" && user.accountStatus === "ACTIVE";
    // Listing media is distinct from participants' protected rental evidence.
    if (!admin && listing.adminRestricted && (await deletedIds("LISTING", [listing.id])).has(listing.id))
      return apiError("Media file not found.", 404);
    const authorized =
      admin || user.id === listing.ownerId ||
      (await prisma.booking.count({
        where: {
          listingId: listing.id,
          OR: [{ ownerId: user.id }, { renterId: user.id }],
        },
      })) > 0;
    if (!authorized) return apiError("Media file not found.", 404);
  }
  return serveListingFile(request, filename, media.mimeType);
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
