"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatRentalTime } from "@/lib/booking-time";

type Photos = { idPhoto: string; selfie: string; consentedAt: string };

export function SignupPhotos({ userId, viewerId }: { userId: number; viewerId: number }) {
  const [purpose, setPurpose] = useState("");
  const [photos, setPhotos] = useState<Photos | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  const urls = useRef<string[]>([]);

  const release = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
    for (const url of urls.current) URL.revokeObjectURL(url);
    urls.current = [];
  }, []);

  const hide = useCallback(() => {
    release();
    setPurpose("");
    setPhotos(null);
    setBusy(false);
    setError("");
  }, [release]);

  useEffect(() => {
    const onVisibility = () => { if (document.hidden) hide(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", hide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", hide);
      release();
    };
  }, [hide, release]);

  useEffect(() => {
    if (!photos) return;
    const timer = window.setTimeout(hide, 60_000);
    return () => window.clearTimeout(timer);
  }, [photos, hide]);

  async function reveal() {
    if (!purpose || pending.current || photos || document.hidden) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/users/" + userId + "/signup-photos", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ viewerId, purpose }),
        signal: controller.signal, cache: "no-store", redirect: "error",
      });
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setError(response.status === 404 ? "No saved signup photos for this account."
          : response.status === 401 || response.status === 403 ? "Access denied. Reopen the account after signing in."
          : "Couldn’t load these photos. Try again later.");
        return;
      }
      const data = await response.formData();
      if (controller.signal.aborted || document.hidden) return;
      const consentedAt = data.get("consentedAt");
      if (typeof consentedAt !== "string") throw new Error();
      function createPreview(field: string) {
        const file = data.get(field);
        if (!(file instanceof Blob) || file.type !== "image/jpeg" || !file.size) throw new Error();
        const url = URL.createObjectURL(file);
        urls.current.push(url);
        return url;
      }
      setPhotos({ consentedAt, idPhoto: createPreview("idPhoto"), selfie: createPreview("selfie") });
    } catch {
      if (controller.signal.aborted) return;
      hide();
      setError("Couldn’t display these photos. Try again later.");
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <div className="grid gap-4 text-sm">
      <p>
        Members can choose to save their ID and selfie until account deletion.
        These photos alone cannot establish identity or document authenticity.
        Each review records your admin ID, the account, time and purpose.
      </p>
      {photos ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p role="status">
              Consent recorded <time dateTime={photos.consentedAt}>{formatRentalTime(photos.consentedAt)}</time>.
              Photos hide after one minute or when you leave this tab.
            </p>
            <button type="button" className="action-secondary" onClick={hide}>Hide photos</button>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 print:hidden">
            {(["idPhoto", "selfie"] as const).map(field => (
              <figure key={field}>
                <figcaption className="mb-2 font-semibold">{field === "idPhoto" ? "Photo ID" : "Selfie with ID"}</figcaption>
                <Image
                  unoptimized src={photos[field]} alt={field === "idPhoto" ? "Submitted identification document" : "Member holding their ID"}
                  width={800} height={600} draggable={false} className="h-auto w-full border border-line object-contain"
                  onError={() => { hide(); setError("Couldn’t display these photos."); }}
                />
              </figure>
            ))}
          </div>
        </>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          <label className="grid min-w-0 gap-1">
            Review purpose
            <select className="min-h-11 min-w-0 rounded-lg border bg-surface p-2"
              required disabled={busy} value={purpose} onChange={e => { setPurpose(e.target.value); setError(""); }}>
              <option value="">Choose a purpose</option>
              <option value="ACCOUNT_SECURITY">Account security</option>
              <option value="IDENTITY_REVIEW">Identity review</option>
            </select>
          </label>
          <button type="button" className="action-primary" onClick={reveal} disabled={busy || !purpose}>
            {busy ? "Loading photos…" : "View signup photos"}
          </button>
          {busy && <button type="button" className="action-secondary" onClick={hide}>Cancel</button>}
        </div>
      )}
      {error && <p role="alert" className="text-danger">{error}</p>}
    </div>
  );
}
