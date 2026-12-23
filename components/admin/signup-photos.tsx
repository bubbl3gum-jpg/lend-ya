"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatRentalTime } from "@/lib/booking-time";

type Photos = { phone?: string; pair?: { idPhoto: string; selfie: string; consentedAt: string } };

export function SignupPhotos({ userId, viewerId, bookingId, reported = false }: { userId: number; viewerId: number; bookingId: number; reported?: boolean }) {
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

  async function reveal(documents: boolean) {
    if (pending.current || photos || document.hidden) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/users/" + userId + "/signup-photos", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ viewerId, bookingId, ...(documents ? { documentRequest: "THEFT_DOCUMENTS" } : {}) }),
        signal: controller.signal, cache: "no-store", redirect: "error",
      });
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setError(response.status === 404 ? "No eligible record for this investigation. Check the case status and assigned investigator."
          : response.status === 401 || response.status === 403 ? "Access denied. Reopen the booking after signing in."
          : "Couldn’t load this record. Try again later.");
        return;
      }
      const data = await response.formData();
      if (controller.signal.aborted || document.hidden) return;
      const consentedAt = data.get("consentedAt");
      const phone = data.get("phone");
      if (documents ? typeof phone !== "string" || consentedAt !== null : typeof consentedAt !== "string" || phone !== null)
        throw new Error();
      function createPreview(field: string) {
        const file = data.get(field);
        if (!(file instanceof Blob) || file.type !== "image/jpeg" || !file.size) throw new Error();
        const url = URL.createObjectURL(file);
        urls.current.push(url);
        return url;
      }
      setPhotos({
        phone: typeof phone === "string" ? phone : undefined,
        pair: typeof consentedAt === "string"
          ? { consentedAt, idPhoto: createPreview("idPhoto"), selfie: createPreview("selfie") } : undefined,
      });
    } catch {
      if (controller.signal.aborted) return;
      hide();
      setError("Couldn’t display this record. Try again later.");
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
        Only the investigating Admin can open this record. Photos expire after 30 days. Keep all details private.
        These photos alone cannot establish identity or document authenticity.
        Each view records your admin ID, the booking and the time in the audit log.
      </p>
      {photos ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p role="status">
              {photos.pair && <>Photos saved <time dateTime={photos.pair.consentedAt}>{formatRentalTime(photos.pair.consentedAt)}</time>. </>}
              Details hide after one minute or when you leave this tab.
            </p>
            <button type="button" className="action-secondary" onClick={hide}>Hide details</button>
          </div>
          {photos.phone && <p className="print:hidden">Private phone (unverified) <bdi>{photos.phone}</bdi></p>}
          {photos.pair && <div className="grid gap-4 sm:grid-cols-2 print:hidden">
            {(["idPhoto", "selfie"] as const).map(field => (
              <figure key={field}>
                <figcaption className="mb-2 font-semibold">{field === "idPhoto" ? "Photo ID" : "Selfie with ID"}</figcaption>
                <Image
                  unoptimized src={photos.pair![field]} alt={field === "idPhoto" ? "Submitted identification document" : "Member holding their ID"}
                  width={800} height={600} draggable={false} className="h-auto w-full border border-line object-contain"
                  onError={() => { hide(); setError("Couldn’t display this record."); }}
                />
              </figure>
            ))}
          </div>}
        </>
      ) : (
        <div className="grid justify-items-start gap-4">
          <button type="button" className="action-primary" onClick={() => reveal(false)} disabled={busy}>
            {busy ? "Loading…" : "View signup photos and log access"}
          </button>
          {reported && !busy ? (
            <form className="grid gap-3 border-t border-line pt-4" onSubmit={e => {
              e.preventDefault();
              void reveal(true);
            }}>
              <h3 className="font-semibold">Suspected theft documentation</h3>
              <p>Use the number only for a lawful request from the authorities. Never share it with another member.</p>
              <label className="flex items-start gap-2">
                <input className="mt-1" type="checkbox" required />
                I confirm that theft is suspected and the phone number is required for official documents for this police report.
              </label>
              <button type="submit" className="action-secondary justify-self-start">Reveal phone and log access</button>
            </form>
          ) : !reported && <p>Phone access requires a recorded police report and a document request for suspected theft.</p>}
          {busy && <button type="button" className="action-secondary" onClick={hide}>Cancel</button>}
        </div>
      )}
      {error && <p role="alert" className="text-danger">{error}</p>}
    </div>
  );
}
