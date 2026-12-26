import Link from "next/link";
import { ListingPause } from "@/components/listing-pause";
import { listingPauseUntil } from "@/lib/listing-moderation";
import { LocaleProvider, T } from "@/components/i18n/locale";
import { readLocale } from "@/lib/i18n/server";
import { stationSelect, eligibleStationWhere } from "@/lib/mrt/network";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { parsePathId } from "@/lib/api-validation";
import { SiteHeader } from "@/components/site-header";
import { EditListingForm } from "@/components/edit-listing-form";
export default async function EditPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const id = parsePathId((await params).id);
  if (id === null) notFound();
  const listing = await prisma.listing.findUnique({
    where: { id },
    include: {
      supportedStations: { select: { stationId: true } },
      media: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, kind: true, url: true, mimeType: true },
      },
    },
  });
  if (!listing || listing.ownerId !== user.id) notFound();
  const [stations, pausedUntil] = await Promise.all([
    prisma.mrtStation.findMany({
      orderBy: { name: "asc" },
      select: stationSelect,
      where: eligibleStationWhere,
    }),
    listingPauseUntil(prisma, user.id),
  ]);
  return (
    <main>
      <SiteHeader />
      <LocaleProvider initialLocale={await readLocale()}>
        <div className="frame">
          <h1 className="page-title mb-6">
            <T id="editor.edit" />
          </h1>
          <div className="context-grid">
            <section>
              {user.accountStatus === "SUSPENDED" || listing.adminRestricted ? (
                <p role="alert" className="rounded-xl bg-caution-surface p-5">
                  <T id="editor.editRestricted" />
                </p>
              ) : pausedUntil ? (
                <ListingPause
                  until={pausedUntil.toISOString()}
                  activeId={listing.status === "ACTIVE" ? id : undefined}
                />
              ) : (
                <EditListingForm
                  stations={stations}
                  listing={{
                    id,
                    category: listing.category,
                    categoryDetails: listing.categoryDetails,
                    stationIds: listing.supportedStations.map(
                      (s) => s.stationId,
                    ),
                    media: listing.media,
                    title: listing.title,
                    description: listing.description,
                    condition: listing.condition,
                    status: listing.status,
                    price: listing.price.toString(),
                    deposit: listing.deposit?.toString() ?? "",
                  }}
                />
              )}
            </section>
            <aside className="context-panel task-stack">
              <h2 className="section-title">{listing.title}</h2>
              <p>
                <T
                  id={
                    listing.status === "ACTIVE"
                      ? "editor.active"
                      : "editor.inactive"
                  }
                />{" "}
                · {listing.condition}
              </p>
              <Link className="underline" href={`/listings/${id}`}>
                <T id="editor.view" />
              </Link>
            </aside>
          </div>
        </div>
      </LocaleProvider>
    </main>
  );
}
