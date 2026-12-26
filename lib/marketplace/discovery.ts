import "server-only";
import { memberTrustDisplay } from "@/lib/trust/member-scores";
import { prisma } from "@/lib/prisma";
import { memberTrustScores, trustEnabled } from "@/lib/trust/service";
import { discoveryPage, priorityOwners } from "./discovery-order";

export async function browseOwnerTrust(rows: { id: number; owner: { id: number } }[]) {
  const ids = [...new Set(rows.map((row) => row.owner.id))];
  const { scores, badges } = await memberTrustDisplay(ids);
  const priority = priorityOwners(scores);
  return {
    priorityListingIds: rows.filter((row) => priority.has(row.owner.id)).map((row) => row.id),
    badges,
  };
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
