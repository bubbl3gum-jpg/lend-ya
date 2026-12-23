import Link from "next/link";
import { registrationPhoneEnabled } from "@/lib/identity/registration-phone";
import { AuthForm } from "@/components/auth-form";
import { LocaleProvider } from "@/components/i18n/locale";
import { readLocale } from "@/lib/i18n/server";
import { cameraAssetsReady } from "@/lib/identity/portrait-workspace";
import { registrationPhotosRequired, signupPhotoStorageEnabled } from "@/lib/identity/signup-photos";

export default async function Page() {
  const photos = !registrationPhotosRequired() ? "off"
    : signupPhotoStorageEnabled() && await cameraAssetsReady() ? "required" : "unavailable";
  return (
    <main className="auth-shell">
      <Link href="/" className="heritage-home-brand justify-self-start">Hustlen’</Link>
      <LocaleProvider initialLocale={await readLocale()}>
        <AuthForm mode="register" photos={photos} allowPhone={registrationPhoneEnabled()} />
      </LocaleProvider>
    </main>
  );
}
