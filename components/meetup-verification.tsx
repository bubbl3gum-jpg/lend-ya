"use client";
import { useHandoffClips } from "./handoff-video";
import { PreparationCamera } from "./preparation-camera";
import type { MeetingPoint } from "@/lib/meetup/counter";
import type { Appointment } from "@/lib/meetup/appointment";
import { MeetupCountdown } from "./meetup-countdown";
import { MeetupDirections } from "./meetup-directions";
import { useLocale } from "./i18n/locale";
import { formatRentalTime } from "@/lib/booking-time";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { useRouter } from "next/navigation";
import {
  cameraDiagnostic,
  cameraErrorCategory,
} from "@/lib/camera-diagnostics";
import type { IScannerControls } from "@zxing/browser";
// The same guidance can arrive in a status update or a rejected action.
// Keep server responses intact and explain them at the point of display.
function meetupMessage(message: string, zh: boolean) {
  switch (message) {
    case "Location is not verified. Both participants must explicitly acknowledge reduced assurance with a reason.":
      return zh
        ? "尚未驗證位置。請雙方各自在「定位問題與替代方案」填寫原因並同意。"
        : "Location unverified. Both people must give a reason and agree under Location issues & alternatives.";
    case "Explicitly acknowledge reduced assurance and give a reason (5–500 characters).":
      return zh
        ? "請勾選同意，並以一行文字說明原因（5 至 500 字）。"
        : "Check the box and give a reason in one line (5–500 characters).";
    case "Fresh checks from both participants and unavailable/inaccurate location are required. Outside-area readings need a new check or assistance.":
      return zh
        ? "雙方都需要有效的報到紀錄，且其中一方無法定位或定位不準。若超出範圍，請重新報到或回報會合問題。"
        : "Both check-ins must be current and at least one phone must have a GPS problem. Outside the area? Check in again at the station or ask for help.";
    case "Fallback cannot replace simulated-location checks.":
      return zh ? "測試時仍需使用模擬位置報到。" : "For this test, check in at the simulated location.";
    default:
      return message;
  }
}

class MeetupSessionEnded extends Error {}
type Check = {
  id: number;
  userId: number;
  outcome: string;
  retired?: boolean;
  reason: string;
  expiresAt: string;
};
type State = {
  enabled: boolean;
  canEnroll?: boolean;
  automatic?: boolean;
  manualCodeAllowed?: boolean;
  readyForEvidence?: boolean;
  blockedReason?: string;
  temporaryLocation?: {
    allowed: boolean;
    revision?: string;
    active: {
      generation: string;
      expiresAt: string;
      acknowledged: boolean;
      bothAcknowledged: boolean;
    } | null;
  } | null;
  purpose?: "PICKUP" | "RETURN";
  bookingStatus?: string;
  physicalStage?: string;
  station?: { name: string; canonicalId: string | null; radiusMeters: number };
  point?: MeetingPoint | null;
  appointment?: Appointment | null;
  asOf: number;
  checks?: { owner: Check | null; borrower: Check | null };
  fallback?: {
    ownerAckAt: string | null;
    borrowerAckAt: string | null;
    ownerReason: string | null;
    borrowerReason: string | null;
  } | null;
  challenge?: {
    id: string;
    expiresAt: string;
    consumedAt: string | null;
    confirmationExpiresAt: string | null;
    confirmationEligible: boolean;
    completedAt: string | null;
    verifierId: number;
  } | null;
};
export function MeetupVerification({
  bookingId,
  userId,
  isOwner,
  bookingStatus,
  physicalStage,
  onState,
  videosEnabled = false,
  returnCamera = false,
  required = false,
}: {
  bookingId: number;
  userId: number;
  isOwner: boolean;
  bookingStatus: string;
  physicalStage: string;
  videosEnabled?: boolean;
  returnCamera?: boolean;
  required?: boolean;
  onState: (
    enabled: boolean,
    proof: string | null,
    readyForEvidence?: boolean,
  ) => void;
}) {
  const clips = useHandoffClips(bookingId, "RECEIPT_OWNER", videosEnabled && isOwner);
  const [captures,setCaptures] = useState<{proof:string; files:File[]} | null>(null);
  const zh = useLocale().locale === "zh-TW";
  const router = useRouter(),
    [data, setData] = useState<State | null>(null),
    [error, setError] = useState(""),
    [feedback, setFeedback] = useState(""),
    [busy, setBusy] = useState(false),
    [reason, setReason] = useState(""),
    [fallbackAck, setFallbackAck] = useState(false),
    [simulationAck, setSimulationAck] = useState(false),
    [physical, setPhysical] = useState(false),
    [code, setCode] = useState(""),
    [issued, setIssued] = useState<{
      challengeId: string;
      image: string;
      code: string;
      expiresAt: string;
    } | null>(null),
    [clock, setClock] = useState(0),
    [camera, setCamera] = useState(false),
    [assistanceReason, setAssistanceReason] = useState("LOCATION_PROBLEM");
  const mounted = useRef(false),
    sessionEnded = useRef(false),
    statusRequest = useRef<AbortController | null>(null),
    pollGeneration = useRef(0),
    haltPolling = useRef<() => void>(() => {});
  const phaseRef = useRef<string | undefined>(undefined);
  const pickupSnapshot = useRef<string | undefined>(undefined);
  const developerModeRevision = useRef<string | null | undefined>(undefined);
  const cameraGeneration = useRef(0);
  const cameraStream = useRef<MediaStream | null>(null);
  const trackCleanup = useRef<(() => void) | null>(null);
  const issueRetry = useRef<string | null>(null);
  const video = useRef<HTMLVideoElement>(null),
    controls = useRef<IScannerControls | null>(null),
    scanBusy = useRef(false),
    verifyRetry = useRef<{ signature: string; key: string } | null>(null),
    arrivalRetry = useRef<{
      body: Record<string, unknown>;
      key: string;
    } | null>(null);
  const api = useCallback(
    async (operation: string, body?: object, signal?: AbortSignal) => {
      const r = await fetch(`/api/bookings/${bookingId}/meetup/${operation}`, {
        method: body ? "POST" : "GET",
        cache: "no-store",
        ...(signal ? { signal } : {}),
        ...(body instanceof FormData ? {body} : {
          headers: { "Content-Type": "application/json" },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
      });
      if (r.status === 401 && signal) throw new MeetupSessionEnded();
      const result = await r.json();
      if (!r.ok) {
        // Preserve the retry key for a lost response, but a rejected GPS
        // reading needs a fresh browser sample on the next attempt.
        if (operation === "checkin" && r.status >= 400 && r.status < 500)
          arrivalRetry.current = null;
        throw Error(result.error ?? "Verification could not be completed.");
      }
      return result;
    },
    [bookingId],
  );
  const invalidateCamera = useCallback(() => {
    cameraDiagnostic("invalidated");
    cameraGeneration.current++;
    trackCleanup.current?.();
    trackCleanup.current = null;
    cameraStream.current?.getTracks().forEach((track) => track.stop());
    cameraStream.current = null;
    controls.current?.stop();
    controls.current = null;
  }, []);
  // Polls restart when the route catches up with server facts. A scan belongs
  // to its booking, participant and physical stage, independent of that refresh.
  const cameraScope = useRef("");
  useEffect(() => invalidateCamera, [bookingId, userId, invalidateCamera]);
  const load = useCallback(async () => {
    if (!mounted.current || sessionEnded.current) return;
    statusRequest.current?.abort();
    const controller = new AbortController(),
      generation = pollGeneration.current;
    statusRequest.current = controller;
    try {
      const value = (await api(
        "status",
        undefined,
        controller.signal,
      )) as State;
      if (
        controller.signal.aborted ||
        !mounted.current ||
        generation !== pollGeneration.current ||
        sessionEnded.current
      )
        return;
      // The first poll sets the baseline. A null revision means Developer Mode
      // is off. Refresh server-rendered timers without remounting draft forms.
      const revision = value.temporaryLocation?.revision ?? null;
      const modeChanged =
        developerModeRevision.current !== undefined &&
        developerModeRevision.current !== revision;
      developerModeRevision.current = value.enabled ? revision : undefined;
      // Refresh the server's pickup deadline and attendance notice only when
      // the appointment or verified arrivals change, never on a timer alone.
      const verifiedCheck = (check?: Check | null) => check?.outcome === "VERIFIED" ? check.id : null;
      const pickup = value.appointment?.stage === "PICKUP"
        ? [value.appointment.at, verifiedCheck(value.checks?.owner), verifiedCheck(value.checks?.borrower)].join("/")
        : undefined;
      const pickupChanged = pickupSnapshot.current !== undefined && pickupSnapshot.current !== pickup;
      pickupSnapshot.current = pickup;
      const phase = [value.purpose, value.temporaryLocation?.active?.generation].join("/");
      const scope = [
        bookingId,
        userId,
        value.enabled,
        phase,
        value.physicalStage,
      ].join("/");
      if (cameraScope.current && cameraScope.current !== scope) {
        invalidateCamera();
        setCamera(false);
      }
      cameraScope.current = scope;
      if (phaseRef.current && phaseRef.current !== phase) {
        setIssued(null);
        setCode("");
        setFeedback("");
        setPhysical(false);
        setCaptures(null);
        setFallbackAck(false);
        setSimulationAck(false);
        issueRetry.current = null;
        verifyRetry.current = null;
        arrivalRetry.current = null;
      }
      phaseRef.current = phase;
      setData(value);
      setClock(Date.now());
      if (
        value.enabled &&
        (modeChanged || pickupChanged ||
          value.bookingStatus !== bookingStatus ||
          value.physicalStage !== physicalStage)
      )
        router.refresh();
      const c = value.challenge;
      onState(
        value.enabled,
        c?.verifierId === userId &&
          c.consumedAt &&
          c.confirmationEligible &&
          !c.completedAt &&
          Date.parse(c.confirmationExpiresAt ?? "") > Date.now()
          ? c.id
          : null,
        value.automatic ? !!value.readyForEvidence : true,
      );
    } catch (error) {
      if (
        controller.signal.aborted ||
        !mounted.current ||
        generation !== pollGeneration.current
      )
        return;
      if (!(error instanceof MeetupSessionEnded)) throw error;
      sessionEnded.current = true;
      haltPolling.current();
      invalidateCamera();
      phaseRef.current = undefined;
      setData(null);
      setIssued(null);
      setCode("");
      setFeedback("");
      setPhysical(false);
      setCaptures(null);
      setFallbackAck(false);
      setSimulationAck(false);
      setCamera(false);
      issueRetry.current = null;
      verifyRetry.current = null;
      arrivalRetry.current = null;
      // Keep receipt controls locked until a new authenticated document is loaded.
      onState(true, null);
      setError("Session ended. Sign in again.");
      window.location.replace("/login");
    } finally {
      if (statusRequest.current === controller) statusRequest.current = null;
    }
  }, [
    api,
    onState,
    bookingId,
    userId,
    bookingStatus,
    physicalStage,
    router,
    invalidateCamera,
  ]);
  useEffect(() => {
    if (sessionEnded.current) return;
    mounted.current = true;
    const refreshWhenVisible = () => {
      if (!mounted.current || document.hidden || sessionEnded.current) return;
      setClock(Date.now());
      // A slow status response must be allowed to finish. Explicit refreshes
      // after an action still supersede reads that predate the action.
      if (statusRequest.current) return;
      void load().catch((e) => {
        if (mounted.current && !sessionEnded.current) setError(e.message);
      });
    };
    // Pending requests only need to notice acceptance. Keep the faster
    // cadence for arrival, QR and receipt updates once a meetup can begin.
    const timer = setInterval(refreshWhenVisible, bookingStatus === "PENDING" ? 9000 : 3000);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    const halt = () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      pollGeneration.current++;
      statusRequest.current?.abort();
      statusRequest.current = null;
    };
    haltPolling.current = halt;
    void Promise.resolve().then(refreshWhenVisible);
    return () => {
      mounted.current = false;
      halt();
      if (haltPolling.current === halt) haltPolling.current = () => {};
    };
  }, [load, bookingStatus]);
  async function perform(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await work();
      await load();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Verification unavailable. Retry online or request assistance.",
      );
    } finally {
      setBusy(false);
    }
  }
  const p = data?.purpose ?? "PICKUP",
    label = p === "PICKUP" ? "Pickup" : "Return",
    canIssue = p === "PICKUP" ? isOwner : !isOwner,
    active = [
      "CONFIRMED",
      "HANDOFF_PENDING",
      "IN_USE",
      "RETURN_PENDING",
    ].includes(data?.physicalStage ?? "");
  async function submitArrival(body: Record<string, unknown>) {
    const saved = arrivalRetry.current;
    const signature = JSON.stringify(body);
    if (!saved || JSON.stringify(saved.body) !== signature)
      arrivalRetry.current = { body, key: crypto.randomUUID() };
    const retry = arrivalRetry.current!;
    const { checkIn } = await api("checkin", { purpose: p, ...retry.body, requestKey: retry.key });
    arrivalRetry.current = null;
    setFeedback(
      checkIn.outcome === "TEST_LOCATION" ? "Checked in at the simulated meeting point."
        : checkIn.outcome === "OUTSIDE" ? "Your reading didn’t fit inside the meeting area. Check the station and try again with a more precise location."
        : checkIn.outcome === "INACCURATE" ? "Location accuracy is too low. See Location issues for ways to improve it."
        : checkIn.reason === "DENIED" ? "Location access was denied. Allow location for your browser and this site, then try again."
        : checkIn.reason === "TIMEOUT" ? "No location fix after 15 seconds. Wait near an entrance and try again."
        : checkIn.outcome === "UNAVAILABLE" ? "Your location was unavailable."
        : "Arrival reading saved. This is a supporting signal, not proof against spoofing.",
    );
  }
  async function setTemporaryLocation() {
    await perform(async () => {
      if (!data?.temporaryLocation?.revision && !simulationAck)
        throw Error("Acknowledge the simulated meetup first.");
      if (!window.isSecureContext || !navigator.geolocation)
        throw Error("Browser geolocation requires HTTPS or localhost.");
      const position = await new Promise<GeolocationPosition>(
        (resolve, reject) =>
          navigator.geolocation.getCurrentPosition(
            resolve,
            () =>
              reject(
                Error("Location permission denied or reading unavailable."),
              ),
            { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
          ),
      );
      await api("test-location", {
        action: "create",
        ...(data?.temporaryLocation?.revision && { purpose: p, revision: data.temporaryLocation.revision }),
        acknowledged: true,
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracy: position.coords.accuracy,
        timestamp: position.timestamp,
      });
      setSimulationAck(false);
      setIssued(null);
    });
  }
  async function arrive() {
    await perform(async () => {
      if (arrivalRetry.current) {
        await submitArrival(arrivalRetry.current.body);
        return;
      }
      if (!window.isSecureContext || !navigator.geolocation) {
        await submitArrival({ mode: "unavailable", reason: "UNSUPPORTED" });
        return;
      }
      await new Promise<void>((resolve, reject) =>
        navigator.geolocation.getCurrentPosition(
          (position) => {
            void submitArrival({
              mode: "location",
              latitude: position.coords.latitude,
              longitude: position.coords.longitude,
              accuracy: position.coords.accuracy,
              timestamp: position.timestamp,
            }).then(resolve, reject);
          },
          (geo) => {
            void submitArrival({
              mode: "unavailable",
              reason:
                geo.code === 1
                  ? "DENIED"
                  : geo.code === 3
                    ? "TIMEOUT"
                    : "UNAVAILABLE",
            }).then(resolve, reject);
          },
          { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
        ),
      );
    });
  }
  function stopCamera() {
    invalidateCamera();
    setCamera(false);
  }
  async function verify(
    value: { qrPayload?: string; manualCode?: string },
    challengeId: string,
  ) {
    stopCamera();
    const signature = JSON.stringify({ purpose: p, challengeId, ...value });
    if (verifyRetry.current?.signature !== signature)
      verifyRetry.current = { signature, key: crypto.randomUUID() };
    const result = await api("verify", {
      purpose: p,
      challengeId,
      ...value,
      requestKey: verifyRetry.current.key,
    });
    verifyRetry.current = null;
    setFeedback(
      `${value.manualCode !== undefined ? "Manual code used instead of a QR scan. " : ""}${result.assurance === "TEST_LOCATION" ? "TEST_LOCATION — simulated meetup, not real station arrival." : "Verified"} booking #${bookingId}: ${result.itemTitle}. QR/token verification does not prove location or condition.${result.assurance === "REDUCED_LOCATION_UNVERIFIED" ? " You both agreed to continue without GPS verification." : ""} Inspect the equipment and record your own condition and physical receipt acknowledgement.`,
    );
    await load();
  }
  async function scan() {
    await perform(async () => {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
        throw Error(
          data?.manualCodeAllowed
            ? "Camera scanning needs HTTPS or localhost and a supported browser. Use the one-time manual code."
            : "QR scanning is required. Restart the camera in a supported secure browser or request assistance.",
        );
      if (document.querySelector("[data-handoff-recorder]")) throw Error("Close the video camera before scanning.");
      cameraDiagnostic("start");
      const generation = ++cameraGeneration.current;
      setCamera(true);
      await new Promise((r) => setTimeout(r, 0));
      let stream: MediaStream | null = null;
      try {
        const { CameraQrReader } = await import("@/lib/qr-camera-reader");
        cameraDiagnostic("decoder-imported");
        if (generation !== cameraGeneration.current || !video.current) return;
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
          audio: false,
        });
        if (generation !== cameraGeneration.current || !video.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        cameraStream.current = stream;
        const onEnded = () => {
          if (generation === cameraGeneration.current) {
            stopCamera();
            setError(
              data?.manualCodeAllowed
                ? "Camera stopped. Restart scanning or use the one-time manual code."
                : "QR scanning is required. Restart the camera in a supported secure browser or request assistance.",
            );
            cameraDiagnostic("track-interrupted");
          }
        };
        const tracks = stream.getVideoTracks();
        tracks.forEach((t) => t.addEventListener("ended", onEnded));
        trackCleanup.current = () =>
          tracks.forEach((t) => t.removeEventListener("ended", onEnded));
        const scannerControls = await new CameraQrReader().decodeFromStream(
          stream,
          video.current,
          (result, _error, scanner) => {
            cameraDiagnostic(
              result ? "decoded" : "frame-error",
              _error ? cameraErrorCategory(_error) : undefined,
            );
            if (generation !== cameraGeneration.current) {
              cameraDiagnostic("stale-callback");
              scanner.stop();
              return;
            }
            if (
              _error &&
              ![
                "NotFoundException",
                "ChecksumException",
                "FormatException",
              ].includes(cameraErrorCategory(_error))
            ) {
              scanner.stop();
              stopCamera();
              setError(
                data?.manualCodeAllowed
                  ? "Camera frame processing failed. Restart scanning or use the one-time manual code."
                  : "QR scanning is required. Restart the camera in a supported secure browser or request assistance.",
              );
              return;
            }
            if (!result || scanBusy.current) return;
            scanBusy.current = true;
            scanner.stop();
            controls.current?.stop();
            setCamera(false);
            const payload = result.getText(),
              parts = payload.split(":");
            void perform(async () => {
              const mismatch =
                parts.length !== 5 || parts[0] !== "HUSTLEN1"
                  ? "format"
                  : parts[1] !== String(bookingId)
                    ? "booking"
                    : parts[2] !== p
                      ? "purpose"
                      : null;
              if (mismatch) {
                cameraDiagnostic("challenge-rejected", mismatch);
                throw Error("This QR does not match this booking and stage.");
              }
              cameraDiagnostic("verify-request");
              await verify({ qrPayload: payload }, parts[3]);
              cameraDiagnostic("verified");
            }).finally(() => {
              scanBusy.current = false;
            });
          },
        );
        cameraDiagnostic("decoder-initialized");
        if (generation !== cameraGeneration.current) {
          scannerControls.stop();
          return;
        }
        controls.current = scannerControls;
      } catch (scanError) {
        cameraDiagnostic(
          "initialization-error",
          cameraErrorCategory(scanError),
        );
        stream?.getTracks().forEach((t) => t.stop());
        if (generation !== cameraGeneration.current) return;
        stopCamera();
        throw Error(
          data?.manualCodeAllowed
            ? "Camera unavailable or permission denied. Use the one-time manual code."
            : "Camera unavailable or permission denied. QR scanning is required; request assistance.",
        );
      }
    });
  }
  const button = "action-secondary justify-center text-sm disabled:opacity-50";
  if (!data)
    return error ? (
      <p role="alert">
        {error}{" "}
        <Link className="underline" href="/customer-service">
          Customer Service and reporting options
        </Link>
      </p>
    ) : required ? (
      <p data-motion="progress" role="status">
        Loading mandatory meetup verification. Receipt actions remain locked.
      </p>
    ) : null;
  if (!data.enabled && !data.canEnroll) return null;
  const proof =
    data.challenge?.verifierId === userId &&
    data.challenge.consumedAt &&
    data.challenge.confirmationEligible &&
    !data.challenge.completedAt &&
    Date.parse(data.challenge.confirmationExpiresAt ?? "") > clock
      ? data.challenge.id
      : null;
  const returnPhotos = captures && captures.proof === proof ? captures.files : [];
  const qrStage =
    data.physicalStage === "HANDOFF_PENDING" ||
    data.physicalStage === "RETURN_PENDING";
  function guidance() {
    if (proof)
      return p === "RETURN"
        ? "Scan verified. Confirm physical receipt when you have the item."
        : "Scan verified. Review the condition and confirm physical receipt below.";
    if (qrStage) {
      if (
        canIssue &&
        data?.challenge?.consumedAt &&
        data.challenge.confirmationEligible &&
        !data.challenge.completedAt &&
        Date.parse(data.challenge.confirmationExpiresAt ?? "") > clock
      )
        return "The code was scanned. Waiting for the other participant to confirm physical receipt.";
      return canIssue
        ? "After both check-ins, display your code for the other participant."
        : "After both check-ins, scan the other participant’s code with your camera.";
    }
    if (physicalStage === "PENDING")
      return "The owner reviews the request before meetup.";
    if (data?.temporaryLocation?.active && !data.readyForEvidence)
      return "Use the simulated meeting point below for this handoff.";
    if (physicalStage === "CONFIRMED")
      return "Check in at the agreed meeting area before pickup.";
    if (physicalStage === "IN_USE" && data?.automatic && data.readyForEvidence)
      return isOwner
        ? "Waiting for the renter to record the return condition."
        : "Record the item’s return condition below.";
    return active
      ? "Both people must check in at the agreed meeting area."
      : "Refer to the recorded rental milestones above.";
  }
  return (
    <section
      className="meetup-journey"
      aria-label="MRT meetup verification"
    >
      <div className="meetup-arrival">
        <div className="meetup-heading">
          <h2 className="font-semibold">
            {data.automatic
              ? label + " meetup"
              : "MRT pickup and return verification · isolated preview"}
          </h2>
          {data.enabled && (
            <p className="meetup-station">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" />
                <circle cx="12" cy="10" r="2.7" />
              </svg>
              <span>{label} · {data.temporaryLocation?.active && "Original station · "}{data.station?.name}</span>
            </p>
          )}
        </div>
        {data.appointment && (
          <>
            <MeetupCountdown appointment={data.appointment} asOf={data.asOf} />
            {!data.temporaryLocation?.active && data.station && (
              <MeetupDirections key={bookingId + "/" + data.purpose + "/" + data.station.canonicalId}
                stationId={data.station.canonicalId} point={data.point} radius={data.station.radiusMeters} />
            )}
          </>
        )}
        {data.blockedReason && <p className="text-sm text-caution">{meetupMessage(data.blockedReason, zh)}</p>}
        {data.enabled && data.checks && (
          <div className="meetup-checks">
            {[data.checks.owner, data.checks.borrower].map((c, n) => {
              const verified = c?.outcome === "VERIFIED" && !c.retired && Date.parse(c.expiresAt) > clock;
              return (
                <p
                  key={n}
                  className={!c ? "text-muted" : verified ? "text-brand" : "text-caution"}
                  data-motion={verified ? "confirm" : undefined}
                >
                  <span className="block font-semibold text-ink">{n === 0 ? "Owner" : "Borrower"}:</span>{" "}
                  {c?.retired ? "Previous test location ended. Check in again." : c
                    ? `${c.outcome === "TEST_LOCATION" ? "TEST_LOCATION — simulated meetup, not real station arrival" : c.outcome === "VERIFIED" ? "Location verified" : c.outcome === "INACCURATE" ? "Location inaccurate" : c.outcome === "OUTSIDE" ? "Location outside accepted area" : "Location unavailable"} · ${Date.parse(c.expiresAt) <= clock ? "check-in validity elapsed; an existing valid scan keeps its separate confirmation window" : `valid until ${formatRentalTime(c.expiresAt, "en-US", "second")}`}`
                    : "Not checked in"}
                </p>
              );
            })}
          </div>
        )}
        {data.enabled && (
          <p role="status" data-motion={proof ? "confirm" : "replace"} className="text-muted">
            {guidance()}
          </p>
        )}
        {data.enabled && active && data.temporaryLocation?.revision && (
          <section aria-label="Test meeting point" className="grid gap-3 rounded-2xl border border-line bg-wash p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-caution-surface px-3 py-1 text-xs font-semibold text-caution">Developer Mode</span>
              <strong>{label} · {data.temporaryLocation.active ? "Simulated meeting point" : "Test near you"}</strong>
            </div>
            {!data.temporaryLocation.active ? (
              <>
                <p className="text-sm">Use your device location for this {label.toLowerCase()} only. The other person must agree, then you both check in nearby. Your MRT station stays the same.</p>
                <button type="button" className="action-primary justify-self-start" disabled={busy}
                  onClick={() => void setTemporaryLocation()}>Use current location for testing</button>
              </>
            ) : (
              <>
                <p className="text-sm">
                  {data.temporaryLocation.active.bothAcknowledged
                    ? "You both agreed. Each person can now check in here."
                    : data.temporaryLocation.active.acknowledged
                      ? "Waiting for the other person to agree before either of you checks in."
                      : "Your partner chose a nearby test location. Agree to use it for this handoff, then both check in."}
                  {" "}Ends at {formatRentalTime(data.temporaryLocation.active.expiresAt, "en-US", "second")}.
                </p>
                {!data.temporaryLocation.active.acknowledged && (
                  <button type="button" className="action-primary justify-self-start" disabled={busy}
                    onClick={() => void perform(async () => {
                      await api("test-location", { action: "acknowledge", acknowledged: true, purpose: p,
                        revision: data.temporaryLocation!.revision, generation: data.temporaryLocation!.active!.generation });
                    })}>Agree to this test location</button>
                )}
                <button type="button" className="justify-self-start text-sm underline underline-offset-4" disabled={busy}
                  onClick={() => void perform(async () => {
                    await api("test-location", { action: "revoke", purpose: p,
                      revision: data.temporaryLocation!.revision, generation: data.temporaryLocation!.active!.generation });
                  })}>Clear test location</button>
              </>
            )}
          </section>
        )}
        {data.enabled && active && (
          <div className="meetup-actions">
            <button
              className="action-primary disabled:opacity-50"
              disabled={busy || Boolean(data.temporaryLocation?.active && !data.temporaryLocation.active.bothAcknowledged)}
              onClick={() => void arrive()}
            >
              I&apos;ve Arrived
            </button>
            {!data.temporaryLocation?.active && (
              <button
                className="action-secondary text-sm disabled:opacity-50"
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    await submitArrival({
                      mode: "unavailable",
                      reason: "UNAVAILABLE",
                    });
                  })
                }
              >
                Location unavailable — record this honestly
              </button>
            )}
          </div>
        )}
        {!data.enabled && (
          <>
            <p>
              Opting in makes arrival checks and separate receipt verification
              mandatory for this booking. Existing bookings are not enrolled
              automatically.
            </p>
            <button
              className={button}
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  await api("enroll", {});
                  router.refresh();
                })
              }
            >
              Enable isolated meetup preview
            </button>
          </>
        )}
      </div>

      {data.enabled && (
        <>
          {active && !data.temporaryLocation?.revision && data.temporaryLocation?.allowed && (
            <details className="disclosure">
              <summary>Development location options</summary>
              <fieldset className="space-y-2 rounded border border-amber-500 p-3">
                <legend>Temporary local meetup · TEST_LOCATION</legend>
                <p>
                  This is a simulated meetup, not arrival at the real MRT
                  station. The agreed station stays unchanged. Both participants
                  must acknowledge and then check in using fresh device
                  locations. Proximity to this shared centre does not measure
                  the distance between devices. Existing checklists and physical
                  receipt confirmations remain mandatory.
                </p>
                {data.temporaryLocation.active ? (
                  <>
                    <p>
                      Expires{" "}
                      {formatRentalTime(
                        data.temporaryLocation.active.expiresAt,
                        "en-US",
                        "second",
                      )}
                      .{" "}
                      {data.temporaryLocation.active.bothAcknowledged
                        ? "Both participants acknowledged."
                        : "Waiting for both participants to acknowledge."}
                    </p>
                    {!data.temporaryLocation.active.acknowledged && (
                      <button
                        className={button}
                        disabled={busy}
                        onClick={() =>
                          void perform(async () => {
                            await api("test-location", {
                              action: "acknowledge",
                              acknowledged: true,
                              generation:
                                data.temporaryLocation!.active!.generation,
                            });
                          })
                        }
                      >
                        I acknowledge this simulated meetup, not arrival at the
                        real MRT station
                      </button>
                    )}
                    <button
                      className={button}
                      disabled={busy}
                      onClick={() =>
                        void perform(async () => {
                          await api("test-location", { action: "revoke" });
                          setIssued(null);
                        })
                      }
                    >
                      Revoke temporary test location and erase centre
                    </button>
                  </>
                ) : (
                  <>
                    <label className="block">
                      <input
                        type="checkbox"
                        checked={simulationAck}
                        onChange={(e) => setSimulationAck(e.target.checked)}
                      />{" "}
                      I acknowledge this is a simulated meetup, not arrival at
                      the real MRT station.
                    </label>
                    <button
                      className={button}
                      disabled={busy || !simulationAck}
                      onClick={() => void setTemporaryLocation()}
                    >
                      Use my current location as a temporary test meetup
                    </button>
                  </>
                )}
              </fieldset>
            </details>
          )}
          {active && (
            <>
              {!data.temporaryLocation?.active && (
                <details
                  className="disclosure meetup-help"
                  open={Boolean(
                    data.checks?.owner &&
                      data.checks?.borrower &&
                      [
                        data.checks.owner.outcome,
                        data.checks.borrower.outcome,
                      ].some((outcome) =>
                        ["UNAVAILABLE", "INACCURATE"].includes(outcome),
                      ),
                  )}
                >
                  <summary>{zh ? "定位問題與替代方案" : "Location issues & alternatives"}</summary>
                  <div className="meetup-help-body">
                    <p>
                      {zh
                        ? "室內的 GPS 訊號可能較弱。請開啟精確定位，留在閘門同一側，靠近出入口再試一次。"
                        : "GPS can be weak indoors. Allow precise location and retry near an entrance on the same side of the gates."}
                    </p>
                    <fieldset>
                      <legend>{zh ? "在未驗證位置的情況下繼續" : "Continue without GPS verification"}</legend>
                      <p>
                        {zh
                          ? "雙方已碰面，但其中一方無法定位或定位不準時，請在雙方報到仍有效時各自填寫原因並同意。"
                          : "Use this if you’re together but GPS fails on either phone. Both of you must check in, give a reason and agree separately before either check-in expires."}
                      </p>
                      <p>
                        {zh
                          ? "若顯示超出範圍，請重新報到或回報會合問題。"
                          : "Outside the meeting area? Check in again or report a meetup issue."}
                      </p>
                      <label className="meetup-help-field">
                        <span>
                          {zh ? "定位遇到什麼問題？" : "What went wrong with GPS?"}
                          <small>{zh ? "5 至 500 字" : "5–500 characters"}</small>
                        </span>
                        <textarea
                          rows={2}
                          maxLength={500}
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                        />
                      </label>
                      <label className="meetup-consent">
                        <input
                          type="checkbox"
                          checked={fallbackAck}
                          onChange={(e) => setFallbackAck(e.target.checked)}
                        />
                        {zh
                          ? "我了解雙方的位置未能全部驗證，並同意繼續。"
                          : "I agree to continue even though GPS couldn’t verify both locations."}
                      </label>
                      <button
                        className={button}
                        disabled={busy || !fallbackAck || reason.trim().length < 5}
                        onClick={() =>
                          void perform(async () => {
                            await api("fallback", {
                              purpose: p,
                              reason,
                              acknowledged: true,
                            });
                            setFeedback(
                              zh
                                ? "已記錄您的同意。雙方都必須各自同意。"
                                : "Your agreement is saved. Both people must agree separately.",
                            );
                          })
                        }
                      >
                        {zh ? "確認同意" : "Confirm my agreement"}
                      </button>
                      <dl className="meetup-agreements">
                        <div>
                          <dt>{zh ? "物主" : "Owner"}</dt>
                          <dd>{data.fallback?.ownerAckAt ? (zh ? "已同意" : "Agreed") : (zh ? "待同意" : "Pending")}</dd>
                        </div>
                        <div>
                          <dt>{zh ? "承租人" : "Borrower"}</dt>
                          <dd>{data.fallback?.borrowerAckAt ? (zh ? "已同意" : "Agreed") : (zh ? "待同意" : "Pending")}</dd>
                        </div>
                      </dl>
                      <p>
                        {data.manualCodeAllowed
                          ? (zh ? "仍需驗證一次性代碼並確認實際收件。" : "The person receiving the item must still verify the one-time code and confirm physical receipt.")
                          : (zh ? "仍需掃描 QR 碼並確認實際收件。" : "The person receiving the item must still scan the QR code and confirm physical receipt.")}
                      </p>
                    </fieldset>
                  </div>
                </details>
              )}
              <details
                className="disclosure"
                open={Boolean(
                  !data.automatic || issued || camera || proof || qrStage,
                )}
              >
                <summary>{label} QR and receipt</summary>
                {canIssue ? (
                  <>
                    <button
                      className="action-primary"
                      disabled={busy}
                      onClick={() =>
                        void perform(async () => {
                          issueRetry.current ??= crypto.randomUUID();
                          const r = await api("issue", {
                            purpose: p,
                            requestKey: issueRetry.current,
                          });
                          if (r.secretUnavailable) {
                            issueRetry.current = null;
                            throw Error(
                              "The original challenge was issued, but its secret response was lost. Tap Renew again to revoke it and create a new one.",
                            );
                          }
                          const QR = await import("qrcode");
                          setIssued({
                            challengeId: r.challengeId,
                            image: await QR.toDataURL(r.qrPayload, {
                              width: 280,
                              margin: 3,
                            }),
                            code: r.manualCode,
                            expiresAt: r.expiresAt,
                          });
                          issueRetry.current = null;
                          setFeedback(
                            "New challenge generated. Any previous challenge was revoked.",
                          );
                        })
                      }
                    >
                      {data.challenge
                        ? `Renew ${label} QR`
                        : `Generate ${label} QR`}
                    </button>
                    {issued && (
                      <div className="space-y-2">
                        <Image
                          unoptimized
                          src={issued.image}
                          alt={`${label} one-time verification QR`}
                          width={280}
                          height={280}
                        />
                        {data.manualCodeAllowed && (
                          <p>
                            One-time code for manual entry{" "}
                            <strong>{issued.code}</strong>
                          </p>
                        )}
                        <p data-motion="replace" className="tabular-nums">
                          {data.challenge?.id === issued.challengeId &&
                          data.challenge.consumedAt
                            ? "QR redeemed. The recipient has a separate confirmation window; renewing revokes that proof."
                            : Date.parse(issued.expiresAt) <= clock
                              ? "Expired — renew the challenge. Your draft is preserved."
                              : `QR scanning deadline ${formatRentalTime(issued.expiresAt, "en-US", "second")}`}
                        </p>
                        <p>
                          Show only to the intended participant. A screenshot
                          can be copied; security comes from participant, expiry
                          and one-time server checks. Refresh removes this
                          secret; renew to obtain another.
                        </p>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <button
                      className="action-primary"
                      disabled={busy || camera}
                      onClick={() => void scan()}
                    >
                      Scan {label} QR
                    </button>
                    <video
                      ref={video}
                      data-camera-active={camera || undefined}
                      hidden={!camera}
                      playsInline
                      muted
                      className="w-full max-w-sm"
                    />
                    {camera && (
                      <button data-motion="replace" className={button} onClick={stopCamera}>
                        Stop camera
                      </button>
                    )}
                    {data.manualCodeAllowed && (
                      <form
                        className="space-y-2"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void perform(async () => {
                            const current = (await api("status")) as State;
                            if (!current.challenge)
                              throw Error(
                                "The issuing participant must generate a challenge first.",
                              );
                            await verify(
                              { manualCode: code },
                              current.challenge.id,
                            );
                          });
                        }}
                      >
                        <p>
                          Only the intended recipient can use this one-time code.
                          Both check-ins must still be valid. Confirm receipt
                          separately once you have the item.
                        </p>
                        <label className="block">
                          One-time {label.toLowerCase()} code
                          <input
                            className="ml-2 w-32 rounded border p-2"
                            inputMode="numeric"
                            autoComplete="off"
                            pattern="[0-9]{6}"
                            minLength={6}
                            maxLength={6}
                            value={code}
                            onChange={(e) => setCode(e.target.value)}
                          />
                        </label>
                        <button
                          className={button}
                          disabled={busy || code.length !== 6}
                        >
                          Verify {label.toLowerCase()} code
                        </button>
                      </form>
                    )}
                    {data.challenge && (
                      <p>
                        {Date.parse(data.challenge.expiresAt) <= clock
                          ? "QR scanning deadline expired. Unscanned codes need replacement; a valid scan has a separate confirmation window."
                          : `QR scanning deadline: ${formatRentalTime(data.challenge.expiresAt, "en-US", "second")}`}
                      </p>
                    )}
                    {data.challenge?.consumedAt &&
                      data.challenge.confirmationExpiresAt && (
                        <p role="status" className="tabular-nums">
                          {!data.challenge.confirmationEligible ||
                          Date.parse(data.challenge.confirmationExpiresAt) <=
                            clock
                            ? "Confirmation window expired or verification changed. Request a new challenge; your condition draft is retained."
                            : `${p === "PICKUP" ? "Complete physical receipt and required checklist" : "Acknowledge physical return receipt"} within ${Math.ceil((Date.parse(data.challenge.confirmationExpiresAt) - clock) / 1000)} seconds (until ${formatRentalTime(data.challenge.confirmationExpiresAt, "en-US", "second")}). ${p === "RETURN" ? "Condition inspection remains a separate required step. " : ""}Scanning alone does not confirm custody.`}
                        </p>
                      )}
                    {p === "RETURN" && videosEnabled && isOwner && (
                      <fieldset disabled={busy}>{clips.controls}</fieldset>
                    )}
                    {proof && p === "RETURN" && (
                      <>
                        {returnCamera && (
                          <fieldset className="space-y-2 rounded-xl border border-line p-3" disabled={busy}>
                            <legend className="font-semibold">Photograph the return</legend>
                            <p>Take at least one photo now. Include the item, accessories and any damage. If the camera fails, report a meetup issue below.</p>
                            <PreparationCamera key={proof} returnMode files={returnPhotos} maxFiles={8}
                              onChange={files => setCaptures({proof,files})} />
                          </fieldset>
                        )}
                        <label data-motion="enter" className="flex gap-2">
                          <input
                            type="checkbox"
                            checked={physical}
                            onChange={(e) => setPhysical(e.target.checked)}
                          />
                          I have physically received the returned equipment.
                          This does not accept its condition.
                        </label>
                        <button
                          className={button}
                          disabled={busy || clips.blocked || !physical || (returnCamera && !returnPhotos.length)}
                          onClick={() =>
                            void perform(async () => {
                              const receipt = { meetupChallengeId: proof, physicalReceipt: true };
                              if (returnCamera) {
                                const body = new FormData();
                                body.set("payload", JSON.stringify(receipt));
                                clips.append(body);
                                body.set("cameraPhoto",returnPhotos[0]);
                                for (const file of returnPhotos.slice(1)) body.append("photos",file);
                                await api("receipt",body);
                                setCaptures(null);
                              } else await api("receipt",{...receipt, ...clips.payload});
                              setPhysical(false);
                              router.refresh();
                            })
                          }
                        >
                          Acknowledge physical return and begin inspection
                        </button>
                      </>
                    )}
                    {proof && p === "PICKUP" && (
                      <p>
                        Pickup verification saved. Use your own condition form
                        below and explicitly acknowledge physical receipt.
                        Scanning alone does not start the rental.
                      </p>
                    )}
                  </>
                )}
              </details>
            </>
          )}
          <details className="disclosure meetup-help">
            <summary>{zh ? "回報會合問題" : "Report a meetup issue"}</summary>
            <div className="meetup-help-body">
              <label className="meetup-help-field">
                {zh ? "遇到什麼問題？" : "What went wrong?"}
                <select
                  value={assistanceReason}
                  onChange={(e) => setAssistanceReason(e.target.value)}
                >
                  <option value="LOCATION_PROBLEM">{zh ? "定位問題" : "Location problem"}</option>
                  <option value="CHALLENGE_PROBLEM">{zh ? "驗證碼問題" : "Verification code problem"}</option>
                  <option value="MEETUP_PROBLEM">{zh ? "會合問題" : "Meetup problem"}</option>
                  <option value="SAFETY_CONCERN">{zh ? "安全疑慮" : "Safety concern"}</option>
                </select>
              </label>
              <p>
                {zh
                  ? "收到案件編號後才算送出。回報不會自動取消預約或產生未到場的處罰。"
                  : "Wait for a case number. Reporting won’t automatically cancel the booking or apply a no-show penalty."}
              </p>
              <button
                className={button}
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    const r = await api("assistance", {
                      reason: assistanceReason,
                    });
                    setFeedback(
                      zh
                        ? `已送出案件 #${r.caseId}，待審查。租借狀態未變更。`
                        : `Case #${r.caseId} submitted for review. Your booking is unchanged.`,
                    );
                  })
                }
              >
                {zh ? "送出回報" : "Send report"}
              </button>
              <p className="meetup-help-more">
                {zh ? "未能會合？若可提出爭議，請使用該功能，或前往" : "Missed the meetup? Open a dispute if available or visit "}
                <Link className="underline" href="/customer-service">
                  {zh ? "客服中心" : "Customer service"}
                </Link>
                {zh ? "。此處不提供電子郵件或即時客服。" : ". Email and live support are unavailable here."}
              </p>
            </div>
          </details>
          {!active && (
            <p>
              Normal verification cannot alter this booking stage. Existing
              inspection/dispute and mediated recovery controls remain
              available.
            </p>
          )}
        </>
      )}
      {busy && <p data-motion="progress" role="status">Checking with server…</p>}
      {feedback && <p data-motion="notice" role="status">{feedback}</p>}
      {error && <p role="alert">{meetupMessage(error, zh)}</p>}
      <button className={button} onClick={() => void perform(load)}>
        Refresh verification status
      </button>
    </section>
  );
}
