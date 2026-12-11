import { T } from "@/components/i18n/locale";
import { IdentityPhotoPractice } from "@/components/identity-photo-practice";
import { portraitPracticeAvailable } from "@/lib/identity/portrait-workspace";
import { prisma } from "@/lib/prisma";
import { identityActor } from "@/lib/identity/service";
import Link from "next/link";
import { getCurrentUser } from "@/lib/auth";
import { getTrustProfile } from "@/lib/trust-profile";
import { TrustProfile } from "@/components/trust-profile";
export default async function VerificationPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  const profile = await getTrustProfile(user.id);
  if (!profile) return null;
  let identityCandidate = false;
  try { await identityActor(); identityCandidate = true; } catch { /* Optional owned-development entry only. */ }
  return (
    <div className="catalogue-trust">
      <h1 className="mb-4 text-3xl font-semibold">
        <T id="account.trust" />
      </h1>
      <IdentityPhotoPractice portraitPracticeAvailable={await portraitPracticeAvailable(user, prisma)} />
      {identityCandidate && <p className="mb-6"><Link href="/account/identity" className="underline">Identity assurance simulation / 身分驗證模擬（僅限開發測試）</Link></p>}
      <TrustProfile profile={profile} />
      <Link href="/customer-service" className="underline">
        <T id="nav.support" />
      </Link>
    </div>
  );
}
