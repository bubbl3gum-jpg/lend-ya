import { AdminInputError } from "@/lib/admin/auth";
import { adminMutation } from "@/lib/admin/mutations";
import { parsePositiveInteger } from "@/lib/api-validation";
import { checkAttendanceRequest, recordAttendance } from "@/lib/trust/attendance";

export async function POST(request: Request) {
  return adminMutation(request, async (actor, body) => {
    await checkAttendanceRequest(request);
    const id = parsePositiveInteger(body.bookingId);
    const decision = body.decision;
    const fields = ["bookingId", "stage", "decision", "reason"];
    if (decision === "OWNER" || decision === "RENTER") fields.push("review");
    if (!id || id > 2147483647 || typeof decision !== "string" ||
        !["OWNER", "RENTER", "DISMISS", "REVERSE"].includes(decision) ||
        Object.keys(body).some(key => !fields.includes(key)))
      throw new AdminInputError("Choose a booking and an attendance decision.");
    return recordAttendance(actor, id, body.stage, decision, body.reason, body.review);
  });
}
