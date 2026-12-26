import { isSerializationConflict } from "@/lib/database-conflicts";
import { stationSelect, eligibleStationWhere } from "@/lib/mrt/network";
import { Prisma } from "@prisma/client";
import { parseStationIds } from "@/lib/listing-input";
import {
  boundedListingForm,
  deleteStoredListingMedia,
  storeListingMedia,
  validateListingUploadSizes,
  type StoredListingMedia,
} from "@/lib/listing-media";
import {
  listingCategories,
  categoryDetailFields,
  type ListingCategory,
} from "@/lib/listing-options";
import { requireListingPublication } from "@/lib/listing-publication";
import { requireActiveAccounts } from "@/lib/marketplace-permissions";
import { prisma } from "@/lib/prisma";
import {
  apiError,
  internalServerError,
  readJsonObject,
} from "@/lib/api-response";
import { getCurrentUser } from "@/lib/auth";
import { parsePathId } from "@/lib/api-validation";

const listingSelect = {
  id: true,
  ownerId: true,
  title: true,
  description: true,
  category: true,
  categoryDetails: true,
  price: true,
  deposit: true,
  condition: true,
  status: true,
  adminRestricted: true,
  createdAt: true,
  updatedAt: true,
  owner: { select: { id: true, name: true, accountStatus: true } },
  media: {
    select: {
      id: true,
      url: true,
      mimeType: true,
      kind: true,
      createdAt: true,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
  supportedStations: {
    select: {
      station: { select: stationSelect },
    },
  },
} satisfies Prisma.ListingSelect;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id: rawId } = await params;
  const id = parsePathId(rawId);
  if (id === null) {
    return apiError("Listing id must be a positive integer.", 400);
  }

  try {
    const listing = await prisma.listing.findUnique({
      where: { id },
      select: listingSelect,
    });

    if (!listing) {
      return apiError("Listing not found.", 404);
    }

    if (
      listing.status !== "ACTIVE" ||
      listing.adminRestricted ||
      listing.owner.accountStatus !== "ACTIVE"
    ) {
      const currentUser = await getCurrentUser();
      if (listing.ownerId !== currentUser?.id)
        return apiError("Listing not found.", 404);
    }
    return Response.json({
      listing: {
        ...listing,
        owner: { id: listing.owner.id, name: listing.owner.name },
      },
    });
  } catch (error) {
    return internalServerError("GET /api/listings/[id]", error);
  }
}

class ListingEditError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

function formJson(form: FormData, key: string): unknown {
  const value = form.get(key);
  if (
    form.getAll(key).length !== 1 ||
    typeof value !== "string" ||
    Buffer.byteLength(value) > 32768
  ) {
    throw new ListingEditError(`Invalid ${key} field.`);
  }
  try {
    return JSON.parse(value);
  } catch {
    throw new ListingEditError(`Invalid ${key} field.`);
  }
}

function parseRemoveMediaIds(value: unknown): number[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    !value.every(
      (id): id is number => Number.isInteger(id) && id > 0 && id <= 2147483647,
    ) ||
    new Set(value).size !== value.length
  ) {
    throw new ListingEditError("Choose valid listing media to remove.");
  }
  return value;
}

type ListingEdit = {
  body: Record<string, unknown> | null;
  removeMediaIds: number[];
  photos: File[];
  video: File | null;
};

async function readListingEdit(request: Request): Promise<ListingEdit> {
  const contentType = request.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (contentType !== "multipart/form-data") {
    const body = await readJsonObject(request);
    return {
      body,
      removeMediaIds: parseRemoveMediaIds(body?.removeMediaIds),
      photos: [],
      video: null,
    };
  }

  let site: DecodeSite = "read-body";
  try {
    return await readMultipartListingEdit(request, (next) => { site = next; });
  } catch (error) {
    if (process.env.NODE_ENV === "development" && !(error instanceof ListingEditError)) {
      const descriptor = error instanceof Error ? Object.getOwnPropertyDescriptor(error, "message") : undefined;
      const message = typeof descriptor?.value === "string" ? descriptor.value : "";
      if (!message.startsWith("Uploaded file")) {
        let reason = "unclassified";
        if (/File is not defined/i.test(message)) reason = "file-global-unavailable";
        else if (/is not a function/i.test(message)) reason = "function-unavailable";
        else if (/lock|already (read|used)|body is unusable|disturbed/i.test(message)) reason = "body-unavailable";
        else if (/abort|terminated|premature close|ECONNRESET/i.test(message)) reason = "stream-interrupted";
        console.error(`[listing-photo-trace] site=${site} reason=${reason}`);
      }
    }
    throw error;
  }
}
type DecodeSite = "read-body" | "listing-fields" | "file-types" | "upload-sizes";

async function readMultipartListingEdit(
  request: Request,
  mark: (site: DecodeSite) => void,
): Promise<ListingEdit> {
  const form = await boundedListingForm(request);
  mark("listing-fields");
  const body = formJson(form, "listing");
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new ListingEditError("Invalid listing object.");
  const removeMediaIds = parseRemoveMediaIds(
    form.has("removeMediaIds") ? formJson(form, "removeMediaIds") : undefined,
  );

  mark("file-types");
  const photos = form.getAll("photos");
  if (!photos.every((file): file is File => file instanceof File))
    throw new ListingEditError("Photos must be uploaded as files.");
  const video = form.get("video");
  if (
    form.getAll("video").length > 1 ||
    (video !== null && !(video instanceof File))
  )
    throw new ListingEditError("Choose at most one video file.");
  mark("upload-sizes");
  const sizeError = validateListingUploadSizes(photos, video);
  if (sizeError) throw new ListingEditError(sizeError);
  return {
    body: body as Record<string, unknown>,
    removeMediaIds,
    photos,
    video,
  };
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const currentUser = await getCurrentUser();
  if (!currentUser) {
    return apiError("Authentication required.", 401);
  }

  const { id: rawId } = await params;
  const id = parsePathId(rawId);
  if (id === null) {
    return apiError("Listing id must be a positive integer.", 400);
  }

  let saveStep = "listing.lookup";
  let staged: StoredListingMedia[] = [];
  try {
    if (currentUser.accountStatus !== "ACTIVE")
      return apiError(
        "Your account is suspended; listing changes are restricted.",
        403,
      );
    const listing = await prisma.listing.findUnique({ where: { id } });
    if (!listing) {
      return apiError("Listing not found.", 404);
    }
    if (listing.ownerId !== currentUser.id) {
      return apiError("Only the listing owner can update this listing.", 403);
    }
    if (listing.adminRestricted) throw new Error("LISTING_RESTRICTED");
    saveStep = "request.decode";
    const { body, removeMediaIds, photos, video } =
      await readListingEdit(request);
    if (!body) return apiError("Invalid JSON object.", 400);
    const status = body.status;
    if (status !== undefined && status !== "ACTIVE" && status !== "INACTIVE") {
      return apiError("status must be ACTIVE or INACTIVE.", 400);
    }

    saveStep = "fields.validate";
    const data: Prisma.ListingUpdateInput = {};
    if (status === "ACTIVE" || status === "INACTIVE") data.status = status;
    for (const key of ["title", "description", "condition"] as const) {
      if (body[key] !== undefined) {
        if (
          typeof body[key] !== "string" ||
          !body[key].trim() ||
          body[key].length > (key === "description" ? 5000 : 200)
        )
          return apiError(`Invalid ${key}.`, 400);
        data[key] = body[key].trim();
      }
    }
    for (const key of ["price", "deposit"] as const) {
      if (body[key] !== undefined) {
        if (key === "deposit" && body[key] === null) {
          data.deposit = null;
          continue;
        }
        const value = body[key];
        if (
          typeof value !== "number" ||
          !Number.isFinite(value) ||
          value < (key === "price" ? 0.01 : 0) ||
          value > 9999999999.99 ||
          Math.abs(value * 100 - Math.round(value * 100)) > 0.001
        )
          return apiError(`Invalid ${key}.`, 400);
        data[key] = value;
      }
    }
    if (body.category !== undefined) {
      if (
        typeof body.category !== "string" ||
        !listingCategories.includes(body.category as ListingCategory)
      )
        return apiError("Choose a supported category.", 400);
      data.category = body.category;
      if (body.category !== listing.category)
        data.categoryDetails = Prisma.JsonNull;
    }
    if (body.categoryDetails !== undefined) {
      const category = (body.category ?? listing.category) as ListingCategory,
        fields = categoryDetailFields[category];
      if (
        !fields ||
        !body.categoryDetails ||
        typeof body.categoryDetails !== "object" ||
        Array.isArray(body.categoryDetails)
      )
        return apiError("Invalid category details.", 400);
      const details = body.categoryDetails as Record<string, unknown>,
        clean: Record<string, string> = {};
      for (const [key, value] of Object.entries(details)) {
        if (
          !fields.some((f) => f.key === key) ||
          typeof value !== "string" ||
          value.length > 180
        )
          return apiError("Invalid category detail field.", 400);
        if (value.trim()) clean[key] = value.trim();
      }
      data.categoryDetails = clean;
    }
    const stationIds =
      body.stationIds === undefined
        ? undefined
        : parseStationIds(body.stationIds);
    if (stationIds === null)
      return apiError("Choose 1–120 valid pickup stations.", 400);
    if (stationIds) {
      data.updatedAt = new Date();
      data.supportedStations = {
        deleteMany: {},
        create: stationIds.map((stationId) => ({ stationId })),
      };
    }
    const mediaChanged =
      removeMediaIds.length > 0 || photos.length > 0 || video !== null;
    if (!Object.keys(data).length && !mediaChanged)
      return apiError("No editable fields supplied.", 400);
    if (photos.length || video) {
      saveStep = "uploads.store";
      staged = await storeListingMedia([
        ...photos.map((file) => ({ file, kind: "PHOTO" as const })),
        ...(video ? [{ file: video, kind: "VIDEO" as const }] : []),
      ]);
    }
    saveStep = "transaction.open";
    const updated = await prisma.$transaction(
      async (tx) => {
        saveStep = "account.lock";
        await requireActiveAccounts(tx, [currentUser.id]);
        saveStep = "listing.lock";
        await tx.$queryRaw`SELECT id FROM "Listing" WHERE id = ${id} FOR UPDATE`;
        saveStep = "stations.check";
        if (
          stationIds &&
          (await tx.mrtStation.count({
            where: { id: { in: stationIds }, ...eligibleStationWhere },
          })) !== stationIds.length
        )
          throw new Error("INVALID_STATIONS");
        saveStep = "listing.recheck";
        const latest = await tx.listing.findUniqueOrThrow({ where: { id } });
        if (latest.adminRestricted) throw new Error("LISTING_RESTRICTED");
        if (latest.ownerId !== currentUser.id) throw new Error("OWNER_CHANGED");

        // Hiding an item stays available during a pause. Other edits could
        // repurpose a published listing, including a media-only replacement.
        const hideOnly =
          status === "INACTIVE" && !mediaChanged && Object.keys(data).length === 1;
        if (!hideOnly) await requireListingPublication(tx, currentUser.id);
        if (mediaChanged || status === "ACTIVE") {
          saveStep = "media.list";
          const current = await tx.listingMedia.findMany({
            where: { listingId: id },
            select: { id: true, kind: true },
          });
          const removing = new Set(removeMediaIds);
          const retained = current.filter((item) => !removing.has(item.id));
          if (current.length - retained.length !== removing.size)
            throw new ListingEditError(
              "Some selected media is no longer on this listing. Refresh and try again.",
              409,
            );
          const retainedPhotos = retained.filter((item) => item.kind === "PHOTO").length;
          const photoCount = retainedPhotos + photos.length;
          const videoCount = retained.length - retainedPhotos + Number(video !== null);
          if ((status ?? latest.status) === "ACTIVE" && photoCount === 0)
            throw new ListingEditError(
              "Upload at least one item photo before publishing this listing.",
              409,
            );
          if (mediaChanged && photoCount > 8)
            throw new ListingEditError("Keep no more than 8 listing photos.");
          if (mediaChanged && videoCount > 1)
            throw new ListingEditError("Keep no more than one listing video.");
        }
        if (removeMediaIds.length) {
          // As with listing deletion, revoke the rows that authorize media access.
          // The underlying files may also serve legacy listings or restored databases.
          saveStep = "media.remove";
          await tx.listingMedia.deleteMany({
            where: { listingId: id, id: { in: removeMediaIds } },
          });
        }
        if (staged.length) {
          data.media = {
            create: staged.map(({ url, mimeType, kind }) => ({
              url,
              mimeType,
              kind,
            })),
          };
        }
        if (mediaChanged) data.updatedAt = new Date();
        saveStep = "listing.update";
        const result = await tx.listing.update({
          where: { id },
          data,
          select: listingSelect,
        });
        saveStep = "transaction.commit";
        return result;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );

    staged = [];
    saveStep = "response.encode";
    return Response.json({ listing: updated });
  } catch (error) {
    await deleteStoredListingMedia(staged);
    if (error instanceof ListingEditError)
      return apiError(error.message, error.status);
    if (error instanceof Error && error.message.startsWith("Uploaded file"))
      return apiError(
        error.message,
        error.message.includes("exceeds 60 MB") ? 413 : 400,
      );
    if (error instanceof Error && error.message === "INVALID_STATIONS")
      return apiError("One or more pickup stations are invalid.", 400);
    if (error instanceof Error && error.message === "LISTING_RESTRICTED")
      return apiError(
        "This listing is restricted by administration; owner edits cannot override it.",
        409,
      );
    if (error instanceof Error && error.message === "OWNER_CHANGED")
      return apiError("Only the listing owner can update availability.", 403);
    if (isSerializationConflict(error))
      return apiError(
        "Availability changed concurrently. Refresh and try again.",
        409,
      );
    const context = process.env.NODE_ENV === "development"
      ? `PATCH /api/listings/[id] ${saveStep}`
      : "PATCH /api/listings/[id]";
    return internalServerError(context, error);
  }
}
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return apiError("Authentication required.", 401);
  const id = parsePathId((await params).id);
  if (id === null) return apiError("Invalid listing id.", 400);
  try {
    if (user.accountStatus !== "ACTIVE")
      return apiError("Suspended accounts cannot delete listings.", 403);
    const listing = await prisma.listing.findUnique({
      where: { id },
      select: {
        ownerId: true,
        adminRestricted: true,
        _count: { select: { bookings: true, reports: true } },
      },
    });
    if (!listing) return apiError("Listing not found.", 404);
    if (listing.ownerId !== user.id)
      return apiError("Only the owner may delete this listing.", 403);
    if (
      listing.adminRestricted ||
      listing._count.reports ||
      listing._count.bookings
    )
      return apiError(
        "This listing has rental/report history or an administrative restriction. Its records must be preserved.",
        409,
      );
    await prisma.$transaction(async (tx) => {
      await requireActiveAccounts(tx, [user.id]);
      await tx.$queryRaw`SELECT id FROM "Listing" WHERE id = ${id} FOR UPDATE`;
      const current = await tx.listing.findUniqueOrThrow({
        where: { id },
        include: { _count: { select: { bookings: true, reports: true } } },
      });
      if (
        current.adminRestricted ||
        current._count.bookings ||
        current._count.reports
      )
        throw new Error("LISTING_RESTRICTED");
      await tx.listing.delete({ where: { id, ownerId: user.id } });
    });
    return Response.json({ deleted: true });
  } catch (error) {
    if (error instanceof Error && error.message === "LISTING_RESTRICTED")
      return apiError("Listing history or moderation must be preserved.", 409);
    // The restrictive booking foreign key also protects concurrent booking creation.
    if (error instanceof Error && "code" in error && error.code === "P2003")
      return apiError(
        "Listing now has booking history; deactivate it instead.",
        409,
      );
    return internalServerError("DELETE /api/listings/[id]", error);
  }
}
