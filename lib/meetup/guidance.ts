import { bearing } from "@turf/bearing";
import { distanceMeters } from "./distance";

export type Pin = { latitude: number; longitude: number };

export const normalize = (angle: number) => ((angle % 360) + 360) % 360;

// Only an absolute reference can turn a bearing into a phone-relative arrow.
// A relative alpha of zero just means the user opened the page facing this way.
export function compassHeading(
  event: {
    absolute: boolean;
    alpha: number | null;
    webkitCompassHeading?: number;
    webkitCompassAccuracy?: number;
  },
  rotation: number,
) {
  const ios = event.webkitCompassHeading;
  if (ios !== undefined) {
    const accuracy = event.webkitCompassAccuracy;
    if (
      !Number.isFinite(ios) ||
      ios < 0 ||
      ios > 360 ||
      (accuracy !== undefined && (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > 25))
    )
      return null;
    return normalize(ios + rotation);
  }
  return event.absolute && event.alpha !== null && Number.isFinite(event.alpha)
    ? normalize(rotation - event.alpha)
    : null;
}

// Device-only wayfinding. Neither this result nor the device position is a receipt.
export function directionToStation(
  target: Pin,
  sample: { coords: Pin & { accuracy: number }; timestamp: number },
  now: number,
) {
  const { latitude, longitude, accuracy } = sample.coords;
  if (
    ![latitude, longitude, accuracy, sample.timestamp].every(Number.isFinite) ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180 ||
    accuracy < 0 ||
    accuracy > 50 ||
    now - sample.timestamp > 30_000 ||
    sample.timestamp > now + 5000
  )
    return { kind: "weak" } as const;
  const range = distanceMeters(latitude, longitude, target.latitude, target.longitude);
  if (range < Math.max(30, accuracy * 2)) return { kind: "near" } as const;
  const angle = normalize(bearing([longitude, latitude], [target.longitude, target.latitude]));
  return { kind: "direction", angle, metres: Math.round(range / 10) * 10 } as const;
}

export function mapLinks(pin: Pin) {
  const point = pin.latitude + "," + pin.longitude;
  return {
    google: "https://www.google.com/maps/dir/?api=1&destination=" + point + "&travelmode=walking",
    apple: "https://maps.apple.com/?daddr=" + point + "&dirflg=w",
  };
}
