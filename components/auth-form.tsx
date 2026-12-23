"use client";

import { useState, useSyncExternalStore } from "react";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useLocale } from "@/components/i18n/locale";
import { comparisonText } from "@/lib/i18n/face-comparison";

const FaceComparison = dynamic(() => import("./face-comparison").then(mod => mod.FaceComparison));

const subscribeHydration = () => () => {};
const clientReady = () => true;
const serverNotReady = () => false;

type AuthFormProps = {
  mode: "login" | "register";
  photos?: "off" | "required" | "unavailable";
  allowPhone?: boolean;
};

export function AuthForm({ mode, photos = "off", allowPhone = false }: AuthFormProps) {
  const showPhone = allowPhone && mode === "register";
  const [phoneConsent, setPhoneConsent] = useState(false);
  const { locale, t } = useLocale();
  const zh = locale === "zh-TW";
  const requiresPhotos = mode === "register" && photos !== "off";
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
  const [camera, setCamera] = useState(false);
  if (camera) {
    return <div className="signup-camera min-w-0">
      <FaceComparison registration={{
        back: () => setCamera(false),
        submit(body, signal) {
          // Send the credentials only once, together with the approved pair.
          body.set("name", name);
          body.set("email", email);
          body.set("password", password);
          if (showPhone) {
            body.set("phone", phone.trim());
            body.set("phoneConsent", "private-test-v1");
          }
          return fetch("/api/auth/register", {
            method: "POST", body, signal, redirect: "error", credentials: "same-origin",
          });
        },
      }} />
    </div>;
  }
  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (showPhone && (!phone.trim() || !phoneConsent)) {
      setError(locale === "zh-TW" ? "請輸入測試號碼並同意保密儲存。" : "Enter a test number and agree to private storage.");
      return;
    }
    setError("");
    if (requiresPhotos) {
      if (photos === "unavailable") return;
      if (!name.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
        setError(zh ? "請填寫姓名及有效的電子郵件地址。" : "Enter your name and a valid email address.");
        return;
      }
      setCamera(true);
      return;
    }
    setLoading(true);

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

        {requiresPhotos && <div lang={locale} className="space-y-1 border-l-2 border-brand pl-3 text-sm">
          <p className="font-semibold">{comparisonText(locale).signupStorageIntro}</p>
          <p>{zh ? "比對成功後，照片會加密保存至帳號刪除，僅供獲授權的管理員進行安全審查。"
            : "After a match, we keep both photos encrypted until the account is deleted. Only authorized admins can view them for safety reviews."}</p>
          {photos === "unavailable" && <p role="alert" className="text-danger">
            {zh ? "暫時無法進行照片檢查，請稍後再試。" : "The photo check is unavailable. Please try again later."}
          </p>}
        </div>}

        {mode === "register" && (
          <label className="block text-sm font-medium text-ink">
            Full name
            <input
              disabled={!ready}
              value={name}
              maxLength={120}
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
            maxLength={mode === "register" ? 254 : undefined}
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
            minLength={mode === "register" ? 8 : undefined}
            maxLength={mode === "register" ? 128 : undefined}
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
          data-motion={loading ? "progress" : undefined}
          disabled={!ready || loading || photos === "unavailable"}
          className="w-full rounded-xl bg-action px-4 py-3 font-medium text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {loading
            ? "Please wait..."
            : mode === "login"
              ? "Log in"
              : requiresPhotos ? (zh ? "繼續" : "Continue") : "Create account"}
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
