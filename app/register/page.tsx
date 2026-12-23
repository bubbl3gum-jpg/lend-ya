import Link from "next/link";
import { registrationPhoneEnabled } from "@/lib/identity/registration-phone";
import { AuthForm } from "@/components/auth-form";
import { LocaleProvider } from "@/components/i18n/locale";
import { readLocale } from "@/lib/i18n/server";

export default async function Page() {
  return (
    <main className="auth-shell">
      <Link href="/" className="heritage-home-brand justify-self-start">Hustlen’</Link>
      <LocaleProvider initialLocale={await readLocale()}>
        <AuthForm mode="register" allowPhone={registrationPhoneEnabled()} />
      </LocaleProvider>
    </main>
  );
}
