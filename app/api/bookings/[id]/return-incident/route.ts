import { apiError, internalServerError } from "@/lib/api-response";
import { parsePathId } from "@/lib/api-validation";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { readReturnIncident } from "@/lib/return-policy/report";
import { policyInstalled } from "@/lib/return-policy/service";
import { trustEnabled } from "@/lib/trust/service";

function privateResponse(response: Response) {
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Vary", "Cookie");
  response.headers.set("Cross-Origin-Resource-Policy", "same-origin");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
  return response;
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getCurrentUser();
    if (!user) return privateResponse(apiError("Sign in to download this report.", 401));
    const id = parsePathId((await params).id);
    const source = request.headers.get("sec-fetch-site");
    if (!id || user.role !== "USER" || new URL(request.url).search ||
        (source && source !== "same-origin" && source !== "none") || !await trustEnabled())
      return privateResponse(apiError("Report unavailable.", 404));

    const report = await prisma.$transaction(async tx => {
      if (!await policyInstalled(tx)) return null;
      return readReturnIncident(tx, id, user.id);
    }, { isolationLevel: "RepeatableRead" });
    if (!report) return privateResponse(apiError("Report unavailable.", 404));

    return privateResponse(new Response(report, { headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="hustlen-return-${id}.txt"`,
    } }));
  } catch (error) {
    return privateResponse(internalServerError("GET private return incident report", error));
  }
}
