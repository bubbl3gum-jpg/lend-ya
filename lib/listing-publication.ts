import type { Prisma } from "@prisma/client";
import { formatTime, message } from "./i18n/core";
import { readLocale } from "./i18n/server";
import { listingPauseUntil } from "./listing-moderation";
import { MarketplaceRestrictionError } from "./marketplace-permissions";

// Call after requireActiveAccounts holds the owner's row lock.
export async function requireListingPublication(
  tx: Prisma.TransactionClient,
  ownerId: number,
) {
  const until = await listingPauseUntil(tx, ownerId);
  if (!until) return;
  const locale = await readLocale();
  throw new MarketplaceRestrictionError(
    message(locale, "editor.pauseUntil", { date: formatTime(locale, until) }),
  );
}
