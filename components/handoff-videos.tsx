import { listVideos } from "@/lib/handoff-videos";
import { reportSession } from "@/lib/reporting";
import { videoStages } from "@/lib/video-policy";
export async function HandoffVideos({
  bookingId,
  dispute = 0,
}: {
  bookingId: number;
  dispute?: number;
}) {
  const session = await reportSession();
  if (!session) return null;
  const clips = await listVideos(session, bookingId, dispute);
  if (!clips.length) return null;
  return (
    <section className="col-span-full space-y-3 rounded-xl border border-line p-4">
      <h3 className="font-semibold">Video evidence ({clips.length})</h3>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {clips.map(({ id, stage }, index) => {
          const label = index + 1 + ". " + videoStages[stage];
          return (
            <figure key={id} className="min-w-0">
              <video
                controls
                muted
                playsInline
                preload="none"
                aria-label={label}
                className="max-h-72 w-full rounded-xl bg-black"
                src={
                  "/api/bookings/" +
                  bookingId +
                  "/videos?clip=" +
                  id +
                  (dispute ? "&dispute=" + dispute : "")
                }
              />
              <figcaption className="mt-1 text-sm">{label}</figcaption>
            </figure>
          );
        })}
      </div>
    </section>
  );
}
