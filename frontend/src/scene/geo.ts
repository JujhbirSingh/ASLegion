import { Cartesian3, Cartographic, EllipsoidGeodesic, Math as CMath } from "cesium";

/** Closed ring at a geodesic distance from a point. Radii may depend on azimuth (radians). */
export function ring(lat: number, lon: number, radius: number | ((az: number) => number), steps = 96, height = 0) {
  const c = Cartographic.fromDegrees(lon, lat);
  const out: Cartesian3[] = [];
  for (let i = 0; i <= steps; i++) {
    const az = (i / steps) * CMath.TWO_PI;
    out.push(offset(c, az, typeof radius === "number" ? radius : radius(az), height));
  }
  return out;
}

export function offset(c: Cartographic, az: number, distance: number, height = 0) {
  const near = new Cartographic(c.longitude + (Math.sin(az) * 1e-4) / Math.cos(c.latitude), c.latitude + Math.cos(az) * 1e-4);
  const p = new EllipsoidGeodesic(c, near).interpolateUsingSurfaceDistance(distance);
  return Cartesian3.fromRadians(p.longitude, p.latitude, height);
}

export function ellipseRadius(a: number, b: number, azimuthDeg: number) {
  const z = CMath.toRadians(azimuthDeg);
  return (az: number) => (a * b) / Math.hypot(b * Math.cos(az - z), a * Math.sin(az - z));
}

export interface GeoPoint { t_s: number; lat_deg: number; lon_deg: number; alt_m: number }

/** Position between two published points, along the geodesic with linear height. */
export function between(a: GeoPoint, b: GeoPoint, f: number) {
  const g = new EllipsoidGeodesic(Cartographic.fromDegrees(a.lon_deg, a.lat_deg), Cartographic.fromDegrees(b.lon_deg, b.lat_deg));
  const p = g.surfaceDistance > 0.5 ? g.interpolateUsingFraction(f) : Cartographic.fromDegrees(a.lon_deg, a.lat_deg);
  p.height = a.alt_m + (b.alt_m - a.alt_m) * f;
  return p;
}

export function pathAt(points: GeoPoint[], t: number) {
  const n = points.length;
  if (t <= points[0].t_s) return between(points[0], points[1], 0);
  if (t >= points[n - 1].t_s) return between(points[n - 2], points[n - 1], 1);
  const i = points.findIndex((p) => p.t_s > t) - 1;
  return between(points[i], points[i + 1], (t - points[i].t_s) / (points[i + 1].t_s - points[i].t_s));
}

export const smooth = (x: number) => { const c = Math.min(1, Math.max(0, x)); return c * c * (3 - 2 * c); };
export const mix = (a: number, b: number, f: number) => a + (b - a) * f;
