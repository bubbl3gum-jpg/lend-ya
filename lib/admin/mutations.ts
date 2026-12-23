import "server-only";
import type { Prisma } from "@prisma/client";
import { currentSessionToken, getCurrentUser } from "@/lib/auth";
import { knownStagingService, stagingOrigin } from "@/lib/staging-config";
import { verifiedStagingWorkspace } from "@/lib/staging-workspace";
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
      if (body.action === "DELETE" && (
        origin !== stagingOrigin() || !origin || host !== new URL(origin).host || requestUrl.search ||
        (request.headers.has("sec-fetch-site") && request.headers.get("sec-fetch-site") !== "same-origin")
      )) throw new AdminInputError("Use the staging site to delete a record.", 403);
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
async function deleteRecord(
  kind: "USER" | "LISTING", id: number, adminId: number, body: Record<string, unknown>,
) {
  const reason = input(body, ["action", "expectedUpdatedAt", "confirmation", "reason"]);
  if (body.confirmation !== `DELETE #${id}`)
    throw new AdminInputError("Type the exact record confirmation.");
  const updated = typeof body.expectedUpdatedAt === "string" ? new Date(body.expectedUpdatedAt) : null;
  if (!updated || !Number.isFinite(+updated) || updated.toISOString() !== body.expectedUpdatedAt)
    throw new AdminInputError("Refresh the page before deleting.", 409);
  const token = await currentSessionToken();
  if (!token || !knownStagingService() || !await verifiedStagingWorkspace(prisma))
    throw new AdminInputError("Deletion unavailable.", 403);
  const [decision] = await prisma.$queryRaw<{ result: string }[]>`
    SELECT manual_panel.delete_record(${token},${adminId}::int,${kind},${id}::int,
      ${updated.toISOString()}::timestamptz AT TIME ZONE 'UTC',${body.confirmation},${reason}) AS result`;
  switch (decision?.result) {
    case "deleted": return { id, deleted: true };
    case "rental": throw new AdminInputError("Finish outstanding bookings, returns, disputes and bills before deletion.", 409);
    case "case": throw new AdminInputError("Resolve the open report, support ticket or moderation case before deletion.", 409);
    case "denied": throw new AdminInputError("You cannot delete this record.", 403);
    case "invalid": throw new AdminInputError("Check your reason and confirmation.");
    default: throw new AdminInputError("This record changed, is in use or was already deleted. Refresh the page.", 409);
  }
}

async function checkNotDeleted(tx: Prisma.TransactionClient, kind: "USER" | "LISTING", id: number) {
  if (!knownStagingService()) return;
  const rows = await tx.$queryRaw`SELECT target_id FROM manual_panel.admin_deletion
    WHERE kind=${kind} AND target_id=${id}::int`;
  if (Array.isArray(rows) && rows.length) throw new AdminInputError("Deleted records cannot be restored.", 409);
}

export async function moderateUser(
  rawId: string,
  adminId: number,
  body: Record<string, unknown>,
) {
  const id = adminRecordId(rawId);
  if (body.action === "DELETE") return deleteRecord("USER", id, adminId, body);
  const reason = input(body, ["status", "expectedStatus", "reason"]);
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
    await checkNotDeleted(tx, "USER", id);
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
export async function moderateListing(
  rawId: string,
  adminId: number,
  body: Record<string, unknown>,
) {
  const id = adminRecordId(rawId);
  if (body.action === "DELETE") return deleteRecord("LISTING", id, adminId, body);
  const reason = input(body, ["restricted", "expectedRestricted", "reason"]);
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
    await checkNotDeleted(tx, "LISTING", id);
    const listing = await tx.listing.findUnique({
      where: { id },
      select: { adminRestricted: true, status: true },
    });
    if (!listing) throw new AdminInputError("Listing not found.", 404);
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
    const log = await audit(
      tx,
      adminId,
      restricted ? "LISTING_RESTRICTED" : "LISTING_RESTORED",
      "LISTING",
      id,
      reason,
      listing,
      { ...listing, adminRestricted: restricted },
    );
    return { id, adminRestricted: restricted, auditLogId: log.id };
  });
}
export async function resolveReport(
  rawId: string,
  adminId: number,
  body: Record<string, unknown>,
) {
  const id = adminRecordId(rawId),
    reason = input(body, ["decision", "reason"]);
  if (!["DISMISS", "UPHOLD"].includes(String(body.decision)))
    throw new AdminInputError("Decision must be DISMISS or UPHOLD.");
  return prisma.$transaction(async (tx) => {
    await actor(tx, adminId);
    const original = await tx.listingReport.findUnique({
      where: { id },
      select: { listingId: true },
    });
    if (!original) throw new AdminInputError("Report not found.", 404);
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
      select: { adminRestricted: true },
    });
    const status = body.decision === "UPHOLD" ? "REVIEWED" : "DISMISSED";
    await tx.listingReport.update({
      where: { id },
      data: {
        status,
        resolvedAt: new Date(),
        resolvedBy: adminId,
        decisionReason: reason,
      },
    });
    if (status === "REVIEWED") {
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
