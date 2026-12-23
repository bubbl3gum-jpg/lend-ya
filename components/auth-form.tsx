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
  const [addPhone, setAddPhone] = useState(false);
  const showPhone = allowPhone && (mode === "register" || addPhone);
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
          ...(showPhone && phone.trim() ? { phone: phone.trim() } : {}),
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

        {mode === "login" && allowPhone && (
          <label lang={locale} className="flex min-h-11 cursor-pointer items-center gap-3 border-t border-line pt-2 text-sm font-medium text-ink">
            <input
              className="size-4 shrink-0 accent-brand"
              type="checkbox"
              disabled={!ready || loading}
              checked={addPhone}
              onChange={event => {
                setAddPhone(event.target.checked);
                if (!event.target.checked) setPhone("");
                setError("");
              }}
            />
            {t("auth.addPhone")}
          </label>
        )}

        {showPhone && (
          <div lang={locale}>
            <label className="block text-sm font-medium text-ink">
              {t("auth.phone")}
              <input
                disabled={!ready || loading}
                type="tel"
                autoComplete="off"
                maxLength={32}
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                aria-describedby="registration-phone-help"
                className="mt-1 w-full rounded-xl border border-line px-3 py-2 focus:border-emerald-500 focus:outline-none"
                placeholder="+1 202 555 0142"
              />
            </label>
            <p id="registration-phone-help" className="mt-1 text-sm text-muted">
              {t(mode === "login" ? "auth.loginPhoneHelp" : "auth.phoneHelp")}
            </p>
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
