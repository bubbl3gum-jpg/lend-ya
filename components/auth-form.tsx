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
  allowPhone?: boolean;
  photos?: "off" | "required" | "unavailable";
};

export function AuthForm({ mode, allowPhone = false, photos = "off" }: AuthFormProps) {
  const [addPhone, setAddPhone] = useState(false);
  const requiresPhone = mode === "register" && allowPhone;
  const showPhone = requiresPhone || (mode === "login" && allowPhone && addPhone);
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
  const contact = showPhone ? phone.trim() : "";
  const [phoneConsent, setPhoneConsent] = useState(false);
  const privateContact = contact && phoneConsent ? { phone: contact, phoneConsent: "unresolved-return-v1" } : null;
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
          if (privateContact) {
            body.set("phone", privateContact.phone);
            body.set("phoneConsent", privateContact.phoneConsent);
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
    setError("");
    if (requiresPhone && !contact) {
      setError(zh ? "請輸入手機號碼以建立帳號。" : "Enter a phone number to create your account.");
      return;
    }
    if (contact && !phoneConsent) {
      setError(zh ? "請同意手機號碼的使用方式。" : "Agree to the private use of this number.");
      return;
    }
    // Validate before either the camera flow or the JSON request.
    if (contact && !/^(?:09[0-9]{8}|\+[1-9][0-9]{7,14})$/.test(contact.replace(/[ -]/g, ""))) {
      setError(zh ? "請輸入台灣手機號碼，或以 + 和國碼開頭。" : "Enter a Taiwan mobile number or use + and the country code.");
      return;
    }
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
          ...privateContact,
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
          <p>{comparisonText(locale).storageTerms}</p>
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

        {mode === "login" && allowPhone && (
          <label lang={locale} className="flex min-h-11 cursor-pointer items-center gap-3 border-t border-line pt-2 text-sm font-medium text-ink">
            <input
              className="size-4 shrink-0 accent-brand"
              type="checkbox"
              disabled={!ready || loading}
              checked={addPhone}
              onChange={event => {
                setAddPhone(event.target.checked);
                if (!event.target.checked) {
                  setPhone("");
                  setPhoneConsent(false);
                }
                setError("");
              }}
            />
            {t("auth.addPhone")}
          </label>
        )}

        {showPhone && (
          <div lang={locale}>
            <label className="block text-sm font-medium text-ink">
              {t("auth.phone")}{requiresPhone && (zh ? "（必填）" : " (required)")}
              <input
                disabled={!ready || loading}
                type="tel"
                required={requiresPhone}
                autoComplete="off"
                maxLength={32}
                value={phone}
                onChange={event => {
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
              {t(mode === "login" ? "auth.loginPhoneHelp" : "auth.phoneHelp")}
            </p>
            {(requiresPhone || contact) && (
              <label className="mt-2 flex min-h-11 cursor-pointer items-start gap-3 text-sm text-ink">
                <input
                  className="mt-1 size-4 shrink-0 accent-brand"
                  type="checkbox"
                  disabled={!ready || loading}
                  checked={phoneConsent}
                  onChange={event => setPhoneConsent(event.target.checked)}
                  required
                />
                {zh
                  ? "我同意 Hustlen’ 加密保存這個測試號碼至帳號刪除。其他會員無法查看。只有負責調查的授權管理員，為準備疑似竊盜案件文件時才能查看。每次查看都會留下紀錄。"
                  : "I agree to Hustlen’ storing this test number encrypted until account deletion. Other members cannot see it. Only the authorized Admin investigating a suspected theft may view it to prepare case documents. Every Admin view is logged."}
              </label>
            )}
          </div>
        )}

        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}

        <button
          type="submit"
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
