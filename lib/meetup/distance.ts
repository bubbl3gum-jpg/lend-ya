export function distanceMeters(lat: number, lon: number, stationLat: number, stationLon: number) {
  const rad = (x: number) => (x * Math.PI) / 180;
  const a =
    Math.sin(rad(stationLat - lat) / 2) ** 2 +
    Math.cos(rad(lat)) * Math.cos(rad(stationLat)) * Math.sin(rad(stationLon - lon) / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}
