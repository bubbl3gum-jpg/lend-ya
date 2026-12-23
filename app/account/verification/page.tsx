import { T } from "@/components/i18n/locale";
import { FaceComparison } from "@/components/face-comparison";
import { currentSessionToken } from "@/lib/auth";
import { knownStagingService } from "@/lib/staging-config";
import { verifiedStagingWorkspace } from "@/lib/staging-workspace";
import { accountPhotoStep, signupPhotoStorageEnabled, photoConsentVersion, registrationConsentVersion } from "@/lib/identity/signup-photos";
import { prisma } from "@/lib/prisma";
import { photoComparisonEnabled, professorStep } from "@/lib/identity/professor-onboarding";
import { readLocale } from "@/lib/i18n/server";
import { identityActor } from "@/lib/identity/service";
import Link from "next/link";
import { getOwnTrustProfile } from "@/lib/trust-profile";
import {
  DEPOSIT_DISCOUNT_PERCENT,
  NO_SHOW_POINTS,
  OWNER_RETURN_POINTS,
  REWARD_POINTS,
  TRUST_BENEFIT_SCORE,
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
        <div className="rounded-xl bg-wash p-4">
          <h2 className="font-semibold">Benefits at {TRUST_BENEFIT_SCORE} points or more</h2>
          <p className="mt-1">
            Your listings get a boost in the default Browse results. When you rent, your deposit is {DEPOSIT_DISCOUNT_PERCENT}% lower on new bookings.
          </p>
        </div>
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
            <dd className="font-semibold">{scoring.misses} total</dd>
            <dd>Missed returns as owner · {scoring.ownerReturnMisses} (−{OWNER_RETURN_POINTS} each)</dd>
            <dd>Other no-shows · {scoring.misses - scoring.ownerReturnMisses} (−{NO_SHOW_POINTS} each)</dd>
          </div>
          {scoring.disputePoints !== undefined && <div>
            <dt className="text-muted">Admin dispute deductions</dt>
            <dd className="font-semibold">−{scoring.disputePoints} points</dd>
          </div>}
        </dl>
        <p>
          Both the owner and renter earn +{REWARD_POINTS} once Admin approves a completed rental bill.
          The same approval pays the owner and returns any deposit. Finish both QR handoffs
          and the final inspection first. Extra condition photos are optional.
        </p>
        <p>
          Test locations count on this staging site. Rentals with a dispute or confirmed no-show
          do not earn an automatic bonus.
          Admin reviews both sides before confirming a no-show. A report alone does not lower your score.
          We apply changes in order, keeping your score between 0 and 100 after each change.
        </p>
        <p>
          If Admin confirms that the owner missed the return, hourly charges stop at the scheduled end time.
          Reversing a decision after the rental ends does not change a bill already calculated at completion.
          If the item still needs to be returned and there’s no open dispute, the participant who missed the return proposes a new time for the other person to approve.
        </p>
      </div>
    </details>
  );
}

// Existing members can opt in without changing the first-sign-in gate used
// elsewhere. The browser only gets a status or a session-bound upload step.
async function accountPhotoChoice(userId: number) {
  const [saved] = await prisma.$queryRaw<{ version: string; expired: boolean }[]>`
    SELECT "consentVersion" AS version, "consentedAt" <= clock_timestamp()-interval '720 hours' AS expired
    FROM "SignupPhotoPair" WHERE "userId"=${userId}`;
  if (saved) {
    if (![photoConsentVersion, registrationConsentVersion].includes(saved.version)) return "legacy" as const;
    if (!saved.expired) return "saved" as const;
    if (!knownStagingService() || !await verifiedStagingWorkspace(prisma)) return "expired" as const;
    await prisma.$queryRaw`SELECT manual_panel.purge_expired_signup_photos()`;
  }
  const token = await currentSessionToken();
  return token ? { step: accountPhotoStep(userId, token) } : undefined;
}

export default async function VerificationPage() {
  const account = await getOwnTrustProfile();
  if (!account) return null;
  const { user, profile, scoring } = account;
  const participant = user.role === "USER" && user.accountStatus === "ACTIVE";
  const enabled = participant && await photoComparisonEnabled(user);
  const onboardingStep = enabled ? await professorStep(user) : null;
  const storage = enabled && signupPhotoStorageEnabled();
  const choice = storage && !onboardingStep ? await accountPhotoChoice(user.id) : undefined;
  const zh = await readLocale() === "zh-TW";
  let identityCandidate = false;
  try { await identityActor(); identityCandidate = true; } catch { /* Optional owned-development entry only. */ }
  return (
    <div className="catalogue-trust">
      <h1 className="mb-4 text-3xl font-semibold">
        <T id="account.trust" />
      </h1>
      {choice === "legacy" && <p className="context-panel mb-6">
        {zh ? "先前儲存的照片不適用新的歸還調查授權。" : "Earlier photos are excluded from the new return investigation consent."}
      </p>}
      {choice === "expired" && <p className="context-panel mb-6">
        {zh ? "照片存取期限已過。" : "The photo access period has ended."}
      </p>}
      {enabled && <FaceComparison key={user.id} onboardingStep={onboardingStep ?? undefined}
        savePhotosAvailable={storage} accountPhotos={choice === "legacy" || choice === "expired" ? undefined : choice} />}
      {participant && !enabled && <p className="context-panel mb-6" role="status">
        {zh ? "目前無法使用人臉比對，請稍後再試。" : "Face comparison is currently unavailable. Please try again later."}
      </p>}
      {identityCandidate && <p className="mb-6"><Link href="/account/identity" className="underline">Identity assurance simulation / 身分驗證模擬（僅限開發測試）</Link></p>}
      <TrustProfile profile={profile} qualifyingRentals={scoring?.rewarded}>
        {scoring && <ScoreDetails scoring={scoring} />}
      </TrustProfile>
      <Link href="/customer-service" className="underline">
        <T id="nav.support" />
      </Link>
    </div>
  );
}
