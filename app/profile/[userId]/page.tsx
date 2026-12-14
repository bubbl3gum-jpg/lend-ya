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
  const initialRole = (await searchParams).role === "owner" ? "owner" : "renter";
  return (
    <main>
      <SiteHeader />
      <div className="frame">
        <TrustProfile
          key={`${id}-${initialRole}`}
          profile={profile}
          initialRole={initialRole}
        />
      </div>
    </main>
  );
}
