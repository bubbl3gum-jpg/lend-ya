import { memberBadge } from "@/lib/trust/member-scores";
import { Suspense } from "react";
import Link from "next/link";
import { T } from "@/components/i18n/locale";
import { HeritageAccountMenu } from "@/components/heritage/account-menu";
import { HeaderPreferences, HeritageSurface } from "@/components/heritage/experience";
import { MarketplaceNavigation } from "@/components/marketplace/navigation";
import { readLocale } from "@/lib/i18n/server";
import { MarketplaceHeaderFrame } from "@/components/marketplace/navigation";
import { readAppearance } from "@/lib/heritage/appearance";
import { chatAvailable } from "@/lib/chat/config";
import { getCurrentUser } from "@/lib/auth";
import { LogoutButton } from "@/components/logout-button";
import { ListingNoticePopup } from "@/components/listing-notices";
import { MemberAnnouncements } from "@/components/member-announcements";
import { stagingMemberNotices } from "@/lib/announcements/service";
import { stagingOrigin } from "@/lib/staging-config";

async function PublishedAnnouncements() {
  const notices = await stagingMemberNotices().catch(() => null);
  if (notices?.length === 0) return null;
  return <MemberAnnouncements notices={notices} />;
}

// `catalogue` means an existing HeritageSurface owns this header; standalone callers get only themed chrome.
export async function SiteHeader({
  catalogue = false,
}: { catalogue?: boolean } = {}) {
  const currentUser = await getCurrentUser();
  const header = (
    <MarketplaceHeaderFrame
      suspended={currentUser?.accountStatus === "SUSPENDED"}
    >
      <div className="heritage-navigation-controls flex min-w-0 max-w-full flex-wrap items-center gap-2 text-sm font-medium">
        <MarketplaceNavigation
          key={currentUser?.id}
          rentalUserId={currentUser?.role === "USER" && currentUser.accountStatus === "ACTIVE" ? currentUser.id : null}
          inboxUserId={currentUser && chatAvailable(currentUser.id) ? currentUser.id : null}
        />
        <HeaderPreferences />
        {currentUser ? (
          <>
            <HeritageAccountMenu
              name={currentUser.name}
              badge={currentUser.role === "USER" ? await memberBadge(currentUser.id) : undefined}
              actions={<LogoutButton />}
              links={[
                ...(currentUser.role === "ADMIN"
                  ? [{ href: "/admin", label: "nav.admin" as const }]
                  : []),
                { href: "/dashboard", label: "nav.dashboard" as const },
                { href: "/account", label: "nav.settings" as const },
                {
                  href: `/profile/${currentUser.id}`,
                  label: "nav.profile" as const,
                },
                { href: "/account/activity", label: "nav.activity" as const },
                {
                  href: "/dashboard#listings",
                  label: "nav.myListings" as const,
                },
                {
                  href: "/dashboard#borrowings",
                  label: "nav.borrowings" as const,
                },
                {
                  href: "/account/verification",
                  label: "nav.trust" as const,
                },
              ]}
            />
            <div className="heritage-header-logout">
              <LogoutButton />
            </div>
          </>
        ) : (
          <>
            <Link className="heritage-auth-link" href="/login">
              <T id="nav.login" />
            </Link>
            <Link className="heritage-auth-link" href="/register">
              <T id="nav.signup" />
            </Link>
          </>
        )}
      </div>
    </MarketplaceHeaderFrame>
  );
  const content = (
    <>
      {header}
      {currentUser?.role === "USER" && <ListingNoticePopup key={currentUser.id} viewer={currentUser.id} />}
      {currentUser && stagingOrigin() ? (
        <Suspense fallback={null}>
          <PublishedAnnouncements />
        </Suspense>
      ) : null}
    </>
  );
  return catalogue ? content : (
    <HeritageSurface
      chromeOnly
      initialTheme={await readAppearance()}
      initialLocale={await readLocale()}
    >
      {content}
    </HeritageSurface>
  );
}
