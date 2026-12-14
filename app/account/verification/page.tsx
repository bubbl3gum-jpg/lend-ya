import { T } from "@/components/i18n/locale";
import { FaceComparison } from "@/components/face-comparison";
import { photoComparisonEnabled, professorStep } from "@/lib/identity/professor-onboarding";
import { readLocale } from "@/lib/i18n/server";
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
  const participant = user.role === "USER" && user.accountStatus === "ACTIVE";
  const enabled = participant && await photoComparisonEnabled(user);
  const zh = await readLocale() === "zh-TW";
  let identityCandidate = false;
  try { await identityActor(); identityCandidate = true; } catch { /* Optional owned-development entry only. */ }
  return (
    <div className="catalogue-trust">
      <h1 className="mb-4 text-3xl font-semibold">
        <T id="account.trust" />
      </h1>
      {enabled && <FaceComparison onboardingStep={await professorStep(user) ?? undefined} />}
      {participant && !enabled && <p className="context-panel mb-6" role="status">
        {zh ? "目前無法使用人臉比對，請稍後再試。" : "Face comparison is currently unavailable. Please try again later."}
      </p>}
      {identityCandidate && <p className="mb-6"><Link href="/account/identity" className="underline">Identity assurance simulation / 身分驗證模擬（僅限開發測試）</Link></p>}
      <TrustProfile profile={profile} />
      <Link href="/customer-service" className="underline">
        <T id="nav.support" />
      </Link>
    </div>
  );
}
