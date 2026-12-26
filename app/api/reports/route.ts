import {
  apiError,
  internalServerError,
  readJsonObject,
} from "@/lib/api-response";
import { prisma } from "@/lib/prisma";
import { reportSession } from "@/lib/reporting";

export async function POST(request: Request) {
  try {
    const session = await reportSession(request);
    if (!session) return apiError("Sign in to use reports.", 403);
    if (
      request.headers.get("content-type")?.split(";")[0] !== "application/json"
    )
      return apiError("Use the report form.", 415);
    const { source, ref, version, action, reason, confirmed } =
      (await readJsonObject(request)) ?? {};
    const integer = (x: unknown): x is number =>
      typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= 2147483647;
    if (
      typeof source !== "string" ||
      !integer(ref) ||
      ref < 1 ||
      !integer(version) ||
      typeof action !== "string" ||
      typeof reason !== "string" ||
      !reason.trim() ||
      reason.length > 2000 ||
      reason.includes("\u0000")
    )
      return apiError(
        "Choose a category or action and enter the details.",
        400,
      );
    const [row] = await prisma.$queryRaw<
      { result: string }[]
    >`SELECT manual_panel.report_action(${session.token},${session.id}::int,
    ${source},${ref}::int,${version}::int,${action},${reason.trim()},${confirmed === true}) result`;
    switch (row.result) {
      case "created":
        return Response.json({ saved: true });
      case "duplicate":
        return apiError(
          "You already have an open report for this person and issue. See My reports.",
          409,
        );
      case "limit":
        return apiError(
          "You’ve reached the daily report limit. Contact Customer service for help.",
          429,
        );
      case "conflict":
        return apiError(
          "This action is no longer available. Refresh to see the latest decision.",
          409,
        );
      case "invalid":
        return apiError(
          "Check your details. Safety concerns remain urgent.",
          400,
        );
      default:
        return apiError("You cannot perform this action.", 403);
    }
  } catch (error) {
    return internalServerError("POST reports", error);
  }
}
