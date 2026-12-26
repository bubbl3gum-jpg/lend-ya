import "server-only";
import { currentSessionToken } from "@/lib/auth";
import { AdminInputError } from "@/lib/admin/auth";
import { parseRequiredString } from "@/lib/api-validation";
import { prisma } from "@/lib/prisma";
import { primaryStagingService, stagingOrigin } from "@/lib/staging-config";
import { verifiedStagingWorkspace } from "@/lib/staging-workspace";

type DisputeReview = {
  revision: string;
  action: "DISMISS" | "CONFIRM" | null;
  subject: "OWNER" | "RENTER" | null;
  deduction: number | null;
};

// Called only after requireAdminPage. Read this before loading the evidence so a
// concurrent change can make the displayed revision stale, never silently newer.
export async function stagingDisputeReview(id: number) {
  if (!await verifiedStagingWorkspace(prisma)) return null;
  const [review] = await prisma.$queryRaw<DisputeReview[]>`
    SELECT revision::text, action, subject, deduction
    FROM manual_panel.dispute_review WHERE dispute_id=${id}::int`;
  return review ?? null;
}

export async function decideStagingDispute(
  request: Request, actor: number, id: number, body: Record<string, unknown>,
) {
  const origin = stagingOrigin();
  if (!origin || !await verifiedStagingWorkspace(prisma))
    throw new AdminInputError("Dispute review unavailable.", 404);
  if (request.headers.get("origin") !== origin || request.headers.get("host") !== new URL(origin).host ||
      (request.headers.has("sec-fetch-site") && request.headers.get("sec-fetch-site") !== "same-origin"))
    throw new AdminInputError("Use the dispute form on this site.", 403);

  const { action, revision, subject, deduction, reviewed } = body;
  if ("finding" in body && primaryStagingService(process.env)) {
    const {finding,cost,conduct,concealed} = body;
    const reason = parseRequiredString(body.reason,500);
    if (!reason || reason.includes("\0") || reviewed!==true || typeof finding!=="string" ||
        typeof conduct!=="string" || typeof concealed!=="boolean" || typeof cost!=="string" ||
        !/^\d{1,10}(?:\.\d{1,2})?$/.test(cost) || typeof revision!=="string" ||
        !/^(0|[1-9]\d{0,18})$/.test(revision) || BigInt(revision)>BigInt("9223372036854775807") ||
        new URL(request.url).search || Object.keys(body).some(k=>!["finding","cost","conduct","concealed","reason","reviewed","revision"].includes(k)))
      throw new AdminInputError("Confirm the evidence, finding, amount and reason.");
    const token=await currentSessionToken();
    if(!token) throw new AdminInputError("Sign in again.",401);
    const [outcome]=await prisma.$queryRaw<{result:string}[]>`SELECT manual_panel.decide_damage(
      ${token},${actor}::int,${id}::int,${revision}::bigint,${finding},${cost}::numeric,
      ${conduct},${concealed},${reason},true) AS result`;
    if(outcome.result==="created") return outcome;
    if(outcome.result==="denied") throw new AdminInputError("You can’t decide this case.",403);
    if(outcome.result==="invalid") throw new AdminInputError("Check the finding and compensation.");
    throw new AdminInputError("Refresh to review the latest evidence and response deadline.",409);
  }
  const fields = ["action", "revision", "subject", "deduction", "reviewed", "reason"];
  if (new URL(request.url).search || Object.keys(body).some(key => !fields.includes(key)) ||
      typeof revision !== "string" || !/^(0|[1-9]\d{0,18})$/.test(revision) ||
      BigInt(revision) > BigInt("9223372036854775807") || reviewed !== true)
    throw new AdminInputError("Review both sides and confirm the current evidence.");
  const dismiss = action === "DISMISS" && subject === null && deduction === 0;
  const confirm = action === "CONFIRM" && (subject === "OWNER" || subject === "RENTER") &&
    typeof deduction === "number" && Number.isInteger(deduction) && deduction >= 1 && deduction <= 100;
  if (!dismiss && !confirm)
    throw new AdminInputError("Dismiss without a deduction or choose a participant and 1 to 100 whole points.");
  const reason = parseRequiredString(body.reason, 500);
  if (!reason || reason.includes("\0"))
    throw new AdminInputError("Give a reason of 1 to 500 characters.");

  const token = await currentSessionToken();
  if (!token) throw new AdminInputError("Sign in again.", 401);
  const [row] = await prisma.$queryRaw<{ result: string }[]>`
    SELECT manual_panel.decide_dispute(${token}::text, ${actor}::int, ${id}::int, ${revision}::bigint,
      ${action}::text, ${subject}::text, ${deduction}::int, ${reason}::text) AS result`;
  if (row.result === "created" || row.result === "replayed") return { result: row.result };
  if (row.result === "denied") throw new AdminInputError("You can’t decide this dispute.", 403);
  if (row.result === "invalid") throw new AdminInputError("Check the decision, deduction and reason.");
  if (row.result === "conflict")
    throw new AdminInputError("This case changed. Reload the dispute and review the latest evidence.", 409);
  throw new AdminInputError("This booking is unavailable for a decision. Review its handoff and return records.", 409);
}
