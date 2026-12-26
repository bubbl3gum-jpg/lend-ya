import { apiError, readJsonObject } from "@/lib/api-response";
import { parsePathId } from "@/lib/api-validation";
import { ownerNoticeResponse } from "@/lib/listing-notice-reader";
import { prisma } from "@/lib/prisma";

function sameOrigin(request: Request) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return false;
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    const source = new URL(origin);
    return ["http:", "https:"].includes(source.protocol) &&
      source.host === (request.headers.get("host") ?? new URL(request.url).host);
  } catch {
    return false;
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return ownerNoticeResponse(request, async ownerId => {
    if (!sameOrigin(request)) return apiError("Cross-site action refused.", 403);
    const id = parsePathId((await params).id);
    if (!id || request.headers.get("content-type")?.split(";")[0].trim() !== "application/json")
      return apiError("Invalid request.", 400);
    const body = await readJsonObject(request);
    if (!body || Object.keys(body).length) return apiError("Expected an empty object.", 400);
    const where = { id, incident: { ownerId } };
    const result = await prisma.listingNotice.updateMany({
      where: { ...where, acknowledgedAt: null }, data: { acknowledgedAt: new Date() },
    });
    if (!result.count && !(await prisma.listingNotice.findFirst({ where, select: { id: true } })))
      return apiError("Notice not found.", 404);
    return Response.json({ acknowledged: true });
  });
}
