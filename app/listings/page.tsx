import { T } from "@/components/i18n/locale";
import { DiscoveryRegion } from "@/components/i18n/discovery";
import Link from "next/link";
import { readLocale } from "@/lib/i18n/server";
import { HeritageSurface } from "@/components/heritage/experience";
import { readAppearance } from "@/lib/heritage/appearance";
import { prisma } from "@/lib/prisma";
import { SiteHeader } from "@/components/site-header";
import { ListingsBrowser } from "@/components/listings-browser";
import { getListingAvailability } from "@/lib/listing-status";
import { browseOwnerTrust } from "@/lib/marketplace/discovery";

export default async function ListingsPage({
  searchParams,
}: {
  searchParams: Promise<{ category?: string | string[] }>;
}) {
  const records = await prisma.listing.findMany({
    where: {
      status: "ACTIVE",
      adminRestricted: false,
      owner: { accountStatus: "ACTIVE" },
      media: { some: { kind: "PHOTO" } },
    },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      title: true,
      owner: { select: { id: true, name: true } },
      description: true,
      category: true,
      price: true,
      condition: true,
      media: {
        where: { kind: "PHOTO" },
        orderBy: { createdAt: "asc" },
        take: 1,
        select: { url: true },
      },
      supportedStations: { select: { station: { select: { name: true } } } },
      bookings: {
        where: {
          status: {
            in: [
              "HANDOFF_PENDING",
              "IN_USE",
              "RETURN_PENDING",
              "INSPECTION",
              "DISPUTED",
            ],
          },
        },
        select: { status: true },
      },
      reports: { where: { status: "OPEN" }, select: { id: true }, take: 1 },
    },
  });
  const { priorityListingIds, badges } = await browseOwnerTrust(records);
  const listings = records.map((listing) => ({
    id: listing.id,
    title: listing.title,
    owner: { ...listing.owner, badge: badges.get(listing.owner.id) },
    description: listing.description,
    category: listing.category,
    condition: listing.condition,
    price: listing.price.toString(),
    availability: getListingAvailability({
      bookings: listing.bookings,
      openReports: listing.reports,
    }),
    pickupStations: listing.supportedStations.map(
      ({ station }) => station.name,
    ),
    photoUrl: listing.media[0]?.url ?? null,
  }));
  const categories = [
    ...new Set(listings.map((listing) => listing.category)),
  ].sort();
  const stations = [
    ...new Set(listings.flatMap((listing) => listing.pickupStations)),
  ].sort();

  const requestedCategory = (await searchParams).category;
  const initialCategory =
    typeof requestedCategory === "string" &&
    categories.includes(requestedCategory)
      ? requestedCategory
      : "ALL";
  return (
    <HeritageSurface
      initialTheme={await readAppearance()}
      initialLocale={await readLocale()}
    >
      <DiscoveryRegion className="heritage-browse">
        <SiteHeader catalogue />
        <div className="frame">
          <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium uppercase tracking-[0.2em] text-brand">
                <T id="nav.marketplace" />
              </p>
              <h1 className="page-title mt-2">
                <T id="browse.title" />
              </h1>
            </div>
            <Link
              href="/listings/new"
              className="action-primary"
            >
              <T id="browse.create" />
            </Link>
          </div>

          <ListingsBrowser
            key={initialCategory}
            initialCategory={initialCategory}
            listings={listings}
            priorityListingIds={priorityListingIds}
            categories={categories}
            stations={stations}
          />
        </div>
      </DiscoveryRegion>
    </HeritageSurface>
  );
}
