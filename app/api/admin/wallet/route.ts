import { AdminInputError } from "@/lib/admin/auth";
import { adminMutation } from "@/lib/admin/mutations";
import { currentSessionToken } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { parseGrant } from "@/lib/wallet/input";
import { recordGrant } from "@/lib/wallet/ledger";
import { walletOrigin } from "@/lib/wallet/service";

export async function POST(request: Request) {
  return adminMutation(request, async (actorId, body) => {
    const origin = await walletOrigin();
    if (!origin) throw new AdminInputError("Wallet unavailable.", 404);
    if (request.headers.get("origin") !== origin || request.headers.get("host") !== new URL(origin).host ||
        (request.headers.has("sec-fetch-site") && request.headers.get("sec-fetch-site") !== "same-origin"))
      throw new AdminInputError("Use this site's Admin wallet to add credits.", 403);

    const grant = parseGrant(body);
    if (!grant || new URL(request.url).search)
      throw new AdminInputError("Choose a member, a positive credit amount, a reason and a valid request ID.");
    const token = await currentSessionToken();
    const result = token && await recordGrant(prisma, token, actorId, grant);
    if (!result) throw new AdminInputError("Admin session changed. Sign in again.", 403);
    if (result.outcome === "invalid") throw new AdminInputError("Check the amount and reason.");
    if (result.outcome === "ineligible")
      throw new AdminInputError("Only active member accounts can receive simulated credits.", 409);
    if (result.outcome === "conflict")
      throw new AdminInputError("This request already recorded a different grant. Check the wallet history.", 409);
    return { id: result.grant_id, available: result.available, replayed: result.outcome === "replayed" };
  });
}
