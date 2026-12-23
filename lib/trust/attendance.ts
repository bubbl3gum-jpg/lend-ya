import "server-only";
import { currentSessionToken } from "@/lib/auth";
import { AdminInputError } from "@/lib/admin/auth";
import { parseRequiredString } from "@/lib/api-validation";
import { prisma } from "@/lib/prisma";
import { primaryStagingService, stagingOrigin } from "@/lib/staging-config";
import { handoffQuery } from "./timing";
import { RETURN_REVIEW_HOURS, returnUpdateText } from "./policy";
import { trustEnabled } from "./service";
import { writeAttendance } from "./ledger";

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
      (typeof review !== "string" || !/^both:[01]{2}(?::test)?$/.test(review)))
    throw new AdminInputError("Review both sides before confirming a no-show.");
  const token = await currentSessionToken();
  if (!token) throw new AdminInputError("Sign in again.", 401);
  const row = primaryStagingService(process.env)
    ? (await handoffQuery(prisma.$queryRaw<{ result: string }[]>`
        SELECT manual_panel.record_attendance(${token}::text,${actor}::int,${id}::int,
          ${stage}::text,${action}::text,${note}::text,${review}::text) AS result`))[0]
    : await writeAttendance(prisma, token, actor, id, stage, action, note, review);
  if (row.result === "waiting")
    throw new AdminInputError(`Allow both participants ${RETURN_REVIEW_HOURS} hours from the scheduled return time to explain the delay.`, 409);
  if (row.result === "denied") throw new AdminInputError("You can't review this booking.", 403);
  if (row.result === "invalid") throw new AdminInputError("Check the handoff and your message.");
  if (row.result === "conflict")
    throw new AdminInputError("The record changed. Refresh and check the timing, both statements and the latest decision.", 409);
  if (row.result !== "created" && row.result !== "replayed")
    throw new AdminInputError("This handoff isn’t open for review. Refresh to see its current status.", 409);
  return { ok: true, replayed: row.result === "replayed" };
}

export async function setReturnPlan(actor: number, id: number, body: Record<string, unknown>) {
  const { action, version, at } = body;
  const propose = action === "PROPOSE";
  if ((!propose && action !== "ACCEPT" && action !== "DECLINE") ||
      typeof version !== "number" || !Number.isInteger(version) || version < 0 || version >= 2147483647 ||
      Object.keys(body).some(key => key !== "action" && key !== "version" && !(propose && key === "at")))
    throw new AdminInputError("Check the return proposal.");
  const instant = typeof at === "string" ? new Date(at) : null;
  if (propose && (!instant || !Number.isFinite(+instant) || instant.toISOString() !== at ||
      instant.getUTCFullYear() > 9999))
    throw new AdminInputError("Choose a new return time.");
  const token = await currentSessionToken();
  if (!token) throw new AdminInputError("Sign in again.", 401);
  const [row] = await prisma.$queryRaw<{ result: string }[]>`
    SELECT manual_panel.set_return_plan(${token}::text,${actor}::int,${id}::int,
      ${action}::text,${version}::int,${instant?.toISOString() ?? null}::timestamptz) AS result`;
  if (row.result === "denied") throw new AdminInputError("Only the correct participant can take this step.", 403);
  if (row.result === "invalid") throw new AdminInputError("Choose a return time in the future.");
  if (row.result === "limit")
    throw new AdminInputError("The new time must be within 14 days of Admin confirmation. Contact support if the deadline has passed.", 409);
  if (row.result === "expired") throw new AdminInputError("That time has passed. Ask for another time.", 409);
  if (row.result !== "created" && row.result !== "replayed")
    throw new AdminInputError("The return changed. Refresh the booking before trying again.", 409);
  return { ok: true, replayed: row.result === "replayed" };
}

// No outbound notice or wallet transaction. Only a reviewed repeat miss can
// reopen the plan and remove a future invoice cutoff.
export async function recordReturnFollowUp(actor: number, id: number, body: Record<string, unknown>) {
  const { decision, reference, version, review } = body;
  if (body.stage !== "RETURN") throw new AdminInputError("Choose a return.");
  const token = await currentSessionToken();
  if (!token) throw new AdminInputError("Sign in again.", 401);
  const unexpected = (...fields: string[]) => Object.keys(body).some(key =>
    !["bookingId", "stage", "decision", ...fields].includes(key));
  let row: { result: string };
  if (decision === "REPEAT_MISS") {
    const reason = parseRequiredString(body.reason, 500);
    if (unexpected("review", "version", "reason") || review !== true || !reason || reason.includes("\0") ||
        typeof version !== "number" || !Number.isInteger(version) || version < 1 || version > 2147483647)
      throw new AdminInputError("Check both accounts of the new meetup and enter a reason.");
    [row] = await prisma.$queryRaw<{ result: string }[]>`
      SELECT manual_panel.record_repeat_miss(${token}::text,${actor}::int,${id}::int,
        ${version}::int,${reason}::text,${review}::boolean) AS result`;
  } else {
    const report = decision === "REPORTED";
    if ((decision !== "CONTACTED" && decision !== "INVESTIGATE" && !report) ||
        (report ? unexpected("reference") || typeof reference !== "string" ||
          !/^[A-Za-z0-9][A-Za-z0-9/-]{2,63}$/.test(reference) : unexpected()))
      throw new AdminInputError("Check the follow-up action and report reference.");
    [row] = await prisma.$queryRaw<{ result: string }[]>`
      SELECT manual_panel.return_follow_up(${token}::text,${actor}::int,${id}::int,
        ${decision}::text,${report ? reference : null}::text) AS result`;
  }
  if (row.result === "denied") throw new AdminInputError("You can’t review this return.", 403);
  if (row.result !== "created" && row.result !== "replayed")
    throw new AdminInputError("Refresh and check the return and investigation status before continuing.", 409);
  return { ok: true, replayed: row.result === "replayed" };
}

export async function recordReturnCase(actor: number, id: number, body: Record<string, unknown>, role: "admin" | "owner") {
  let kind = "REQUEST_HELP";
  let previous = "";
  if (role === "admin") {
    const fields = ["bookingId", "stage", "decision", "update", "previous"];
    if (Object.keys(body).some(key => !fields.includes(key)) || body.stage !== "RETURN" ||
        body.decision !== "OWNER_UPDATE" || typeof body.update !== "string" || !Object.hasOwn(returnUpdateText, body.update) ||
        typeof body.previous !== "string" || (body.previous !== "" && new Date(body.previous).toJSON() !== body.previous))
      throw new AdminInputError("Choose an update from the return case.");
    kind = body.update;
    previous = body.previous;
  } else if (body.action !== kind || Object.keys(body).length !== 1) {
    throw new AdminInputError("Use the follow-up request on your booking.");
  }
  const token = await currentSessionToken();
  if (!token) throw new AdminInputError("Sign in again.", 401);
  const [row] = await handoffQuery(prisma.$queryRaw<{ result: string }[]>`
    SELECT manual_panel.record_return_case(${token}::text,${actor}::int,${id}::int,
      ${kind}::text,${previous}::text) AS result`);
  if (row.result === "denied") throw new AdminInputError("You can’t update this case.", 403);
  if (row.result !== "created" && row.result !== "replayed")
    throw new AdminInputError("Refresh and check the current case before trying again.", 409);
  return { ok: true, replayed: row.result === "replayed" };
}
