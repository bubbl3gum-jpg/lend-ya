import { TRUST_BENEFIT_SCORE } from "@/lib/trust/policy";

export function priorityOwners(scores: ReadonlyMap<number, { score: number }>) {
  const owners = new Set<number>();
  for (const [id, { score }] of scores) {
    if (score >= TRUST_BENEFIT_SCORE) owners.add(id);
  }
  return owners;
}

// Select each group before applying the home page limit. A listing from an older
// qualifying owner can lead even when all four most recent listings are ordinary.
export async function discoveryPage<T>(
  owners: Set<number>,
  load: (ownerId: { in: number[] } | { notIn: number[] } | undefined, take: number) => Promise<T[]>,
) {
  const limit = 4;
  const ids = [...owners];
  if (!ids.length) return { listings: await load(undefined, limit), featured: false };
  const first = await load({ in: ids }, limit);
  const rest = first.length < limit ? await load({ notIn: ids }, limit - first.length) : [];
  return { listings: [...first, ...rest], featured: first.length > 0 };
}

// Browse has all matching records. Search retains its original result order.
export function browseOrder<T extends { id: number }>(
  matches: T[],
  priorityListingIds: number[],
  query: string,
) {
  if (query.trim() || !priorityListingIds.length) return matches;
  const priority = new Set(priorityListingIds);
  const first: T[] = [], rest: T[] = [];
  for (const listing of matches) {
    (priority.has(listing.id) ? first : rest).push(listing);
  }
  return [...first, ...rest];
}
