import "server-only";
import { recordListingDecision, recordListingRestoration } from "@/lib/listing-moderation";
import type { Prisma } from "@prisma/client";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  apiError,
  internalServerError,
  readJsonObject,
} from "@/lib/api-response";
import { AdminInputError } from "@/lib/admin/auth";
import { adminRecordId } from "@/lib/admin/query";

export async function adminMutation(
  request: Request,
  run: (adminId: number, body: Record<string, unknown>) => Promise<unknown>,
) {
  let response: Response;
  try {
    const user = await getCurrentUser();
    if (!user) response = apiError("Authentication required.", 401);
    else if (user.role !== "ADMIN" || user.accountStatus !== "ACTIVE")
      response = apiError("Active administrator permission required.", 403);
    else {
      // SameSite=Lax plus JSON-only requests and explicit Origin/Fetch Metadata checks.
      const origin = request.headers.get("origin");
      // Next's internal request URL can use localhost even when the browser used a deployment host.
      // Host is the HTTP authority the browser requested; do not trust arbitrary forwarded-host headers.
      const requestUrl = new URL(request.url),
        host = request.headers.get("host") ?? requestUrl.host;
      let sameOrigin = true;
      if (origin) {
        try {
          const source = new URL(origin);
          sameOrigin =
            ["http:", "https:"].includes(source.protocol) &&
            source.host === host;
        } catch {
          sameOrigin = false;
        }
      }
      if (!sameOrigin || request.headers.get("sec-fetch-site") === "cross-site")
        throw new AdminInputError(
          "Cross-origin administrative actions are forbidden.",
          403,
        );
      if (
        request.headers.get("content-type")?.split(";")[0].trim() !==
        "application/json"
      )
        throw new AdminInputError("Use application/json.");
      const reader = request.body?.getReader();
      if (!reader) throw new AdminInputError("Provide a JSON request body.");
      const chunks: Uint8Array[] = [];
      let length = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > 8192) {
          await reader.cancel();
          throw new AdminInputError(
            "Administrative request exceeds 8 KB.",
            413,
          );
        }
        chunks.push(value);
      }
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      const body = await readJsonObject(
        new Request(request.url, { method: "POST", body: bytes }),
      );
      if (!body) throw new AdminInputError("Provide a valid JSON object.");
      response = Response.json(await run(user.id, body));
    }
  } catch (error) {
    response =
      error instanceof AdminInputError
        ? apiError(error.message, error.status)
        : internalServerError("Administrative action", error);
  }
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Vary", "Cookie");
  return response;
}
function input(body: Record<string, unknown>, fields: string[]) {
  if (Object.keys(body).some((k) => !fields.includes(k)))
    throw new AdminInputError("Unexpected administrative input field.");
  if (
    typeof body.reason !== "string" ||
    !body.reason.trim() ||
    body.reason.length > 2000
  )
    throw new AdminInputError("A reason of 1–2000 characters is required.");
  return body.reason.trim();
}
async function actor(tx: Prisma.TransactionClient, adminId: number) {
  // Read persisted permissions within the action transaction; shared lock prevents role changes during the write.
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${adminId} FOR SHARE`;
  const user = await tx.user.findUnique({
    where: { id: adminId },
    select: { role: true, accountStatus: true },
  });
  if (user?.role !== "ADMIN" || user.accountStatus !== "ACTIVE")
    throw new AdminInputError("Administrator permission changed.", 403);
}
function audit(
  tx: Prisma.TransactionClient,
  adminId: number,
  action: string,
  targetType: string,
  targetId: number,
  reason: string,
  previousState: Prisma.InputJsonObject,
  newState: Prisma.InputJsonObject,
) {
  return tx.adminAuditLog.create({
    data: {
      adminId,
      action,
      targetType,
      targetId,
      reason,
      previousState,
      newState,
    },
    select: { id: true },
  });
}
export async function moderateUser(
  rawId: string,
  adminId: number,
  body: Record<string, unknown>,
) {
  const id = adminRecordId(rawId),
    reason = input(body, ["status", "expectedStatus", "reason"]);
  if (
    !["ACTIVE", "SUSPENDED"].includes(String(body.status)) ||
    !["ACTIVE", "SUSPENDED"].includes(String(body.expectedStatus))
  )
    throw new AdminInputError("Supply status and expectedStatus.");
  if (id === adminId)
    throw new AdminInputError(
      "You cannot suspend or moderate your own account.",
      403,
    );
  return prisma.$transaction(async (tx) => {
    await actor(tx, adminId);
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${id} FOR UPDATE`;
    const user = await tx.user.findUnique({
      where: { id },
      select: { role: true, accountStatus: true },
    });
    if (!user) throw new AdminInputError("User not found.", 404);
    if (user.role !== "USER")
      throw new AdminInputError(
        "Standard moderation cannot modify administrators.",
        403,
      );
    if (
      user.accountStatus !== body.expectedStatus ||
      user.accountStatus === body.status
    )
      throw new AdminInputError(
        "Account status changed or already has that status. Refresh.",
        409,
      );
    const status = body.status as "ACTIVE" | "SUSPENDED";
    await tx.user.update({ where: { id }, data: { accountStatus: status } });
    const log = await audit(
      tx,
      adminId,
      status === "SUSPENDED" ? "USER_SUSPENDED" : "USER_REACTIVATED",
      "USER",
      id,
      reason,
      { accountStatus: user.accountStatus },
      { accountStatus: status },
    );
    return { id, accountStatus: status, auditLogId: log.id };
  });
}
export async function decideListingReview(
  rawId: string,
  adminId: number,
  body: Record<string, unknown>,
) {
  const id = adminRecordId(rawId);
  const reason = input(body, ["decision", "expectedStatus", "reason"]);
  const { decision, expectedStatus } = body;
  if ((decision !== "KEEP" && decision !== "SUSPEND") ||
      (expectedStatus !== "ACTIVE" && expectedStatus !== "SUSPENDED"))
    throw new AdminInputError("Supply the review decision and current account status.");
  return prisma.$transaction(async (tx) => {
    await actor(tx, adminId);
    const review = await tx.listingIncident.findUnique({ where: { id } });
    if (!review?.reviewRequestedAt) throw new AdminInputError("Review not found.", 404);
    const { ownerId } = review;
    const source = await tx.listingReport.findUniqueOrThrow({
      where: { id: review.reviewReportId ?? id }, select: { reporterId: true },
    });
    if (ownerId === adminId || source.reporterId === adminId)
      throw new AdminInputError("Another administrator must review this account.", 403);
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${ownerId} FOR UPDATE`;
    const owner = await tx.user.findUniqueOrThrow({
      where: { id: ownerId }, select: { role: true, accountStatus: true },
    });
    if (owner.role !== "USER") throw new AdminInputError("Cannot moderate administrators.", 403);
    if (owner.accountStatus !== expectedStatus || (decision === "SUSPEND" && expectedStatus !== "ACTIVE"))
      throw new AdminInputError("Check the current account status and refresh.", 409);
    const saved = await tx.listingIncident.updateMany({
      where: { id, reviewedAt: null, reviewRequestedAt: { not: null } },
      data: { reviewedAt: new Date(), reviewDecision: decision },
    });
    if (!saved.count) throw new AdminInputError("Review already completed.", 409);
    if (decision === "SUSPEND") {
      await tx.user.update({ where: { id: ownerId }, data: { accountStatus: "SUSPENDED" } });
      await audit(tx, adminId, "USER_SUSPENDED", "USER", ownerId, reason,
        { accountStatus: expectedStatus }, { accountStatus: "SUSPENDED", incidentId: id });
    }
    const log = await audit(tx, adminId, "LISTING_REVIEW_DECIDED", "USER", ownerId, reason,
      { accountStatus: expectedStatus, incidentId: id },
      { incidentId: id, reportId: review.reviewReportId, decision,
        accountStatus: decision === "SUSPEND" ? "SUSPENDED" : expectedStatus });
    return { id, decision, auditLogId: log.id };
  });
}

export async function moderateListing(
  rawId: string,
  adminId: number,
  body: Record<string, unknown>,
) {
  const id = adminRecordId(rawId),
    reason = input(body, ["restricted", "expectedRestricted", "reason"]);
  if (
    typeof body.restricted !== "boolean" ||
    typeof body.expectedRestricted !== "boolean"
  )
    throw new AdminInputError(
      "Supply restricted and expectedRestricted booleans.",
    );
  return prisma.$transaction(async (tx) => {
    await actor(tx, adminId);
    await tx.$queryRaw`SELECT id FROM "Listing" WHERE id = ${id} FOR UPDATE`;
    const listing = await tx.listing.findUnique({
      where: { id },
      select: { adminRestricted: true, status: true, removedAt: true, title: true },
    });
    if (!listing) throw new AdminInputError("Listing not found.", 404);
    if (listing.removedAt)
      throw new AdminInputError("This listing was permanently removed.", 409);
    if (
      listing.adminRestricted !== body.expectedRestricted ||
      listing.adminRestricted === body.restricted
    )
      throw new AdminInputError(
        "Listing restriction changed or already has that state. Refresh.",
        409,
      );
    const restricted = body.restricted as boolean;
    // Only remove the admin flag. Owner inactivity, suspension, reports, media and rental eligibility remain authoritative.
    await tx.listing.update({
      where: { id },
      data: { adminRestricted: restricted },
    });
    if (!restricted) await recordListingRestoration(tx, id, listing.title);
    const log = await audit(
      tx,
      adminId,
      restricted ? "LISTING_RESTRICTED" : "LISTING_RESTORED",
      "LISTING",
      id,
      reason,
      { status: listing.status, adminRestricted: listing.adminRestricted },
      { status: listing.status, adminRestricted: restricted },
    );
    return { id, adminRestricted: restricted, auditLogId: log.id };
  });
}
export async function resolveReport(
  rawId: string,
  adminId: number,
  body: Record<string, unknown>,
) {
  const id = adminRecordId(rawId);
  const { decision, expectedUpdatedAt } = body;
  const remove = decision === "REMOVE";
  const reason = input(body, ["decision", "reason", ...(remove ? ["expectedUpdatedAt"] : []),
    ...(decision !== "DISMISS" ? ["escalate"] : [])]);
  if ("escalate" in body && typeof body.escalate !== "boolean")
    throw new AdminInputError("Escalation must be a boolean.");
  if (!remove && decision !== "DISMISS" && decision !== "UPHOLD")
    throw new AdminInputError("Decision must be DISMISS, UPHOLD or REMOVE.");
  if (remove && typeof expectedUpdatedAt !== "string")
    throw new AdminInputError("Review the latest listing before removing it.");
  return prisma.$transaction(async (tx) => {
    await actor(tx, adminId);
    const original = await tx.listingReport.findUnique({
      where: { id },
      select: { listingId: true, listing: { select: { ownerId: true } } },
    });
    if (!original) throw new AdminInputError("Report not found.", 404);
    // Match acceptance's Booking -> Listing lock order. An open report
    // already prevents new requests on this listing.
    if (remove)
      await tx.$queryRaw`SELECT id FROM "Booking"
        WHERE "listingId" = ${original.listingId} AND status = 'PENDING'
        ORDER BY id FOR UPDATE`;
    // Serialize the owner's publication gate and consecutive violation numbers.
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${original.listing.ownerId} FOR UPDATE`;
    // All report and listing moderation writers acquire the Listing lock before case state.
    await tx.$queryRaw`SELECT id FROM "Listing" WHERE id = ${original.listingId} FOR UPDATE`;
    const report = await tx.listingReport.findUniqueOrThrow({ where: { id } });
    if (report.status !== "OPEN")
      throw new AdminInputError(
        "Report already resolved. Refresh to read the decision.",
        409,
      );
    const listing = await tx.listing.findUniqueOrThrow({
      where: { id: report.listingId },
      select: { adminRestricted: true, status: true, removedAt: true, ownerId: true, updatedAt: true, title: true },
    });
    if (adminId === listing.ownerId || adminId === report.reporterId)
      throw new AdminInputError("Another administrator must review this listing.", 403);
    if (remove && (listing.removedAt || listing.updatedAt.toISOString() !== expectedUpdatedAt))
      throw new AdminInputError("Listing changed or was already removed. Refresh and review it again.", 409);
    const status = decision === "DISMISS" ? "DISMISSED" : "REVIEWED";
    const now = new Date();
    await tx.listingReport.update({
      where: { id },
      data: {
        status,
        resolvedAt: now,
        resolvedBy: adminId,
        decisionReason: reason,
      },
    });
    if (remove) {
      await tx.listing.update({
        where: { id: report.listingId },
        data: { status: "INACTIVE", adminRestricted: true, removedAt: now },
      });
      // The existing PENDING -> CANCELLED wallet trigger releases request
      // holds. Never rewrite an accepted rental or its custody records.
      const cancelled = await tx.booking.updateMany({
        where: { listingId: report.listingId, status: "PENDING" },
        data: {
          status: "CANCELLED",
          cancelledAt: now,
          cancelledBy: null,
          cancellationReason: "Listing removed by administration.",
        },
      });
      await audit(
        tx, adminId, "LISTING_REMOVED", "LISTING", report.listingId, reason,
        { status: listing.status, adminRestricted: listing.adminRestricted },
        {
          reportId: id, status: "INACTIVE", adminRestricted: true,
          removedAt: now.toISOString(), cancelledRequests: cancelled.count,
        },
      );
    } else if (status === "REVIEWED" && !listing.removedAt) {
      await tx.listing.update({
        where: { id: report.listingId },
        data: { adminRestricted: true },
      });
      await audit(
        tx,
        adminId,
        "LISTING_RESTRICTED",
        "LISTING",
        report.listingId,
        reason,
        { adminRestricted: listing.adminRestricted },
        { adminRestricted: true, reportId: id },
      );
    }
    const outcome = await recordListingDecision(tx, report, listing, decision, body.escalate === true);
    const log = await audit(
      tx,
      adminId,
      "REPORT_RESOLVED",
      "REPORT",
      id,
      reason,
      { status: "OPEN", listingId: report.listingId },
      {
        status,
        decision,
        ...outcome,
        listingId: report.listingId,
        adminRestricted: status === "REVIEWED" || listing.adminRestricted,
      },
    );
    return { id, status, auditLogId: log.id };
  });
}
export async function resolveDispute(
  rawId: string,
  adminId: number,
  body: Record<string, unknown>,
) {
  // Preserve the old call signature for existing clients. No caller can supply authority here.
  void [rawId, adminId, body];
  throw new AdminInputError("Two current founders must review and approve a rental decision revision.", 403);
}
