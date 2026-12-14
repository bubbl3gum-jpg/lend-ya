import { T } from "@/components/i18n/locale";
import { FaceComparison } from "@/components/face-comparison";
import { photoComparisonEnabled, professorStep } from "@/lib/identity/professor-onboarding";
import { readLocale } from "@/lib/i18n/server";
import { identityActor } from "@/lib/identity/service";
import Link from "next/link";
import { getOwnTrustProfile } from "@/lib/trust-profile";
import {
  GRACE_MINUTES,
  NO_SHOW_POINTS,
  REWARD_POINTS,
  type TrustSummary,
} from "@/lib/trust/policy";
import { TrustProfile } from "@/components/trust-profile";

function ScoreDetails({ scoring }: { scoring: TrustSummary }) {
  return (
    <details className="rounded-2xl border bg-surface px-5 py-2">
      <summary className="cursor-pointer py-3 font-semibold text-brand">
        How your trust score works
      </summary>
      <div className="space-y-3 border-t border-line py-4 text-sm">
        <dl className="grid gap-3 sm:grid-cols-3">
          <div>
            <dt className="text-muted">Starting score</dt>
            <dd className="font-semibold">{scoring.base} / 100</dd>
          </div>
          <div>
            <dt className="text-muted">Qualifying rentals</dt>
            <dd className="font-semibold">{scoring.rewarded} · +{REWARD_POINTS} each</dd>
          </div>
          <div>
            <dt className="text-muted">Confirmed no-shows</dt>
            <dd className="font-semibold">{scoring.misses} · −{NO_SHOW_POINTS} each</dd>
          </div>
        </dl>
        <p>
          As an owner or renter, you can earn points once per completed rental.
          Add your own item photos at pickup and return. Both handoffs need verified MRT check-ins and QR receipts. The renter must confirm
          pickup and the owner must confirm return no more than {GRACE_MINUTES} minutes
          late. The owner must also accept the return after inspection.
        </p>
        <p>
          Rentals with disputes, confirmed no-shows or test locations earn no
          points. A report alone does not lower your score. We apply changes in
          order, keeping your score between 0 and 100 after each change.
        </p>
      </div>
    </details>
  );
}

export default async function VerificationPage() {
  const account = await getOwnTrustProfile();
  if (!account) return null;
  const { user, profile, scoring } = account;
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
      <TrustProfile profile={profile}>
        {scoring && <ScoreDetails scoring={scoring} />}
      </TrustProfile>
      <Link href="/customer-service" className="underline">
        <T id="nav.support" />
      </Link>
    </div>
  );
}
