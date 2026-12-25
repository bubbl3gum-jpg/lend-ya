import { distanceMeters } from "./distance";
import type { Pin } from "./guidance";

export const counterFields = {
  name: "Counter name",
  nameZh: "櫃台名稱",
  floor: "Concourse level",
  exits: "Nearest gates or exits",
  train: "From the train, before tapping out",
  trainZh: "搭車抵達，出閘前",
  walk: "From the street, outside the fare gates",
  walkZh: "步行進站，非付費區",
};
type Labels = Record<keyof typeof counterFields, string>;
export type CounterDetails = Labels & { pin: Pin | null; photo: string | null; area: "UNPAID" };
export type Counter = {
  id: number;
  stationId: number;
  code: string;
  active: boolean;
  details: CounterDetails;
};
export type MeetingPoint = Counter & { superseded: boolean };

export function checkedDetails(input: unknown, station: Pin | null, radius: number): CounterDetails | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const data = input as Record<string, unknown>;
  const labels = {} as Labels;
  if (
    Object.keys(data).some((k) => !Object.hasOwn(counterFields, k) && !["pin", "area", "photo"].includes(k))
  )
    return null;
  for (const key of Object.keys(counterFields) as (keyof Labels)[]) {
    const s = data[key];
    if (
      typeof s !== "string" ||
      !s.trim() ||
      s.length > (key.startsWith("walk") || key.startsWith("train") ? 240 : 80) ||
      /[<>]|https?:|www\./i.test(s)
    )
      return null;
    labels[key] = s.trim();
  }
  // No participant is told to pay to enter. A photo can only refer to a
  // rights-cleared, preprocessed, content-addressed asset in the local build.
  if (
    data.area !== "UNPAID" ||
    (data.photo !== null && (typeof data.photo !== "string" || !/^[a-f0-9]{64}$/.test(data.photo)))
  )
    return null;
  let pin: Pin | null = null;
  if (data.pin !== null) {
    if (!station || typeof data.pin !== "object" || Array.isArray(data.pin)) return null;
    const { latitude, longitude } = data.pin as Pin;
    if (
      Object.keys(data.pin).length !== 2 ||
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      Math.abs(latitude) > 90 ||
      Math.abs(longitude) > 180 ||
      distanceMeters(latitude, longitude, station.latitude, station.longitude) > radius
    )
      return null;
    pin = { latitude, longitude };
  }
  return { ...labels, area: "UNPAID", pin, photo: data.photo };
}
