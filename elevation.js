// Terrain elevation (Open-Meteo, Copernicus DEM ~90 m) and "plays like" distance.
import { cacheGet, cacheSet } from './storage.js';

const mem = new Map();
const keyOf = (p) => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`; // ~11 m grid, finer than the DEM

/** Elevations (m) for many points; batched 100 per request and cached. */
export async function getElevations(points) {
  const out = new Array(points.length);
  const missing = [];
  points.forEach((p, i) => {
    const k = keyOf(p);
    if (mem.has(k)) out[i] = mem.get(k);
    else {
      const c = cacheGet('elev:' + k);
      if (c != null) { mem.set(k, c); out[i] = c; }
      else missing.push(i);
    }
  });
  for (let s = 0; s < missing.length; s += 100) {
    const chunk = missing.slice(s, s + 100);
    const lats = chunk.map((i) => points[i].lat.toFixed(5)).join(',');
    const lons = chunk.map((i) => points[i].lon.toFixed(5)).join(',');
    const res = await fetch(`https://api.open-meteo.com/v1/elevation?latitude=${lats}&longitude=${lons}`);
    if (!res.ok) throw new Error('Elevation ' + res.status);
    const j = await res.json();
    chunk.forEach((i, n) => {
      const v = j.elevation[n];
      const k = keyOf(points[i]);
      mem.set(k, v);
      cacheSet('elev:' + k, v);
      out[i] = v;
    });
  }
  return out;
}

export async function getElevation(p) {
  return (await getElevations([p]))[0];
}

/**
 * "Plays like" distance.
 *  - Uphill: +1 m per 1 m rise. Downhill: −0.8 m per 1 m drop (ball flies a bit flatter on landing).
 *  - Wind (optional): ≈ +0.6 % per km/h headwind, −0.3 % per km/h tailwind (≈ 1 %/mph into, 0.5 %/mph helping).
 */
export function playsLike(dist, dh, headwindKmh = 0) {
  if (dist == null) return null;
  let adj = dist;
  if (dh != null) adj += dh >= 0 ? dh : dh * 0.8;
  if (headwindKmh) {
    const pct = headwindKmh > 0 ? headwindKmh * 0.006 : headwindKmh * 0.003;
    adj *= 1 + pct;
  }
  return adj;
}

export function elevLabel(dh) {
  if (dh == null || !isFinite(dh)) return { text: 'Elevation –', cls: '' };
  const r = Math.round(dh);
  if (Math.abs(dh) < 1) return { text: '▬ Level', cls: 'flat' };
  return dh > 0
    ? { text: `▲ +${r} m uphill`, cls: 'up' }
    : { text: `▼ ${r} m downhill`, cls: 'down' };
}
