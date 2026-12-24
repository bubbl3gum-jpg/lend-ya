// Calendar dates are Gregorian YYYY-MM-DD in Taipei. UTC arithmetic on
// these date-only keys keeps device time zones and DST out of the grid.
export function dateKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

export function shiftDays(day: string, distance: number) {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() + distance);
  return dateKey(date);
}

export function shiftMonths(day: string, distance: number) {
  const date = new Date(day);
  const number = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() + distance + 1, 0);
  date.setUTCDate(Math.min(number, date.getUTCDate()));
  return dateKey(date);
}

function taipeiWallTime(instant: Date) {
  return new Date(instant.getTime() + 8 * 3600000).toISOString();
}

// Only public day-level unavailability is sent to the picker. A partial day
// is selectable. Exact conflicts (including within the range) are checked
// again by the existing booking endpoint for each quote and confirmation.
export function bookingCalendar(
  bookings: { status: string; startAt: Date; endAt: Date }[],
  now: Date,
) {
  const wall = taipeiWallTime(now);
  const today = wall.slice(0, 10);
  const hour = Number(wall.slice(11, 13)) + 1;
  const initialTime = hour === 24 ? "23:59" : String(hour).padStart(2, "0") + ":00";
  const blocked = bookings.flatMap(({ status, startAt, endAt }) => {
    if (status !== "CONFIRMED" || endAt <= now) return [];
    const start = taipeiWallTime(startAt);
    const atMidnight = start.endsWith("T00:00:00.000Z");
    const from = shiftDays(start.slice(0, 10), atMidnight ? 0 : 1);
    const until = taipeiWallTime(endAt).slice(0, 10);
    return from < until ? [{ from, until, atMidnight }] : [];
  });
  return { today, initialTime, blocked };
}
