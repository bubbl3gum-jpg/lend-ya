import "server-only";
import { Prisma } from "@prisma/client";
import { disposableDatabaseUrl } from "../disposable-database-url";
import { RentalError } from "../rental-errors";
import type { Counter, MeetingPoint } from "./counter";

type DB = Pick<Prisma.TransactionClient, "$queryRaw">;

// No shared migration or new production authority. Match the isolated test
// harness's URL, instance marker and localhost origin before touching a proposal.
export async function counterWorkspace(db: DB) {
  const e = process.env;
  if (
    e.NODE_ENV !== "development" ||
    !/^http:\/\/localhost:[1-9]\d{0,4}$/.test(e.HUSTLEN_COUNTERS_ORIGIN ?? "") ||
    !/^[a-f0-9]{24}$/.test(e.MRT_TEST_RUN_ID ?? "") ||
    !e.DATABASE_URL ||
    e.DATABASE_URL !== e.TEST_DATABASE_URL ||
    e.DATABASE_URL !== e.MRT_TEST_DATABASE_URL
  )
    return null;
  const database = disposableDatabaseUrl(e.DATABASE_URL).pathname.slice(1);
  const [row] = await db.$queryRaw<{ owned: boolean }[]>`
    SELECT current_database()::text=${database}
      AND shobj_description(oid,'pg_database')=${"hustlen-mrt-test:" + e.MRT_TEST_RUN_ID}
      AND to_regclass('meetup_guide.selection') IS NOT NULL AS owned
    FROM pg_database WHERE datname=current_database()`;
  return row?.owned ? e.HUSTLEN_COUNTERS_ORIGIN : null;
}

export async function counterChoices(db: DB, stations: number[]): Promise<Counter[]> {
  if (!stations.length || !(await counterWorkspace(db))) return [];
  return db.$queryRaw<Counter[]>`SELECT id,station_id AS "stationId",code,active,details
    FROM meetup_guide.latest WHERE active AND station_id IN (${Prisma.join(stations)}) ORDER BY station_id,code`;
}

export async function checkCounter(db: DB, stationId: number, requested: unknown) {
  const choices = await counterChoices(db, [stationId]);
  if (!choices.length && requested === undefined) return null;
  const selected = choices.find((c) => c.id === requested);
  if (!selected)
    throw new RentalError("Review the available meeting points and select one for this station.", 409);
  return selected.id;
}

// Only called after the existing booking participant check. Never substitute the
// newest text, photo, or pin for the one displayed at the time of booking.
export async function bookingPoints(db: DB, ids: number[]) {
  const points = new Map<number, MeetingPoint>();
  if (!ids.length || !(await counterWorkspace(db))) return points;
  const rows = await db.$queryRaw<(MeetingPoint & { bookingId: number })[]>`
    SELECT s.booking_id AS "bookingId",c.id,c.station_id AS "stationId",c.code,c.details,l.active,c.id<>l.id AS superseded
    FROM meetup_guide.selection s JOIN meetup_guide.counter c ON c.id=s.revision
      JOIN meetup_guide.latest l USING(station_id,code)
      JOIN "Booking" b ON b.id=s.booking_id AND b."meetingStationId"=c.station_id
    WHERE s.booking_id IN (${Prisma.join(ids)})`;
  for (const { bookingId, ...point } of rows) points.set(bookingId, point);
  return points;
}

export async function bookingPoint(db: DB, bookingId: number) {
  return (await bookingPoints(db, [bookingId])).get(bookingId) ?? null;
}
