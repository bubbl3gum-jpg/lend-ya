import "server-only";
import { currentSessionToken } from "@/lib/auth";
import { AdminInputError } from "@/lib/admin/auth";
import { parseRequiredString } from "@/lib/api-validation";
import { prisma } from "@/lib/prisma";
import { stagingOrigin } from "@/lib/staging-config";
import { trustEnabled } from "./service";

export async function checkAttendanceRequest(request: Request) {
  const origin = stagingOrigin();
  if (!origin || !await trustEnabled()) throw new AdminInputError("Review unavailable.", 404);
  if (request.headers.get("origin") !== origin || request.headers.get("host") !== new URL(origin).host ||
      (request.headers.has("sec-fetch-site") && request.headers.get("sec-fetch-site") !== "same-origin"))
    throw new AdminInputError("Use this site's attendance form.", 403);
  if (new URL(request.url).search ||
      request.headers.get("content-type")?.split(";")[0].trim() !== "application/json")
    throw new AdminInputError("Use the attendance form.");
}

export async function recordAttendance(actor: number, id: number, stage: unknown, action: string,
  message: unknown, review: unknown = null) {
  const note = parseRequiredString(message, 500);
  if (!note || note.includes("\0") || (stage !== "PICKUP" && stage !== "RETURN"))
    throw new AdminInputError("Choose the handoff and enter 1 to 500 characters.");
  if ((action === "OWNER" || action === "RENTER") &&
      (typeof review !== "string" || !/^both:[01]{2}$/.test(review)))
    throw new AdminInputError("Review both sides before confirming a no-show.");
  const token = await currentSessionToken();
  if (!token) throw new AdminInputError("Sign in again.", 401);
  const [row] = await prisma.$queryRaw<{ result: string }[]>`
    SELECT manual_panel.record_attendance(${token}::text,${actor}::int,${id}::int,
      ${stage}::text,${action}::text,${note}::text,${review}::text) AS result`;
  if (row.result === "denied") throw new AdminInputError("You can't review this booking.", 403);
  if (row.result === "invalid") throw new AdminInputError("Check the handoff and your message.");
  if (row.result === "conflict")
    throw new AdminInputError("The record changed. Refresh and check both statements and the latest decision.", 409);
  if (row.result !== "created" && row.result !== "replayed")
    throw new AdminInputError("This handoff isn’t open for review. Refresh to see its current status.", 409);
  return { ok: true, replayed: row.result === "replayed" };
}
