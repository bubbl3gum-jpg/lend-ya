"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useLocale } from "@/components/i18n/locale";
import type { MessageId } from "@/lib/i18n/catalogues";

export function SelfPhone({ view, onExpired }: { view: string; onExpired: () => void }) {
  const { t } = useLocale();
  const input = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageId | null>(null);
  const [phone, setPhone] = useState<string | null>();

  function close() {
    request.current?.abort();
    request.current = null;
    if (input.current) input.current.value = "";
    setAsking(false);
    setBusy(false);
    setPhone(undefined);
    setError(null);
  }

  useEffect(() => {
    function hide() {
      if (document.hidden) close();
    }
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", close);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", close);
      request.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (phone === undefined) return;
    const timeout = window.setTimeout(close, 30_000);
    return () => window.clearTimeout(timeout);
  }, [phone]);
  useEffect(() => {
    if (asking && !busy) input.current?.focus();
  }, [asking, busy]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!input.current || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const body = JSON.stringify({ currentPassword: input.current.value });
    input.current.value = "";
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/account/phone", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Hustlen-Phone-View": view },
        cache: "no-store", mode: "same-origin", redirect: "error",
        signal: controller.signal, body,
      });
      const data = response.ok ? await response.json() : null;
      if (controller.signal.aborted || document.hidden) return;
      if (response.status === 401) return onExpired();
      if (response.status === 429) return setError("password.limited");
      if (response.status === 400) return setError("account.phoneWrong");
      if (!data || !(data.phone === null ||
          (typeof data.phone === "string" && /^\+[1-9][0-9]{7,14}$/.test(data.phone)))) {
        return setError("account.phoneError");
      }
      setAsking(false);
      setPhone(data.phone);
    } catch {
      if (!controller.signal.aborted) setError("account.phoneError");
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <dl className="catalogue-record">
      <div>
        <dt>{t("account.phone")}</dt>
        <dd className="min-w-0">
          {phone !== undefined ? (
            <div className="flex flex-wrap items-center gap-3">
              <span dir="auto" className="break-all">{phone ?? t("account.phoneMissing")}</span>
              <button type="button" className="action-secondary min-h-11" onClick={close}>
                {t(phone ? "account.phoneHide" : "install.close")}
              </button>
            </div>
          ) : (
            <>
              <small id="phone-view-help">{t("account.phoneHelp")}</small>
              {asking ? (
                <form className="catalogue-form mt-3" onSubmit={submit} aria-busy={busy}>
                  <label htmlFor="self-phone-password">{t("password.current")}</label>
                  <input ref={input} id="self-phone-password" type="password" className="w-full min-w-0"
                    autoComplete="current-password" maxLength={128} required disabled={busy}
                    aria-describedby="phone-view-help" />
                  {error && <p className="catalogue-error" role="alert">{t(error)}</p>}
                  <div className="flex flex-wrap gap-2">
                    <button type="submit" className="catalogue-button heritage-press" disabled={busy}>
                      {t(busy ? "account.phoneBusy" : "account.phoneView")}
                    </button>
                    <button type="button" className="action-secondary min-h-11" onClick={close}>
                      {t("editor.cancel")}
                    </button>
                  </div>
                </form>
              ) : (
                <button type="button" className="action-secondary mt-2 min-h-11" onClick={() => setAsking(true)}>
                  {t("account.phoneView")}
                </button>
              )}
            </>
          )}
        </dd>
      </div>
    </dl>
  );
}
