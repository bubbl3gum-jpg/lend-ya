import Link from "next/link";
import { signupPhoneMode } from "@/lib/identity/registration-phone";
import { AuthForm } from "@/components/auth-form";
import { LocaleProvider } from "@/components/i18n/locale";
import { readLocale } from "@/lib/i18n/server";
import { cameraAssetsReady } from "@/lib/identity/portrait-workspace";
import { registrationPhotosRequired, signupPhotoStorageEnabled } from "@/lib/identity/signup-photos";

export default async function Page() {
  const phone = signupPhoneMode();
  const locale = await readLocale();
  const photos = !registrationPhotosRequired() ? "off"
    : signupPhotoStorageEnabled() && await cameraAssetsReady() ? "required" : "unavailable";
  return (
    <main className="auth-shell">
      <Link href="/" className="heritage-home-brand justify-self-start">Hustlen’</Link>
      <LocaleProvider initialLocale={locale}>
        {phone === "unavailable" ? (
          <div lang={locale} className="space-y-4 rounded-2xl border border-line bg-surface p-6">
            <p role="alert" className="text-danger">{locale === "zh-TW"
              ? "暫時無法安全儲存手機號碼，請稍後再註冊。"
              : "We can’t securely save your phone number right now. Please try signing up later."}</p>
            <Link className="text-brand underline" href="/login">{locale === "zh-TW" ? "登入" : "Log in"}</Link>
          </div>
        ) : <AuthForm mode="register" photos={photos} allowPhone={phone === "required"} />}
      </LocaleProvider>
    </main>
  );
}
