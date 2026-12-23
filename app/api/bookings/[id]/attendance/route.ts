import { getCurrentUser } from "@/lib/auth";
import { AdminInputError } from "@/lib/admin/auth";
import { apiError, internalServerError, readJsonObject } from "@/lib/api-response";
import { parsePathId } from "@/lib/api-validation";
import { checkAttendanceRequest, recordAttendance, recordReturnCase, setReturnPlan } from "@/lib/trust/attendance";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getCurrentUser();
    if (!user) return apiError("Sign in to manage your handoff.", 401);
    if (user.role !== "USER" || user.accountStatus !== "ACTIVE")
      return apiError("For active participants only.", 403);
    await checkAttendanceRequest(request);
    const id = parsePathId((await params).id);
    const body = await readJsonObject(request);
    if (!id || !body) return apiError("Choose a booking and an action.", 400);
    if (Object.hasOwn(body, "action")) {
      const result = body.action === "REQUEST_HELP"
        ? await recordReturnCase(user.id, id, body, "owner")
        : await setReturnPlan(user.id, id, body);
      return Response.json(result,
        { headers: { "Cache-Control": "private, no-store" } });
    }
    if (Object.keys(body).some(key => key !== "stage" && key !== "note"))
      return apiError("Choose a booking and describe what happened.", 400);
    return Response.json(await recordAttendance(user.id, id, body.stage, "NOTE", body.note),
      { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return error instanceof AdminInputError
      ? apiError(error.message, error.status)
      : internalServerError("Booking attendance statement", error);
  }
}
