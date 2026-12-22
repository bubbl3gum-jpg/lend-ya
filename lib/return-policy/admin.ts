import "server-only";
import { AdminInputError, requireAdminPage } from "@/lib/admin/auth";
import { currentSessionToken } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { trustEnabled } from "@/lib/trust/service";
import { parseIncidentReview, readReturnIncidents } from "./admin-queue";
import { policyInstalled, sweepReturns } from "./service";

export async function adminReturnIncidents(page: number) {
  await requireAdminPage();
  if (!await trustEnabled() || !await policyInstalled(prisma)) return null;
  await sweepReturns(prisma);
  return readReturnIncidents(prisma, page);
}

export async function clearReturnIncident(actor: number, id: number, body: Record<string, unknown>) {
  const review = parseIncidentReview(body);
  if (!review) throw new AdminInputError("Confirm your review and enter a reason of 1 to 500 characters.");
  const { revision, reason } = review;
  const token = await currentSessionToken();
  if (!token) throw new AdminInputError("Sign in again.", 401);
  if (!await policyInstalled(prisma)) throw new AdminInputError("Review unavailable.", 404);
  const [row] = await prisma.$queryRaw<{ result: string }[]>`
    SELECT manual_panel.clear_return_incident(${token}::text,${actor}::int,${id}::int,
      ${revision}::int,${reason}::text) AS result`;
  if (row.result === "denied") throw new AdminInputError("You cannot review this return.", 403);
  if (row.result === "invalid") throw new AdminInputError("Check the incident and review reason.");
  if (row.result !== "created" && row.result !== "replayed")
    throw new AdminInputError("The return changed. Refresh and review the current incident.", 409);
  return { ok: true, replayed: row.result === "replayed" };
}
