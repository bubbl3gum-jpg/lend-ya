import { LocaleProvider } from "@/components/i18n/locale";
import { readLocale } from "@/lib/i18n/server";
import { LogoutButton } from "./logout-button";
import { SamplePortraitPractice } from "./sample-portrait-practice";

export async function ProfessorOnboarding({ step }: { step: string }) {
  const locale = await readLocale();
  const zh = locale === "zh-TW";
  return (
    <LocaleProvider initialLocale={locale}>
      <main className="mx-auto grid max-w-3xl gap-5 px-5 py-10">
        <div className="flex items-center justify-between gap-4">
          <p className="text-sm font-semibold text-brand">{zh ? "示範帳號 · 首次設定" : "Professor demo · First sign-in"}</p>
          <LogoutButton />
        </div>
        <h1 className="text-3xl font-semibold">{zh ? "完成一次相機練習" : "Complete your one-time camera practice"}</h1>
        <p>{zh ? "拍攝示範卡，再手持同一張卡自拍並依指示移動。請勿使用真實證件。"
          : "Photograph a sample card, hold it beside your face and follow the movement prompt. Use a practice portrait only. You can sign out and start again later."}</p>
        <SamplePortraitPractice onboardingStep={step} />
      </main>
    </LocaleProvider>
  );
}
