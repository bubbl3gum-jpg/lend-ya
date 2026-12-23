"use client";

import { useState, useSyncExternalStore } from "react";

import Link from "next/link";
import { useLocale } from "@/components/i18n/locale";

const subscribeHydration = () => () => {};
const clientReady = () => true;
const serverNotReady = () => false;

type AuthFormProps = {
  mode: "login" | "register";
  allowPhone?: boolean;
};

export function AuthForm({ mode, allowPhone = false }: AuthFormProps) {
  const showPhone = allowPhone && mode === "register";
  const [phoneConsent, setPhoneConsent] = useState(false);
  const { locale, t } = useLocale();
  const ready = useSyncExternalStore(
    subscribeHydration,
    clientReady,
    serverNotReady,
  );
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (showPhone && (!phone.trim() || !phoneConsent)) {
      setError(locale === "zh-TW" ? "請輸入測試號碼並同意保密儲存。" : "Enter a test number and agree to private storage.");
      return;
    }
    setLoading(true);
    setError("");

    try {
      const response = await fetch(`/api/auth/${mode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(mode === "register" ? { name } : {}),
          email,
          password,
          ...(showPhone ? { phone: phone.trim(), phoneConsent: "private-test-v1" } : {}),
        }),
      });

      const payload = await response.json();
      if (!response.ok) {
        throw new Error(payload.error || "Authentication failed.");
      }

      // Authentication changes the server session. Commit a fresh document rather
      // than depending on an in-flight RSC navigation followed by router.refresh().
      // Targets are fixed application paths, never a caller-provided redirect.
      window.location.replace(
        payload.user?.role === "ADMIN" ? "/admin" : "/dashboard",
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Something went wrong.";
      setError(message);
      setLoading(false);
    }
  }

  return (
    <>
      <form
        onSubmit={handleSubmit}
        data-auth-ready={String(ready)}
        aria-busy={!ready || loading}
        className="space-y-4 rounded-2xl border border-line bg-surface p-6 shadow-sm"
      >
        <h2 className="text-2xl font-semibold text-ink">
          {mode === "login" ? "Welcome back" : "Create your account"}
        </h2>

        {mode === "register" && (
          <label className="block text-sm font-medium text-ink">
            Full name
            <input
              disabled={!ready}
              value={name}
              onChange={(event) => setName(event.target.value)}
              className="mt-1 w-full rounded-xl border border-line px-3 py-2 focus:border-emerald-500 focus:outline-none"
              placeholder="Alex Tan"
              required
            />
          </label>
        )}

        <label className="block text-sm font-medium text-ink">
          Email address
          <input
            disabled={!ready}
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="mt-1 w-full rounded-xl border border-line px-3 py-2 focus:border-emerald-500 focus:outline-none"
            placeholder="you@example.com"
            required
          />
        </label>

        <label className="block text-sm font-medium text-ink">
          Password
          <input
            disabled={!ready}
            type="password"
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="mt-1 w-full rounded-xl border border-line px-3 py-2 focus:border-emerald-500 focus:outline-none"
            placeholder={
              mode === "login" ? "Enter your password" : "At least 8 characters"
            }
            required
          />
        </label>

        {showPhone && (
          <div lang={locale}>
            <label className="block text-sm font-medium text-ink">
              {t("auth.phone")}
              <input
                disabled={!ready || loading}
                type="tel"
                required
                autoComplete="off"
                maxLength={32}
                value={phone}
                onChange={(event) => {
                  setPhone(event.target.value);
                  setPhoneConsent(false);
                  setError("");
                }}
                aria-describedby="registration-phone-help"
                className="mt-1 w-full rounded-xl border border-line px-3 py-2 focus:border-emerald-500 focus:outline-none"
                placeholder="+1 202 555 0142"
              />
            </label>
            <p id="registration-phone-help" className="mt-1 text-sm text-muted">
              {t("auth.phoneHelp")}
            </p>
            <label className="mt-2 flex min-h-11 cursor-pointer items-start gap-3 text-sm text-ink">
              <input
                className="mt-1 size-4 shrink-0 accent-brand"
                type="checkbox"
                disabled={!ready || loading}
                checked={phoneConsent}
                onChange={event => setPhoneConsent(event.target.checked)}
                required
              />
              {locale === "zh-TW"
                ? "我同意 Hustlen’ 將這個測試號碼加密儲存在我的帳號中。其他會員無法查看。"
                : "I agree to Hustlen’ storing this test number encrypted on my account. Other members cannot see it."}
            </label>
          </div>
        )}

        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}

        <button
          type="submit"
          disabled={!ready || loading}
          className="w-full rounded-xl bg-action px-4 py-3 font-medium text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {loading
            ? "Please wait..."
            : mode === "login"
              ? "Log in"
              : "Create account"}
        </button>
        {mode === "register" && (
          <p lang={locale} className="text-center text-sm text-muted">
            {t("auth.existingAccount")}{" "}
            <Link
              href="/login"
              className="font-medium text-brand underline underline-offset-4"
            >
              {t("nav.login")}
            </Link>
          </p>
        )}
      </form>
      {mode === "login" ? (
        <div className="mt-4 flex items-center justify-between gap-4 px-1 text-sm">
          <Link
            href="/register"
            className="font-medium text-brand underline decoration-emerald-300 underline-offset-4"
          >
            Create an account
          </Link>
          <Link href="/forgot-password" className="font-medium text-brand underline underline-offset-4">
            Forgot your password?
          </Link>
        </div>
      ) : null}
    </>
  );
}
