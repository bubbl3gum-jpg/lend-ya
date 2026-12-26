import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { incomingHandoffs } from "@/lib/rental-attention";

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user || user.role !== "USER" || user.accountStatus !== "ACTIVE" ||
      request.headers.get("x-rental-viewer") !== String(user.id)) {
    return new Response(null, { status: 403 });
  }
  const [requests, changes] = await Promise.all([
    prisma.booking.count({ where: { ownerId: user.id, status: "PENDING" } }),
    incomingHandoffs(user.id),
  ]);
  return Response.json({ count: requests + changes.length }, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
