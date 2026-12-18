import { LocaleProvider } from "@/components/i18n/locale";
import { signupPhotoStorageEnabled } from "@/lib/identity/signup-photos";
import { readLocale } from "@/lib/i18n/server";
import { LogoutButton } from "./logout-button";
import { FaceComparison } from "./face-comparison";

export async function ProfessorOnboarding({ step }: { step: string }) {
  const locale = await readLocale();
  const zh = locale === "zh-TW";
  return (
    <LocaleProvider initialLocale={locale}>
      <main className="mx-auto grid max-w-5xl gap-4 px-4 py-6 sm:px-6">
        <div className="flex items-center justify-between gap-4">
          <p className="text-sm font-semibold text-brand">{zh ? "首次登入" : "First sign-in"}</p>
          <LogoutButton />
        </div>
        <h1 className="text-3xl font-semibold">{zh ? "完成一次人臉比對" : "Complete your one-time face comparison"}</h1>
        <FaceComparison onboardingStep={step} savePhotosAvailable={signupPhotoStorageEnabled()} />
      </main>
    </LocaleProvider>
  );
}
