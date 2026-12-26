import "server-only";
import { requireAdminPage } from "@/lib/admin/auth";
import { readMeetupActivity } from "@/lib/admin/read-meetup-activity";
import { timing, type Activity } from "@/lib/admin/meetup-activity";
import { prisma } from "@/lib/prisma";
import { reportSession } from "@/lib/reporting";
import { AdminPanel } from "./ui";

const dateTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Taipei",
  year: "numeric",
  month: "short",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  fractionalSecondDigits: 3,
});

function Stamp({ at }: { at: Date }) {
  return (
    <time className="tabular-nums" dateTime={at.toISOString()}>
      {dateTime.format(at).replace(/\.000$/, "")}
    </time>
  );
}

function Timeline({ entries, stage }: { entries: Activity[]; stage: string }) {
  if (!entries.length)
    return (
      <p className="text-sm text-muted">
        No {stage.toLowerCase()} activity recorded yet.
      </p>
    );
  return (
    <details className="rounded-xl border border-line">
      <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-brand">
        View {stage.toLowerCase()} activity ({entries.length})
      </summary>
      <ol
        className="max-h-96 divide-y divide-line overflow-y-auto px-4 text-sm"
        aria-label={stage + " activity, earliest first"}
        tabIndex={0}
      >
        {entries.map((e, i) => (
          <li key={i} className="py-3">
            <div className="flex flex-wrap justify-between gap-x-2">
              <strong>{e.actor}</strong>
              <Stamp at={e.at} />
            </div>
            <p
              className={
                e.check?.verified ? "font-medium text-brand" : undefined
              }
            >
              {e.label}
            </p>
            {e.check?.verified && (
              <p className="text-xs text-muted">
                Verification expiry · <Stamp at={e.check.expiresAt} />
              </p>
            )}
            {e.appointment && (
              <p className="text-xs text-muted">
                Meeting time · <Stamp at={e.appointment} />
              </p>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}

type Log = NonNullable<Awaited<ReturnType<typeof readMeetupActivity>>>;
export function MeetupActivityView({ log }: { log: Log }) {
  return (
    <div id="meetup-activity" className="my-6 scroll-mt-24">
      <AdminPanel title="Meetup activity log">
        <p className="text-sm font-medium">
          {log.station.name} · {log.station.code} · Asia/Taipei (UTC+08:00)
        </p>
        <p className="mt-2 max-w-4xl text-sm text-muted">
          Only the first verified GPS check-in counts for each person at each
          meetup. A late or missing check-in alone cannot prove lateness or
          absence. Test locations and manual agreements do not count.
        </p>
        {!log.enrolled && (
          <p className="mt-3 text-sm text-caution">
            Meetup verification was not enabled for this booking.
          </p>
        )}
        <div className="mt-5 grid items-start gap-6 xl:grid-cols-2">
          {log.stages.map(({ stage, timeline, periods }) => {
            const title = stage === "PICKUP" ? "Pickup" : "Return";
            return (
              <section
                key={stage}
                className="grid min-w-0 gap-3"
                aria-label={title + " check-ins"}
              >
                <h3 className="text-lg font-semibold">{title}</h3>
                {periods.map(({ due, rows }, i) => (
                  <div className="overflow-hidden rounded-xl bg-wash" key={i}>
                    <p className="border-b border-line px-4 py-3 text-sm font-medium">
                      {i ? "Replacement " + i : "Scheduled"} ·{" "}
                      <Stamp at={due} />
                    </p>
                    <ol className="divide-y divide-line">
                      {rows.map(({ actor, first, attempts, order, latest }) => (
                        <li key={actor} className="space-y-1 px-4 py-3 text-sm">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="font-medium">
                              {actor} · <bdi>{log.names[actor]}</bdi>
                            </p>
                            {order && (
                              <span className="rounded-full border border-brand px-2 py-1 text-xs font-semibold text-brand">
                                {order}
                              </span>
                            )}
                          </div>
                          {first ? (
                            <>
                              <p>
                                GPS verified · <Stamp at={first.at} />
                              </p>
                              <p className="font-semibold">
                                {timing(first.at, due)}
                              </p>
                              {first.check && first.check.expiresAt <= due && (
                                <p className="text-caution">
                                  The first check expires before or at the
                                  meeting time.
                                </p>
                              )}
                            </>
                          ) : (
                            <p className="font-medium">
                              {attempts
                                ? "No verified GPS check-in"
                                : "No check-in recorded"}
                            </p>
                          )}
                          {latest && (attempts > 1 || !first) && (
                            <p className="text-muted">
                              {attempts}{" "}
                              {attempts === 1 ? "attempt" : "attempts"} · Latest
                              · {latest.label} · <Stamp at={latest.at} />
                            </p>
                          )}
                        </li>
                      ))}
                    </ol>
                  </div>
                ))}
                <Timeline entries={timeline} stage={title} />
              </section>
            );
          })}
        </div>
      </AdminPanel>
    </div>
  );
}

export async function MeetupActivityLog({ bookingId }: { bookingId: number }) {
  const admin = await requireAdminPage();
  const session = await reportSession();
  const token =
    session?.admin && session.id === admin.id ? session.token : undefined;
  const log = await prisma.$transaction(
    (tx) => readMeetupActivity(tx, bookingId, admin.id, token),
    { isolationLevel: "RepeatableRead" },
  );
  return log ? <MeetupActivityView log={log} /> : null;
}
