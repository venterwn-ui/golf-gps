// Geometry helpers. Points are {lat, lon}.
const R = 6371008.8; // mean Earth radius (m)
const toRad = (d) => (d * Math.PI) / 180;
const toDeg = (r) => (r * 180) / Math.PI;

export const M_TO_YD = 1.0936133;

/** Great-circle distance in metres. */
export function distance(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing a→b in degrees (0 = north, clockwise). */
export function bearing(a, b) {
  const φ1 = toRad(a.lat), φ2 = toRad(b.lat), Δλ = toRad(b.lon - a.lon);
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/** Polygon centroid (simple planar approximation – fine for a green). */
export function centroid(poly) {
  if (!poly || !poly.length) return null;
  // Work relative to the first vertex to avoid floating-point cancellation.
  const o = poly[0];
  const pts = poly.map((p) => ({ lat: p.lat - o.lat, lon: p.lon - o.lon }));
  let lat = 0, lon = 0, a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const f = pts[j].lon * pts[i].lat - pts[i].lon * pts[j].lat;
    lat += (pts[j].lat + pts[i].lat) * f;
    lon += (pts[j].lon + pts[i].lon) * f;
    a += f;
  }
  if (Math.abs(a) < 1e-14) {
    return {
      lat: poly.reduce((s, p) => s + p.lat, 0) / poly.length,
      lon: poly.reduce((s, p) => s + p.lon, 0) / poly.length,
    };
  }
  a *= 3;
  return { lat: o.lat + lat / a, lon: o.lon + lon / a };
}

/** Ray-casting point in polygon. */
export function pointInPolygon(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].lon, yi = poly[i].lat, xj = poly[j].lon, yj = poly[j].lat;
    if ((yi > p.lat) !== (yj > p.lat) && p.lon < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

// Local planar projection (metres) around an origin – accurate over a golf hole.
function project(origin, p) {
  const k = Math.cos(toRad(origin.lat));
  return { x: toRad(p.lon - origin.lon) * R * k, y: toRad(p.lat - origin.lat) * R };
}
function unproject(origin, v) {
  const k = Math.cos(toRad(origin.lat));
  return { lat: origin.lat + toDeg(v.y / R), lon: origin.lon + toDeg(v.x / (R * k)) };
}

/**
 * Front / back of the green along the line from the player through the green centre.
 * Intersects that line with the green polygon; front = nearest crossing, back = farthest.
 * Falls back to nearest/farthest vertex if the line misses the polygon.
 */
export function frontBack(player, green) {
  const c = centroid(green);
  const P = project(c, player);
  const d = { x: -P.x, y: -P.y };
  const len = Math.hypot(d.x, d.y) || 1;
  d.x /= len; d.y /= len;
  const ts = [];
  for (let i = 0, j = green.length - 1; i < green.length; j = i++) {
    const A = project(c, green[j]), B = project(c, green[i]);
    const e = { x: B.x - A.x, y: B.y - A.y };
    const den = d.x * e.y - d.y * e.x;
    if (Math.abs(den) < 1e-12) continue;
    const w = { x: A.x - P.x, y: A.y - P.y };
    const t = (w.x * e.y - w.y * e.x) / den; // along ray
    const u = (w.x * d.y - w.y * d.x) / den; // along edge
    if (u >= 0 && u <= 1 && t >= 0) ts.push(t);
  }
  if (ts.length >= 2) {
    const tf = Math.min(...ts), tb = Math.max(...ts);
    const front = unproject(c, { x: P.x + d.x * tf, y: P.y + d.y * tf });
    const back = unproject(c, { x: P.x + d.x * tb, y: P.y + d.y * tb });
    return { front, center: c, back };
  }
  let near = green[0], far = green[0];
  for (const g of green) {
    if (distance(player, g) < distance(player, near)) near = g;
    if (distance(player, g) > distance(player, far)) far = g;
  }
  return { front: near, center: c, back: far };
}

/** Closest point on a polygon ring (closed) or polyline (closed=false) to p, and its distance. */
export function nearestOnRing(p, ring, closed = true) {
  let best = { dist: Infinity, point: ring[0] };
  if (ring.length === 1) return { dist: distance(p, ring[0]), point: ring[0] };
  const n = closed ? ring.length : ring.length - 1;
  for (let i = 0; i < n; i++) {
    const A = project(p, ring[i]);
    const B = project(p, ring[(i + 1) % ring.length]);
    const e = { x: B.x - A.x, y: B.y - A.y };
    const l2 = e.x * e.x + e.y * e.y;
    let t = l2 ? -(A.x * e.x + A.y * e.y) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    const q = { x: A.x + e.x * t, y: A.y + e.y * t };
    const dd = Math.hypot(q.x, q.y);
    if (dd < best.dist) best = { dist: dd, point: unproject(p, q) };
  }
  return best;
}

/** Length of a polyline in metres. */
export function pathLength(line) {
  let s = 0;
  for (let i = 1; i < line.length; i++) s += distance(line[i - 1], line[i]);
  return s;
}

export function fmtDist(m, units) {
  if (m == null || !isFinite(m)) return '–';
  return Math.round(units === 'yd' ? m * M_TO_YD : m).toString();
}
