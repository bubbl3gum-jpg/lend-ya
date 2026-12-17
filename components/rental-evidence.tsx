import Image from "next/image";
import { formatRentalTime } from "@/lib/booking-time";
import { message, type Locale } from "@/lib/i18n/core";
import { checklistAnswers, checklistItems } from "@/lib/rental-checklist";

type Photo = { id: string; stage: string; preparationRole?: string | null };
export function RentalEvidence({
  locale = "en",
  bookingId,
  evidenceBase,
  title,
  notes,
  checklist,
  photos,
  stage,
  submittedAt,
  actor,
  confirmation,
  serialNumber,
}: {
  locale?: Locale;
  bookingId: number;
  evidenceBase?: string;
  title: string;
  notes: string | null;
  checklist: unknown;
  photos: Photo[];
  stage: string;
  submittedAt: Date | null;
  actor: string;
  confirmation?: string;
  serialNumber?: string | null;
}) {
  const entries =
    checklist && typeof checklist === "object" && !Array.isArray(checklist)
      ? Object.entries(checklist)
      : [];
  const stagePhotos = photos
    .filter((photo) => photo.stage === stage)
    .sort(
      (a, b) =>
        Number(b.preparationRole === "CAMERA") -
        Number(a.preparationRole === "CAMERA"),
    );
  if (!submittedAt && !stagePhotos.length && !notes && !entries.length && !confirmation && !serialNumber) return null;
  return (
    <section className="space-y-3 rounded-xl border p-4">
      <h3 className="font-semibold">{title}</h3>
      <p className="text-sm">
        {submittedAt
          ? `${actor} · ${formatRentalTime(submittedAt, locale === "zh-TW" ? locale : "en-US")}`
          : "Not submitted yet"}
      </p>
      {confirmation ? (
        <p className="text-sm font-medium">{confirmation}</p>
      ) : null}
      <p className="whitespace-pre-wrap text-sm">
        {notes || message(locale, "pickup.noNotes")}
      </p>
      {serialNumber ? (
        <p className="text-sm">{message(locale, "pickup.serial")}: {serialNumber}</p>
      ) : null}
      {entries.length ? (
        <details className="disclosure"><summary>{message(locale, "pickup.record")}</summary><dl className="space-y-2 text-sm">
          {entries.map(([key, value]) => (
            <div key={key} className="flex flex-wrap justify-between gap-2">
              <dt>
                {Object.hasOwn(checklistItems, key)
                  ? message(locale, `pickup.${key as keyof typeof checklistItems}`) : key}
              </dt>
              <dd className="font-medium">
                {typeof value === "boolean"
                  ? message(locale, value ? "pickup.yes" : "pickup.no")
                  : typeof value === "string"
                    ? checklistAnswers.some(answer => answer === value)
                      ? message(locale, `pickup.${value as typeof checklistAnswers[number]}`)
                      : value.replaceAll("_", " ")
                    : message(locale, "pickup.unknown")}
              </dd>
            </div>
          ))}
        </dl></details>
      ) : (
        <p className="text-sm text-muted">No checklist recorded.</p>
      )}
      {stagePhotos.length ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {stagePhotos.map((photo, index) => (
            <a
              key={photo.id}
              href={`${evidenceBase ?? `/api/bookings/${bookingId}/evidence`}/${photo.id}`}
              target="_blank"
              rel="noreferrer"
            >
              {photo.preparationRole && (
                <span className="block text-sm font-medium">
                  {photo.preparationRole === "CAMERA"
                    ? message(locale, "pickup.camera")
                    : message(locale, "pickup.extra")}
                </span>
              )}
              <Image
                unoptimized
                src={`${evidenceBase ?? `/api/bookings/${bookingId}/evidence`}/${photo.id}`}
                width={640}
                height={480}
                alt={message(locale, "pickup.photo", { title, number: index + 1 })}
                className="h-auto max-h-80 w-full rounded-lg object-contain"
              />
            </a>
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted">No condition photos recorded.</p>
      )}
    </section>
  );
}
