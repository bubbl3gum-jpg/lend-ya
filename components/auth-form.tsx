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
  contacts?: "off" | "required" | "unavailable";
  photos?: "off" | "required" | "unavailable";
};

export function AuthForm({ mode, photos = "off", contacts = "off" }: AuthFormProps) {
  const { locale, t } = useLocale();
  const zh = locale === "zh-TW";
  const requiresPhotos = mode === "register" && photos !== "off";
  const ready = useSyncExternalStore(
    subscribeHydration,
    clientReady,
    serverNotReady,
  );
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [camera, setCamera] = useState(false);
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [contact, setContact] = useState<{ stage: "start" | "email" | "sms" | "complete"; proof?: string }>({ stage: "start" });
  const showContacts = mode === "register" && contacts === "required";
  const contactAction = showContacts && contact.stage !== "complete";
  const editing = !showContacts || (contact.stage === "start" && !loading);
  const codeLabel = contact.stage === "email"
    ? (zh ? "電子郵件驗證碼" : "Email code")
    : (zh ? "簡訊驗證碼" : "SMS code");
  if (camera) {
    return <div className="signup-camera min-w-0">
      <FaceComparison registration={{
        back: () => setCamera(false),
        submit(body, signal) {
          // Send the credentials only once, together with the approved pair.
          body.set("name", name);
          body.set("email", email);
          body.set("password", password);
          if (showContacts && contact.proof) {
            body.set("phone", phone);
            body.set("contactProof", contact.proof);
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
    if (loading || contacts === "unavailable" || photos === "unavailable") return;
    if (contactAction) {
      setLoading(true);
      try {
        const response = await fetch("/api/auth/register/contact", {
          method: "POST", credentials: "same-origin", redirect: "error",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, phone, code, ...contact }),
        });
        if (response.ok) {
          setContact(await response.json());
          setCode("");
        } else if (response.status === 429) {
          setError(zh ? "請於 15 分鐘後再試。" : "Please wait 15 minutes before trying again.");
        } else if (response.status === 422) {
          setError(zh ? "驗證碼無效或已過期。請重試或重新開始。" : "Invalid or expired code. Try again or start over.");
        } else if (response.status === 400) {
          setError(zh ? "請檢查電子郵件和國際電話號碼。" : "Check your email and international phone number.");
        } else throw Error();
      } catch {
        setError(zh ? "暫時無法驗證，請稍後重新開始。" : "Verification unavailable. Start over in a moment.");
      } finally { setLoading(false); }
      return;
    }
    if (requiresPhotos) {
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
          name,
          email,
          password,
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
            readOnly={!editing}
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

        {contacts === "unavailable" && <p role="alert" className="text-sm text-danger">
          {zh ? "暫時無法驗證電子郵件和手機，請稍後再試。" : "Email and phone verification are unavailable. Try again later."}
        </p>}
        {showContacts && <fieldset lang={locale} className="space-y-3 text-sm" disabled={!ready || loading}>
          <label className="block font-medium text-ink">
            {zh ? "手機號碼（含國碼）" : "Mobile number with country code"}
            <input type="tel" autoComplete="tel" required value={phone} readOnly={!editing} maxLength={24}
              placeholder="+886…" onChange={e => setPhone(e.target.value)}
              className="mt-1 w-full rounded-xl border border-line px-3 py-2" />
          </label>
          {contact.stage === "start" ? (
            <p>{zh ? "我們將透過 Twilio Verify 寄送電子郵件驗證碼，接著傳送簡訊。手機號碼會加密保存至帳號刪除。"
              : "We use Twilio Verify to send an email code, then a text. We keep your phone number encrypted until account deletion."}</p>
          ) : <>
            {contact.stage === "complete" ? <p role="status">
              {zh ? "電子郵件與手機驗證完成。請在 20 分鐘內完成照片步驟。"
                : "Email and phone confirmed. Finish the photo check within 20 minutes."}
            </p> : <label className="block font-medium text-ink">
              {codeLabel}
              <input type="text" inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{4,10}"
                value={code} maxLength={10} onChange={e => setCode(e.target.value)}
                className="mt-1 w-full rounded-xl border border-line px-3 py-2" />
            </label>}
            <button type="button" className="text-brand underline" onClick={() => {
              setContact({ stage: "start" }); setCode(""); setError("");
            }}>{zh ? "修改資料或重新開始驗證" : "Edit details or restart verification"}</button>
          </>}
        </fieldset>}

        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}

        <button
          type="submit"
          disabled={!ready || loading || photos === "unavailable" || contacts === "unavailable"}
          className="w-full rounded-xl bg-action px-4 py-3 font-medium text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {loading
            ? "Please wait..."
            : mode === "login"
              ? "Log in"
              : contactAction ? (contact.stage === "start" ? (zh ? "寄送電子郵件驗證碼" : "Send email code")
                : contact.stage === "email" ? (zh ? "驗證電子郵件並傳送簡訊" : "Verify email and send SMS")
                : (zh ? "驗證手機" : "Verify phone"))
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
