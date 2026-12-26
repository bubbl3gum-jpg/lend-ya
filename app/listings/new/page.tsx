import { professorStep } from "@/lib/identity/professor-onboarding";
import { ProfessorOnboarding } from "@/components/professor-onboarding";
import Link from "next/link";
import { ListingPause } from "@/components/listing-pause";
import { listingPauseUntil } from "@/lib/listing-moderation";
import { LocaleProvider, T } from "@/components/i18n/locale";
import { readLocale } from "@/lib/i18n/server";
import { SiteHeader } from "@/components/site-header";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/auth";
import { CreateListingForm } from "@/components/create-listing-form";

export default async function NewListingPage() {
  const currentUser = await getCurrentUser();
  const step = await professorStep(currentUser);
  if (step) return <ProfessorOnboarding step={step} />;
  if (!currentUser) {
    redirect("/login");
  }

  const [stations, pausedUntil] = await Promise.all([
    prisma.mrtStation.findMany({
      where: { operational: true, canonicalId: { not: null } },
      orderBy: { name: "asc" },
    }),
    listingPauseUntil(prisma, currentUser.id),
  ]);

  return (
    <main>
      <SiteHeader />
      <LocaleProvider initialLocale={await readLocale()}>
        <div className="frame">
          <div className="mb-6">
            <p className="text-sm font-medium uppercase tracking-[0.2em] text-brand">
              <T id="browse.create" />
            </p>
            <h1 className="mt-2 page-title">
              <T id="editor.newTitle" />
            </h1>
          </div>
          <div className="context-grid">
            <section>
              {currentUser.accountStatus === "SUSPENDED" ? (
                <p
                  role="alert"
                  className="rounded-xl bg-caution-surface p-5 text-caution"
                >
                  <T id="editor.suspended" />
                </p>
              ) : pausedUntil ? (
                <ListingPause until={pausedUntil.toISOString()} />
              ) : (
                <CreateListingForm stations={stations} />
              )}
            </section>
            <aside className="context-panel task-stack">
              <h2 className="section-title">
                <T id="editor.before" />
              </h2>
              <p>
                <T id="editor.prepare" />
              </p>
              <Link className="underline" href="/dashboard">
                <T id="nav.myListings" />
              </Link>
            </aside>
          </div>
        </div>
      </LocaleProvider>
    </main>
  );
}
