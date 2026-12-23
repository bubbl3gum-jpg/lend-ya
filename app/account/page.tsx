import { passwordChangeAvailable } from "@/lib/password-change/service";
import { currentSessionToken, getCurrentUser } from "@/lib/auth";
import { registrationPhoneEnabled } from "@/lib/identity/registration-phone";
import { phoneViewTag } from "@/lib/identity/self-phone";
import { recoveryAccountEligible } from "@/lib/password-account";
import { prisma } from "@/lib/prisma";
import { AccountDetails } from "@/components/account-details";
export default async function AccountPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  const token = registrationPhoneEnabled() && user.accountStatus === "ACTIVE" &&
    await recoveryAccountEligible(prisma, user.id) ? await currentSessionToken() : null;
  return (
    <AccountDetails
      phoneView={token ? phoneViewTag(token) : undefined}
      passwordCandidate={await passwordChangeAvailable()}
      name={user.name}
      email={user.email}
      suspended={user.accountStatus === "SUSPENDED"}
      adminSecurity={user.role === "ADMIN" && user.accountStatus === "ACTIVE"}
    />
  );
}
