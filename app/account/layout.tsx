import { readLocale } from "@/lib/i18n/server";
import { readAppearance } from "@/lib/heritage/appearance";
import { redirect } from "next/navigation";
import { memberWalletEnabled } from "@/lib/wallet/service";
import { getCurrentUser } from "@/lib/auth";
import { SiteHeader } from "@/components/site-header";
import { AccountShell } from "@/components/account-shell";
export default async function AccountLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return (
    <AccountShell
      showListingNotices={user.role === "USER"}
      showWallet={user.role === "USER" && (await memberWalletEnabled(user.id))}
      initialTheme={await readAppearance()}
      initialLocale={await readLocale()}
      header={<SiteHeader catalogue />}
    >
      {children}
    </AccountShell>
  );
}
