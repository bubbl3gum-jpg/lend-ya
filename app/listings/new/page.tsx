import Link from "next/link";
import { SiteHeader } from "@/components/site-header";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/auth";
import { CreateListingForm } from "@/components/create-listing-form";

export default async function NewListingPage() {
  const currentUser = await getCurrentUser();
  if (!currentUser) {
    redirect("/login");
  }

  const stations = await prisma.mrtStation.findMany({
    where: { operational: true, canonicalId: { not: null } },
    orderBy: { name: "asc" },
  });

  return (
    <main>
      <SiteHeader />
      <div className="frame">
        <div className="mb-6">
          <p className="text-sm font-medium uppercase tracking-[0.2em] text-brand">
            Create listing
          </p>
          <h1 className="mt-2 page-title">List an item to rent</h1>
        </div>
        <div className="context-grid">
          <section>
            {currentUser.accountStatus === "SUSPENDED" ? (
              <p
                role="alert"
                className="rounded-xl bg-caution-surface p-5 text-caution"
              >
                Your account is suspended. Creating new listings is restricted.
                Existing rentals and return obligations remain available from
                your dashboard.
              </p>
            ) : (
              <CreateListingForm stations={stations} />
            )}
          </section>
          <aside className="context-panel task-stack">
            <h2 className="section-title">Before you list</h2>
            <p>
              Gather item photos and choose the MRT stations where you can meet.
            </p>
            <Link className="underline" href="/dashboard">
              My listings
            </Link>
          </aside>
        </div>
      </div>
    </main>
  );
}
