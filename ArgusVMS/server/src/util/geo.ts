/**
 * Geodesy for site-scale distances.
 *
 * Everything here works in WGS84 degrees in and metres out, at ranges of a few
 * kilometres at most. At that scale the spherical formulas are accurate to well
 * under a metre, which is finer than the position a drone reports anyway.
 */

export interface LatLon {
  latitude: number;
  longitude: number;
}

const EARTH_RADIUS_M = 6371008.8;
const toRadians = (degrees: number): number => (degrees * Math.PI) / 180;
const toDegrees = (radians: number): number => (radians * 180) / Math.PI;

export function distanceMetres(from: LatLon, to: LatLon): number {
  const lat1 = toRadians(from.latitude);
  const lat2 = toRadians(to.latitude);
  const deltaLat = lat2 - lat1;
  const deltaLon = toRadians(to.longitude - from.longitude);

  const a = Math.sin(deltaLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Initial bearing from one point to another, in degrees clockwise from north. */
export function bearingDegrees(from: LatLon, to: LatLon): number {
  const lat1 = toRadians(from.latitude);
  const lat2 = toRadians(to.latitude);
  const deltaLon = toRadians(to.longitude - from.longitude);

  const y = Math.sin(deltaLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(deltaLon);
  return (toDegrees(Math.atan2(y, x)) + 360) % 360;
}

/** The point reached by travelling a distance along a bearing. */
export function destination(from: LatLon, bearing: number, metres: number): LatLon {
  const angular = metres / EARTH_RADIUS_M;
  const lat1 = toRadians(from.latitude);
  const lon1 = toRadians(from.longitude);
  const theta = toRadians(bearing);

  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angular) + Math.cos(lat1) * Math.sin(angular) * Math.cos(theta),
  );
  const lon2 = lon1 + Math.atan2(
    Math.sin(theta) * Math.sin(angular) * Math.cos(lat1),
    Math.cos(angular) - Math.sin(lat1) * Math.sin(lat2),
  );

  return {
    latitude: toDegrees(lat2),
    // Keep longitude in -180..180 rather than letting it wander past the line.
    longitude: ((toDegrees(lon2) + 540) % 360) - 180,
  };
}

/**
 * Local east/north offset in metres from an origin, for drawing a site plan.
 * Flat-earth is fine over a site and avoids carrying a projection library.
 */
export function toLocalMetres(origin: LatLon, point: LatLon): { east: number; north: number } {
  const latitudeScale = Math.cos(toRadians(origin.latitude));
  const north = toRadians(point.latitude - origin.latitude) * EARTH_RADIUS_M;
  const east = toRadians(point.longitude - origin.longitude) * EARTH_RADIUS_M * latitudeScale;
  return { east, north };
}

export function withinRadius(centre: LatLon, point: LatLon, radiusMetres: number): boolean {
  return distanceMetres(centre, point) <= radiusMetres;
}

export function isValidLatLon(point: LatLon): boolean {
  return Number.isFinite(point.latitude)
    && Number.isFinite(point.longitude)
    && Math.abs(point.latitude) <= 90
    && Math.abs(point.longitude) <= 180
    && !(point.latitude === 0 && point.longitude === 0);
}

/** Minutes since local midnight, for curfew checks. */
export function minutesSinceMidnight(at: number): number {
  const date = new Date(at);
  return date.getHours() * 60 + date.getMinutes();
}

export function withinCurfew(at: number, startMinute: number, endMinute: number): boolean {
  const minute = minutesSinceMidnight(at);
  // A window that wraps past midnight is expressed with start greater than end.
  return startMinute <= endMinute
    ? minute >= startMinute && minute <= endMinute
    : minute >= startMinute || minute <= endMinute;
}
