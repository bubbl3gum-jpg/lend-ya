import { AdminInputError } from "@/lib/admin/auth";
import { adminMutation } from "@/lib/admin/mutations";
import { parsePositiveInteger } from "@/lib/api-validation";
import { clearReturnIncident } from "@/lib/return-policy/admin";
import { checkAttendanceRequest, recordAttendance, recordReturnFollowUp } from "@/lib/trust/attendance";

export async function POST(request: Request) {
  return adminMutation(request, async (actor, body) => {
    await checkAttendanceRequest(request);
    const id = parsePositiveInteger(body.bookingId);
    const decision = body.decision;
    if (!id || id > 2147483647) throw new AdminInputError("Choose a booking.");
    if (decision === "CLEAR_RETURN_INCIDENT") return clearReturnIncident(actor, id, body);
    if (decision === "REPEAT_MISS" || decision === "CONTACTED" || decision === "INVESTIGATE" || decision === "REPORTED")
      return recordReturnFollowUp(actor, id, body);
    const fields = ["bookingId", "stage", "decision", "reason"];
    if (decision === "OWNER" || decision === "RENTER") fields.push("review");
    if (body.stage === "RETURN" && decision !== "REVERSE") fields.push("revision");
    if (typeof decision !== "string" ||
        !["OWNER", "RENTER", "DISMISS", "REVERSE"].includes(decision) ||
        Object.keys(body).some(key => !fields.includes(key)))
      throw new AdminInputError("Choose a booking and an attendance decision.");
    return recordAttendance(actor, id, body.stage, decision, body.reason, body.review, body.revision);
  });
}
