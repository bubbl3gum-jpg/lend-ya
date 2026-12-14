import "server-only";
import { prisma } from "@/lib/prisma";
import { memberTrustScores, trustEnabled } from "@/lib/trust/service";
import { discoveryPage, priorityOwners } from "./discovery-order";

export async function browsePriorityIds(rows: { id: number; owner: { id: number } }[]) {
  if (!(await trustEnabled())) return [];
  const ids = [...new Set(rows.map((row) => row.owner.id))];
  const priority = priorityOwners(await memberTrustScores(ids));
  return rows.filter((row) => priority.has(row.owner.id)).map((row) => row.id);
}

/** Shared public discovery projection. Fixed predicates; never user identity/evidence. */
export async function getMarketplaceDiscovery(input?: unknown) {
  const where = {
    status: "ACTIVE" as const,
    adminRestricted: false,
    owner: { accountStatus: "ACTIVE" as const },
    media: { some: { kind: "PHOTO" as const } },
  };
  const categories = await prisma.listing.findMany({
    where,
    distinct: ["category"],
    select: { category: true },
    orderBy: { category: "asc" },
    take: 12,
  });
  const category =
    typeof input === "string" && categories.some((c) => c.category === input)
      ? input
      : undefined;
  const eligible = { ...where, ...(category ? { category } : {}) };
  const owners = await trustEnabled()
    ? await prisma.listing.groupBy({ by: ["ownerId"], where: eligible })
    : [];
  const priority = priorityOwners(await memberTrustScores(owners.map((row) => row.ownerId)));
  const page = await discoveryPage(priority, (ownerId, take) => prisma.listing.findMany({
    where: { ...eligible, ownerId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take,
    select: {
      id: true,
      title: true,
      category: true,
      price: true,
      media: {
        where: { kind: "PHOTO" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: 1,
        select: { url: true },
      },
    },
  }));
  return { categories, category, ...page };
}
