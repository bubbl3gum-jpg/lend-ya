import { LocaleProvider } from "@/components/i18n/locale";
import { readLocale } from "@/lib/i18n/server";
import { ReportForm } from "@/components/report-form";
import { reportSession } from "@/lib/reporting";
import { notFound } from "next/navigation";
import { parsePathId } from "@/lib/api-validation";
import { getTrustProfile } from "@/lib/trust-profile";
import { TrustProfile } from "@/components/trust-profile";
import { SiteHeader } from "@/components/site-header";

export default async function ProfilePage({
  params,
  searchParams,
}: {
  params: Promise<{ userId: string }>;
  searchParams: Promise<{ role?: string | string[] }>;
}) {
  const id = parsePathId((await params).userId);
  if (id === null) notFound();
  const profile = await getTrustProfile(id);
  if (!profile) notFound();
  const session = await reportSession();
  const initialRole = (await searchParams).role === "owner" ? "owner" : "renter";
  return (
    <main>
      <SiteHeader />
      <div className="frame">
        <LocaleProvider initialLocale={await readLocale()}>
          <TrustProfile
            key={`${id}-${initialRole}`}
            profile={profile}
            initialRole={initialRole}
          />
        </LocaleProvider>
        {session && !session.admin && session.id !== id && (
          <details className="disclosure my-5 max-w-2xl">
            <summary>Report this user</summary>
            <ReportForm id={id} />
          </details>
        )}
      </div>
    </main>
  );
}
