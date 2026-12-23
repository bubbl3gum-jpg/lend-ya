"use client";
import { PasswordChange } from "@/components/password-change";
import { useState } from "react";
import Link from "next/link";
import { useLocale } from "@/components/i18n/locale";
import { SelfPhone } from "@/components/self-phone";
import { AccountSettings } from "@/components/account-settings";
export function AccountDetails({
  passwordCandidate = false,
  phoneView,
  name,
  email,
  suspended,
  adminSecurity,
}: {
  passwordCandidate?: boolean;
  phoneView?: string;
  name: string;
  email: string;
  suspended: boolean;
  adminSecurity: boolean;
}) {
  const { t } = useLocale();
  const [sessionExpired, setSessionExpired] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const [passwordBusy, setPasswordBusy] = useState(false);
  return (
    <>
      <section className="catalogue-section" aria-labelledby="details-title">
        <div className="catalogue-section-title">
          <p className="catalogue-eyebrow">{t("account.details")}</p>
          <h2 id="details-title">{t("account.nameTitle")}</h2>
          <p>{t("account.nameIntro")}</p>
        </div>
        <AccountSettings
          readOnly={revoked || passwordBusy}
          name={name}
          onSessionExpired={() => setSessionExpired(true)}
        />
        <dl className="catalogue-record">
          <div>
            <dt>{t("account.email")}</dt>
            <dd>
              {sessionExpired ? t("account.hidden") : email}
              <small>{t("account.emailNote")}</small>
            </dd>
          </div>
        </dl>
        {phoneView && !sessionExpired && !passwordBusy && (
          <SelfPhone key={phoneView} view={phoneView} onExpired={() => setSessionExpired(true)} />
        )}
        <dl className="catalogue-record">
          <div>
            <dt>{t("account.status")}</dt>
            <dd>
              {sessionExpired
                ? t("account.hidden")
                : t(suspended ? "account.suspended" : "account.active")}
            </dd>
          </div>
        </dl>

      </section>
      {passwordCandidate && (
        <PasswordChange
          onBusyChange={setPasswordBusy}
          onRevoked={() => {
            setSessionExpired(true);
            setRevoked(true);
          }}
        />
      )}
      <section className="catalogue-section account-security-note">
        <h2>{t("account.security")}</h2>
        {!passwordCandidate && <p>{t("account.passwordUnavailable")}</p>}
        <p>{t("account.sessionUnavailable")}</p>
        {adminSecurity && !sessionExpired ? (
          <Link href="/admin/account-security">
            {t("account.adminSession")}
          </Link>
        ) : null}
      </section>
    </>
  );
}
