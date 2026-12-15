// OpenStreetMap data: golf courses (Overpass) and place search (Nominatim).
import { centroid, distance, pointInPolygon, nearestOnRing, pathLength } from './geo.js';
import { cacheGet, cacheSet } from './storage.js';

const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

async function overpass(query) {
  let lastErr;
  for (const url of OVERPASS) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 20000);
      const res = await fetch(url, {
        method: 'POST',
        body: 'data=' + encodeURIComponent(query),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        signal: ctrl.signal,
      });
      clearTimeout(t);
      if (!res.ok) throw new Error('Overpass ' + res.status);
      return await res.json();
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('Overpass unavailable');
}

const geomToPts = (g) => (g || []).map((p) => ({ lat: p.lat, lon: p.lon }));

/** Golf courses within radius (m) of a point, sorted by distance.
 *  Uses Overpass; if that is down or finds nothing, falls back to Nominatim. */
export async function findCourses(center, radius = 25000) {
  let list = [];
  try {
    list = await findCoursesOverpass(center, radius);
  } catch (e) {
    console.warn('Overpass course search failed, trying Nominatim', e);
  }
  if (!list.length) {
    try {
      list = await findCoursesNominatim(center, radius);
    } catch (e) {
      if (!list.length) throw e;
    }
  }
  return list;
}

async function findCoursesOverpass(center, radius) {
  const q = `[out:json][timeout:25];
(way["leisure"="golf_course"](around:${radius},${center.lat},${center.lon});
 relation["leisure"="golf_course"](around:${radius},${center.lat},${center.lon}););
out tags center bb;`;
  const data = await overpass(q);
  const seen = new Set();
  return data.elements
    .filter((e) => e.center)
    .map((e) => {
      const t = e.tags || {};
      return {
        key: `${e.type}/${e.id}`,
        type: e.type,
        id: e.id,
        name: t.name || t['name:en'] || 'Unnamed golf course',
        holesTag: t.holes ? Number(t.holes) : null,
        par: t.par || null,
        phone: t.phone || t['contact:phone'] || null,
        website: t.website || t['contact:website'] || null,
        town: t['addr:city'] || t['addr:suburb'] || null,
        center: { lat: e.center.lat, lon: e.center.lon },
        bounds: e.bounds
          ? [[e.bounds.minlat, e.bounds.minlon], [e.bounds.maxlat, e.bounds.maxlon]]
          : null,
        dist: distance(center, e.center),
      };
    })
    .filter((c) => (seen.has(c.key) ? false : seen.add(c.key)))
    .sort((a, b) => a.dist - b.dist);
}

async function findCoursesNominatim(center, radius) {
  const dLat = radius / 111195;
  const dLon = dLat / Math.cos((center.lat * Math.PI) / 180);
  const vb = [center.lon - dLon, center.lat + dLat, center.lon + dLon, center.lat - dLat].map((v) => v.toFixed(4)).join(',');
  const data = await nominatim(`search?format=json&limit=40&addressdetails=1&q=golf+course&viewbox=${vb}&bounded=1`);
  return data
    .filter((r) => r.type === 'golf_course' && (r.osm_type === 'way' || r.osm_type === 'relation'))
    .map((r) => {
      const a = r.address || {};
      const c = { lat: Number(r.lat), lon: Number(r.lon) };
      const bb = r.boundingbox.map(Number);
      return {
        key: `${r.osm_type}/${r.osm_id}`, type: r.osm_type, id: r.osm_id,
        name: r.name || 'Unnamed golf course',
        holesTag: null, par: null, phone: null, website: null,
        town: a.town || a.village || a.suburb || a.city || null,
        center: c, bounds: [[bb[0], bb[2]], [bb[1], bb[3]]],
        dist: distance(center, c),
      };
    })
    .sort((a, b) => a.dist - b.dist);
}

/** Load holes, greens, tees and hazards for one course. Cached in localStorage. */
export async function loadCourse(course, { force = false } = {}) {
  const ck = 'course:' + course.key;
  if (!force) {
    const cached = cacheGet(ck, 1000 * 60 * 60 * 24 * 14);
    if (cached) return cached;
  }
  const b = course.bounds;
  const pad = 0.002;
  const bbox = b
    ? `${b[0][0] - pad},${b[0][1] - pad},${b[1][0] + pad},${b[1][1] + pad}`
    : `${course.center.lat - 0.02},${course.center.lon - 0.02},${course.center.lat + 0.02},${course.center.lon + 0.02}`;
  const q = `[out:json][timeout:40];
${course.type === 'relation' ? 'rel' : 'way'}(${course.id})->.c;
.c out geom;
(way["golf"](${bbox});
 relation["golf"](${bbox});
 node["golf"="pin"](${bbox});
 way["natural"="water"](${bbox}););
out geom;`;
  let data;
  try {
    data = await overpass(q);
  } catch (e) {
    // Map server busy/unreachable: open the course anyway (greens can be set by tapping).
    console.warn('Overpass course load failed', e);
    const stale = cacheGet(ck); // any age
    if (stale) return stale;
    return { ...parseCourse(course, []), loadFailed: true };
  }
  const parsed = parseCourse(course, data.elements);
  cacheSet(ck, parsed);
  return parsed;
}

function outerRings(el) {
  if (el.type === 'way') return [geomToPts(el.geometry)];
  if (el.type === 'relation') {
    return (el.members || [])
      .filter((m) => m.type === 'way' && (m.role === 'outer' || m.role === '') && m.geometry)
      .map((m) => geomToPts(m.geometry));
  }
  return [];
}

export function parseCourse(course, elements) {
  const self = elements.find((e) => e.type === course.type && e.id === course.id && e.tags?.leisure === 'golf_course');
  const boundary = self ? outerRings(self).filter((r) => r.length > 2) : [];
  const inside = (p) => !boundary.length || boundary.some((r) => pointInPolygon(p, r));

  const holes = [], greens = [], tees = [], hazards = [], pins = [];
  for (const e of elements) {
    const t = e.tags || {};
    if (e === self) continue;
    if (e.type === 'node' && t.golf === 'pin') { pins.push({ lat: e.lat, lon: e.lon, ref: t.ref }); continue; }
    const rings = outerRings(e).filter((r) => r.length > 1);
    if (!rings.length) continue;
    const ring = rings[0];
    const c = centroid(ring);
    if (!inside(c) && !(t.golf === 'hole' && inside(ring[ring.length - 1]))) continue;
    switch (t.golf) {
      case 'hole':
        if (e.type === 'way') {
          holes.push({
            ref: t.ref || null,
            name: t.name || null,
            par: t.par ? Number(t.par) : null,
            handicap: t.handicap ? Number(t.handicap) : null,
            distTag: t.dist ? Number(t.dist) : null,
            line: ring,
          });
        }
        break;
      case 'green':
        greens.push({ poly: ring, center: c, ref: t.ref || null });
        break;
      case 'tee':
        tees.push({ poly: ring, center: c, name: t.tee || t.colour || null });
        break;
      case 'bunker':
        hazards.push({ kind: 'Bunker', poly: ring, center: c });
        break;
      case 'water_hazard':
      case 'lateral_water_hazard':
        hazards.push({ kind: 'Water', poly: ring, center: c });
        break;
      default:
        if (t.natural === 'water') hazards.push({ kind: 'Water', poly: ring, center: c });
    }
  }

  holes.sort((a, b) => (parseInt(a.ref) || 999) - (parseInt(b.ref) || 999));

  // Attach each hole to a green: the green containing (or nearest to) the hole line's end.
  for (const h of holes) {
    const end = h.line[h.line.length - 1];
    let best = null, bestD = Infinity;
    for (const g of greens) {
      const d = pointInPolygon(end, g.poly) ? 0 : nearestOnRing(end, g.poly).dist;
      if (d < bestD) { bestD = d; best = g; }
    }
    if (best && bestD < 60) {
      h.green = best.poly;
      h.greenCenter = best.center;
    } else {
      h.greenCenter = end; // no green polygon – use end of the hole line
    }
    const pin = pins.find((p) => distance(p, h.greenCenter) < 40);
    if (pin) h.pin = { lat: pin.lat, lon: pin.lon };
    h.tee = h.line[0];
    h.length = h.distTag || Math.round(pathLength(h.line));
  }

  return {
    key: course.key,
    name: course.name,
    center: course.center,
    bounds: course.bounds,
    phone: course.phone,
    website: course.website,
    par: course.par,
    holesTag: course.holesTag,
    boundary,
    holes,
    greens,
    tees,
    hazards,
  };
}

// Nominatim allows at most 1 request per second.
let nomLast = 0;
async function nominatim(path) {
  const wait = nomLast + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  nomLast = Date.now();
  const res = await fetch('https://nominatim.openstreetmap.org/' + path, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error('Nominatim ' + res.status);
  return res.json();
}

/** Country code (e.g. "za") for a point; cached. */
export async function countryAt(p) {
  const cached = cacheGet('country');
  if (cached) return cached;
  try {
    const r = await nominatim(`reverse?format=json&zoom=3&lat=${p.lat.toFixed(3)}&lon=${p.lon.toFixed(3)}`);
    const cc = r.address?.country_code;
    if (cc) cacheSet('country', cc);
    return cc || null;
  } catch {
    return null;
  }
}

/** Free-text place / course search. Prefers results in `country` (e.g. "za"), then worldwide. */
export async function searchPlaces(q, country = 'za') {
  const base = `search?format=json&limit=8&addressdetails=1&q=${encodeURIComponent(q)}`;
  let data = country ? await nominatim(base + '&countrycodes=' + country) : [];
  if (!data.length) data = await nominatim(base);
  return data.map((r) => ({
    name: r.name || r.display_name.split(',')[0],
    label: r.display_name,
    lat: Number(r.lat),
    lon: Number(r.lon),
    isGolf: r.type === 'golf_course' || (r.class === 'leisure' && r.type === 'golf_course'),
    osmType: r.osm_type,
    osmId: r.osm_id,
    bounds: r.boundingbox
      ? [[Number(r.boundingbox[0]), Number(r.boundingbox[2])], [Number(r.boundingbox[1]), Number(r.boundingbox[3])]]
      : null,
  }));
}
