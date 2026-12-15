import { distance, bearing, frontBack, nearestOnRing, fmtDist, pointInPolygon } from './geo.js';
import { findCourses, loadCourse, searchPlaces, countryAt } from './osm.js';
import { getWind, relativeWind, compass, weatherText } from './weather.js';
import { getElevations, getElevation, playsLike, elevLabel } from './elevation.js';
import {
  settings, saveSettings, getCustomGreens, setCustomGreen, recentCourses, addRecent, cacheGet, cacheSet,
} from './storage.js';

const $ = (id) => document.getElementById(id);
const L = window.L;

// ---------------------------------------------------------------- state
const S = {
  view: 'picker',
  me: null,               // {lat, lon, acc}
  courses: [],
  course: null,           // parsed course
  holes: [],              // play holes (with resolved green)
  idx: 0,
  wind: null,
  meElev: null, meElevAt: null,
  greenElev: [], teeElev: [],
  tap: null, tapElev: null,
  setGreenMode: false,
  follow: false,
  dismissedTee: new Set(),
  lastFix: 0,
};

// ---------------------------------------------------------------- map
const map = L.map('map', { zoomControl: false, attributionControl: true, tap: true, maxZoom: 20 });
const streetLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 20, maxNativeZoom: 19, attribution: '© OpenStreetMap contributors',
});
const satLayer = L.layerGroup([
  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 20, maxNativeZoom: 19, attribution: 'Imagery © Esri',
  }),
  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 20, maxNativeZoom: 19,
  }),
]);
let currentLayer = null;
function setLayer(name) {
  const want = name === 'sat' ? satLayer : streetLayer;
  if (currentLayer === want) return;
  if (currentLayer) map.removeLayer(currentLayer);
  want.addTo(map);
  currentLayer = want;
}
let pickerLayer = 'street';
setLayer(pickerLayer);

const meMarker = L.marker([0, 0], { icon: L.divIcon({ className: '', html: '<div class="me-dot"></div>', iconSize: [18, 18] }), interactive: false, zIndexOffset: 1000 });
const meAcc = L.circle([0, 0], { radius: 1, color: '#2b8cff', weight: 1, fillOpacity: 0.12, interactive: false });
const courseMarkers = L.layerGroup().addTo(map);
const holeLayer = L.layerGroup();
const tapLayer = L.layerGroup();

const last = cacheGet('lastpos');
if (last) map.setView([last.lat, last.lon], 12);
else map.setView([-28.8, 24.7], 5); // South Africa overview

// ---------------------------------------------------------------- helpers
let toastT;
function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastT);
  toastT = setTimeout(() => (t.hidden = true), ms);
}
const units = () => settings.units;
const fmt = (m) => fmtDist(m, units());
const fmtKm = (m) => (m < 1000 ? Math.round(m) + ' m' : (m / 1000).toFixed(m < 10000 ? 1 : 0) + ' km');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------------------------------------------------------- GPS
function startGPS() {
  if (!('geolocation' in navigator)) { toast('GPS not available on this device'); return; }
  navigator.geolocation.watchPosition(onFix, (err) => {
    $('gps-txt').textContent = 'No GPS';
    $('gps-chip').className = 'chip bad';
    if (err.code === 1) toast('Location permission denied – use search to find a course', 4000);
  }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
}

let firstFix = true;
function onFix(pos) {
  S.me = { lat: pos.coords.latitude, lon: pos.coords.longitude, acc: pos.coords.accuracy };
  S.lastFix = Date.now();
  meMarker.setLatLng([S.me.lat, S.me.lon]).addTo(map);
  meAcc.setLatLng([S.me.lat, S.me.lon]).setRadius(S.me.acc).addTo(map);
  cacheSet('lastpos', { lat: S.me.lat, lon: S.me.lon });
  if (firstFix) {
    firstFix = false;
    countryAt(S.me).then((cc) => { if (cc) S.country = cc; });
    if (S.view === 'picker') {
      map.setView([S.me.lat, S.me.lon], 12);
      loadNearby({ lat: S.me.lat, lon: S.me.lon });
    }
  }
  if (S.view === 'play') {
    if (S.follow) map.panTo([S.me.lat, S.me.lon], { animate: true });
    refreshMeElevation();
    updatePlay();
    checkTee();
  }
}

// ---------------------------------------------------------------- PICKER
async function loadNearby(center, radius = 25000) {
  $('course-status').textContent = 'Searching…';
  $('btn-search-area').hidden = true;
  try {
    S.courses = await findCourses(center, radius);
    // distances from the player if we have a fix
    if (S.me) S.courses.forEach((c) => (c.dist = distance(S.me, c.center)));
    S.courses.sort((a, b) => a.dist - b.dist);
    $('course-status').textContent = S.courses.length ? `${S.courses.length} found` : 'None found here';
  } catch (e) {
    console.error(e);
    $('course-status').textContent = 'Could not load courses';
    toast('Course search failed – check signal and try again');
  }
  renderCourseList();
}

function renderCourseList() {
  const ul = $('course-list');
  ul.innerHTML = '';
  courseMarkers.clearLayers();
  const recent = recentCourses().filter((r) => !S.courses.some((c) => c.key === r.key));
  const add = (c, icon) => {
    const li = document.createElement('li');
    const d = S.me ? distance(S.me, c.center) : c.dist;
    li.innerHTML = `<span class="ic">${icon}</span><span class="nm"><b>${esc(c.name)}</b><small>${esc(
      [c.town, c.holesTag ? c.holesTag + ' holes' : null, c.par ? 'Par ' + c.par : null].filter(Boolean).join(' · ')
    )}</small></span><span class="km">${d != null ? fmtKm(d) : ''}</span>`;
    li.onclick = () => openCourse(c);
    ul.appendChild(li);
  };
  if (recent.length) {
    ul.insertAdjacentHTML('beforeend', '<li class="sep">Recently played</li>');
    recent.slice(0, 3).forEach((c) => add(c, '🕘'));
    if (S.courses.length) ul.insertAdjacentHTML('beforeend', '<li class="sep">Nearby</li>');
  }
  S.courses.forEach((c) => {
    add(c, '⛳');
    L.marker([c.center.lat, c.center.lon], {
      icon: L.divIcon({ className: '', html: '<div class="course-pin">⛳</div>', iconSize: [30, 30] }),
      title: c.name,
    })
      .bindTooltip(esc(c.name), { direction: 'top', offset: [0, -14] })
      .on('click', () => openCourse(c))
      .addTo(courseMarkers);
  });
}

// Search on submit only (Nominatim's usage policy doesn't allow search-as-you-type).
let searching = false;
$('search-form').addEventListener('submit', (e) => { e.preventDefault(); doSearch(); });
$('search').addEventListener('input', () => { if (!$('search').value.trim()) $('search-results').hidden = true; });
async function doSearch() {
  const q = $('search').value.trim();
  if (!q || searching) return;
  searching = true;
  setTimeout(() => (searching = false), 1100); // max ~1 request per second
  const ul = $('search-results');
  try {
    const res = await searchPlaces(q, S.country || 'za');
    ul.innerHTML = '';
    if (!res.length) ul.innerHTML = '<li>No results</li>';
    res.forEach((r) => {
      const li = document.createElement('li');
      if (r.isGolf) li.className = 'golf';
      li.innerHTML = `${esc(r.name)}<small>${esc(r.label)}</small>`;
      li.onclick = () => pickSearchResult(r);
      ul.appendChild(li);
    });
    ul.hidden = false;
  } catch {
    toast('Search failed – check signal');
  }
}
function pickSearchResult(r) {
  $('search-results').hidden = true;
  $('search').blur();
  if (r.isGolf && (r.osmType === 'way' || r.osmType === 'relation')) {
    openCourse({
      key: `${r.osmType}/${r.osmId}`, type: r.osmType, id: r.osmId, name: r.name,
      center: { lat: r.lat, lon: r.lon }, bounds: r.bounds,
      town: r.label.split(',').slice(1, 3).join(',').trim(),
    });
    return;
  }
  if (r.bounds) map.fitBounds(r.bounds, { maxZoom: 13 });
  else map.setView([r.lat, r.lon], 13);
  $('course-list-title').textContent = `Golf courses near ${r.name}`;
  loadNearby({ lat: r.lat, lon: r.lon }, 20000);
}

map.on('moveend', () => {
  if (S.view !== 'picker' || !S.courses) return;
  if (map.getZoom() >= 9) $('btn-search-area').hidden = false;
});
$('btn-search-area').onclick = () => {
  const c = map.getCenter();
  const b = map.getBounds();
  const r = Math.min(40000, Math.max(5000, distance({ lat: c.lat, lon: c.lng }, { lat: b.getNorth(), lon: b.getEast() })));
  $('course-list-title').textContent = 'Golf courses in this area';
  loadNearby({ lat: c.lat, lon: c.lng }, r);
};
$('btn-locate').onclick = () => {
  if (!S.me) { toast('Waiting for GPS…'); return; }
  map.setView([S.me.lat, S.me.lon], 12);
  $('course-list-title').textContent = 'Golf courses near you';
  loadNearby(S.me);
};
$('btn-layer-p').onclick = () => {
  pickerLayer = pickerLayer === 'sat' ? 'street' : 'sat';
  setLayer(pickerLayer);
};
document.querySelector('#course-sheet .grab').onclick = () => $('course-sheet').classList.toggle('collapsed');

// ---------------------------------------------------------------- PLAY
async function openCourse(c) {
  toast('Loading ' + c.name + '…', 8000);
  let course;
  try {
    course = await loadCourse(c);
  } catch (e) {
    console.error(e);
    toast('Could not load course data – check signal');
    return;
  }
  $('toast').hidden = true;
  addRecent(c);
  S.course = course;
  buildHoles();
  S.view = 'play';
  $('picker').hidden = true;
  $('play').hidden = false;
  map.removeLayer(courseMarkers);
  holeLayer.addTo(map);
  tapLayer.addTo(map);
  setLayer(settings.layer);
  $('course-name').textContent = course.name;
  $('course-contact').innerHTML = [
    course.phone ? `📞 <a href="tel:${esc(course.phone)}" style="color:inherit">${esc(course.phone)}</a>` : '',
    course.website ? `🌐 <a href="${esc(course.website)}" target="_blank" rel="noopener" style="color:inherit">Website</a>` : '',
  ].filter(Boolean).join(' &nbsp; ');
  S.dismissedTee.clear();

  // Start on the hole whose tee you're standing on, otherwise hole 1.
  S.idx = 0;
  if (S.me) {
    let best = Infinity;
    S.holes.forEach((h, i) => {
      if (!h.tee) return;
      const d = distance(S.me, h.tee);
      if (d < 60 && d < best) { best = d; S.idx = i; }
    });
  }
  if (course.loadFailed) {
    toast('Hole data could not be downloaded (map server busy). Try ⋯ → Reload course data in a minute, or set greens by tapping.', 7000);
  } else if (!S.course.holes.length) {
    toast('No holes mapped for this course yet. Use ⋯ → “Set green” on each hole – it’s saved for next time.', 6000);
  }
  acquireWakeLock();
  showHole(S.idx);
  loadCourseElevations();
  refreshWind();
  refreshMeElevation(true);
}

function buildHoles() {
  const c = S.course;
  const custom = getCustomGreens(c.key);
  let base = c.holes.map((h) => ({ ...h }));
  if (!base.length) {
    const n = c.holesTag || 18;
    base = Array.from({ length: n }, (_, i) => ({ ref: String(i + 1), par: null, handicap: null, line: null }));
  }
  S.holes = base.map((h, i) => {
    const cg = custom[i];
    let green = h.pin || h.greenCenter || null;
    let poly = h.green || null;
    if (cg) {
      green = cg;
      if (poly && !pointInPolygon(cg, poly)) poly = null;
    }
    return { ...h, label: h.ref || String(i + 1), greenPt: green, poly, custom: !!cg };
  });
  S.greenElev = [];
  S.teeElev = [];
}

async function loadCourseElevations() {
  const pts = [], map_ = [];
  S.holes.forEach((h, i) => {
    if (h.greenPt) { pts.push(h.greenPt); map_.push(['g', i]); }
    if (h.tee) { pts.push(h.tee); map_.push(['t', i]); }
  });
  if (!pts.length) return;
  try {
    const el = await getElevations(pts);
    el.forEach((v, n) => {
      const [k, i] = map_[n];
      (k === 'g' ? S.greenElev : S.teeElev)[i] = v;
    });
    updatePlay();
  } catch (e) {
    console.warn('elevation', e);
  }
}

let meElevBusy = false;
async function refreshMeElevation(force) {
  if (!S.me || meElevBusy) return;
  if (!force && S.meElevAt && distance(S.me, S.meElevAt) < 10) return;
  meElevBusy = true;
  const at = { lat: S.me.lat, lon: S.me.lon };
  try {
    S.meElev = await getElevation(at);
    S.meElevAt = at;
    updatePlay();
  } catch (e) {
    console.warn('elevation', e);
  } finally {
    setTimeout(() => (meElevBusy = false), 1500); // throttle
  }
}

async function refreshWind() {
  const p = S.course?.center || S.me;
  if (!p) return;
  try {
    S.wind = await getWind(p);
    updatePlay();
  } catch (e) {
    console.warn('wind', e);
    $('wind-speed').textContent = 'Wind –';
  }
}
setInterval(() => { if (S.view === 'play') refreshWind(); }, 10 * 60 * 1000);

/** Where distances are measured from: you (if near the hole) or the tee. */
function refPoint(h) {
  const g = h.greenPt;
  if (S.me && g && distance(S.me, g) < 1500) return { pt: S.me, elev: S.meElev, fromMe: true };
  if (h.tee) return { pt: h.tee, elev: S.teeElev[S.idx], fromMe: false };
  if (S.me) return { pt: S.me, elev: S.meElev, fromMe: true };
  return null;
}

function showHole(i) {
  S.idx = (i + S.holes.length) % S.holes.length;
  S.tap = null;
  tapLayer.clearLayers();
  $('tee-banner').hidden = true;
  drawHole();
  fitHole();
  updatePlay();
}

function drawHole() {
  holeLayer.clearLayers();
  const h = S.holes[S.idx];
  if (h.line) L.polyline(h.line.map((p) => [p.lat, p.lon]), { color: '#fff', weight: 2, opacity: 0.7, dashArray: '6 8', interactive: false }).addTo(holeLayer);
  if (h.poly) L.polygon(h.poly.map((p) => [p.lat, p.lon]), { color: '#9effb8', weight: 2, fillOpacity: 0.15, interactive: false }).addTo(holeLayer);
  if (h.greenPt) {
    L.marker([h.greenPt.lat, h.greenPt.lon], {
      icon: L.divIcon({ className: '', html: '<div class="flag">⛳</div>', iconSize: [26, 26], iconAnchor: [6, 24] }),
      interactive: false,
    }).addTo(holeLayer);
  }
  // hazards of this hole, faint outline
  hazardsForHole(h, refPoint(h)?.pt).forEach((z) =>
    L.polygon(z.poly.map((p) => [p.lat, p.lon]), {
      color: z.kind === 'Water' ? '#5cc8ff' : '#f2e3b3', weight: 1, fillOpacity: 0.1, interactive: false,
    }).addTo(holeLayer)
  );
  S.meLine = L.polyline([], { color: '#ffd400', weight: 2, opacity: 0.9, interactive: false }).addTo(holeLayer);
}

function fitHole() {
  const h = S.holes[S.idx];
  const pts = [];
  if (h.line) h.line.forEach((p) => pts.push([p.lat, p.lon]));
  if (h.greenPt) pts.push([h.greenPt.lat, h.greenPt.lon]);
  if (h.poly) h.poly.forEach((p) => pts.push([p.lat, p.lon]));
  if (S.me && h.greenPt && distance(S.me, h.greenPt) < 700) pts.push([S.me.lat, S.me.lon]);
  const hud = document.querySelector('.hud').offsetHeight;
  const top = document.querySelector('.play-top').offsetHeight;
  if (pts.length >= 2) {
    map.fitBounds(pts, { paddingTopLeft: [24, top + 24], paddingBottomRight: [64, hud + 16], maxZoom: 19 });
  } else if (pts.length === 1) {
    map.setView(pts[0], 18);
  } else if (S.course?.bounds) {
    map.fitBounds(S.course.bounds, { paddingTopLeft: [10, top], paddingBottomRight: [10, hud] });
  } else if (S.me) {
    map.setView([S.me.lat, S.me.lon], 17);
  } else {
    map.setView([S.course.center.lat, S.course.center.lon], 16);
  }
  S.follow = false;
  $('btn-follow').classList.remove('active');
}

function hazardsForHole(h, ref) {
  if (!S.course?.hazards?.length || !h.greenPt) return [];
  const path = h.line && h.line.length > 1 ? h.line : [ref || h.tee || h.greenPt, h.greenPt].filter(Boolean);
  if (path.length < 2) return [];
  return S.course.hazards.filter((z) => nearestOnRing(z.center, path, false).dist < 45 || pointInPolygon(z.center, h.poly || []) );
}

function updatePlay() {
  if (S.view !== 'play' || !S.holes.length) return;
  const h = S.holes[S.idx];
  const u = units();
  $('unit-lbl').textContent = u;
  $('hole-num').textContent = h.label;
  const meta = [`Hole ${h.label}`, h.par ? `Par ${h.par}` : null, h.handicap ? `SI ${h.handicap}` : null];
  $('hole-meta').textContent = meta.filter(Boolean).join(' · ');

  // GPS chip
  const chip = $('gps-chip');
  if (S.me) {
    const ref0 = refPoint(h);
    const off = ref0 && !ref0.fromMe;
    $('gps-txt').textContent = off ? 'From tee' : `GPS ±${Math.round(S.me.acc)} m`;
    chip.className = 'chip ' + (off ? '' : S.me.acc <= 10 ? 'good' : S.me.acc > 30 ? 'bad' : '');
  }

  const ref = refPoint(h);
  const g = h.greenPt;
  if (!g || !ref) {
    ['d-front', 'd-center', 'd-back'].forEach((id) => ($(id).textContent = '–'));
    $('plays-like').textContent = '–';
    setElev(null);
    if (!g) { $('elev-txt').textContent = 'Green not set – tap ⋯'; }
    S.meLine?.setLatLngs([]);
    renderHoleInfo(h, ref);
    renderWind(h, ref);
    return;
  }
  const dc = distance(ref.pt, g);
  let df = null, db = null;
  if (h.poly) {
    const fb = frontBack(ref.pt, h.poly);
    df = distance(ref.pt, fb.front);
    db = distance(ref.pt, fb.back);
  }
  $('d-front').textContent = df != null ? fmt(df) : '–';
  $('d-center').textContent = fmt(dc);
  $('d-back').textContent = db != null ? fmt(db) : '–';
  S.meLine?.setLatLngs(ref.fromMe ? [[ref.pt.lat, ref.pt.lon], [g.lat, g.lon]] : []);

  const ge = S.greenElev[S.idx];
  const dh = ge != null && ref.elev != null ? ge - ref.elev : null;
  setElev(dh);
  const rw = S.wind ? relativeWind(S.wind, bearing(ref.pt, g)) : null;
  const pl = playsLike(dc, dh, settings.windAdjust && rw ? rw.head : 0);
  $('plays-like').textContent = dh == null && !(settings.windAdjust && rw) ? '–' : fmt(pl);

  renderWind(h, ref, rw);
  renderHoleInfo(h, ref, dh);
  renderHazards(h, ref);
  if (S.tap) drawTap();
}

function setElev(dh) {
  const l = elevLabel(dh);
  $('elev-txt').textContent = l.text;
  $('elev-chip').className = 'chip ' + l.cls;
}

function renderWind(h, ref, rw) {
  const w = S.wind;
  if (!w) return;
  if (!rw && ref && h.greenPt) rw = relativeWind(w, bearing(ref.pt, h.greenPt));
  $('wind-speed').textContent = `${Math.round(w.speed)} km/h ${compass(w.dir)}`;
  const parts = [rw ? rw.label : '', `gusts ${Math.round(w.gust)}`, `${Math.round(w.temp)}°C`, weatherText(w.code)];
  $('wind-desc').textContent = parts.filter(Boolean).join(' · ');
  // Up = toward the green. Without a shot line, show the true direction (up = north).
  $('wind-arrow').style.transform = `rotate(${rw ? rw.arrow : (w.dir + 180) % 360}deg)`;
}

function renderHoleInfo(h, ref, dh) {
  const lines = [];
  if (h.name) lines.push(`<b>${esc(h.name)}</b>`);
  const bits = [];
  if (h.par) bits.push(`Par ${h.par}`);
  if (h.handicap) bits.push(`Stroke index ${h.handicap}`);
  if (h.length) bits.push(`Length ${fmt(h.length)} ${units()}`);
  if (bits.length) lines.push(bits.join(' · '));
  const te = S.teeElev[S.idx], ge = S.greenElev[S.idx];
  if (te != null && ge != null) {
    const d = Math.round(ge - te);
    lines.push(`Tee → green elevation: ${d > 0 ? '+' : ''}${d} m`);
  }
  if (h.poly && h.greenPt) {
    const fb = frontBack(h.tee || ref?.pt || h.greenPt, h.poly);
    lines.push(`Green depth ≈ ${fmt(distance(fb.front, fb.back))} ${units()}`);
  }
  if (h.custom) lines.push('<span class="muted">Green position set by you</span>');
  if (!S.course.holes.length) lines.push('<span class="muted">This course has no holes on OpenStreetMap yet – set greens via ⋯.</span>');
  $('hole-info').innerHTML = lines.join('<br>');
}

function renderHazards(h, ref) {
  const tbl = $('hazards');
  const g = h.greenPt;
  const dGreen = distance(ref.pt, g);
  const rows = hazardsForHole(h, ref.pt)
    .map((z) => {
      const fb = frontBack(ref.pt, z.poly);
      return { kind: z.kind, reach: distance(ref.pt, fb.front), carry: distance(ref.pt, fb.back), toGreen: distance(z.center, g) };
    })
    .filter((r) => r.toGreen < dGreen + 15 && r.carry > 0) // ahead of you
    .sort((a, b) => a.reach - b.reach)
    .slice(0, 8);
  if (!rows.length) { tbl.innerHTML = '<tr><td class="muted">No mapped hazards ahead</td></tr>'; return; }
  tbl.innerHTML = `<tr><th>Hazard</th><th class="n">Reach</th><th class="n">Carry</th></tr>` +
    rows.map((r) => `<tr><td>${r.kind === 'Water' ? '💧' : '⛱'} ${r.kind}</td><td class="n">${fmt(r.reach)}</td><td class="n">${fmt(r.carry)}</td></tr>`).join('');
}

// ---------------------------------------------------------------- tap-to-measure / set green
map.on('click', async (e) => {
  if (S.view !== 'play') return;
  const p = { lat: e.latlng.lat, lon: e.latlng.lng };
  if (S.setGreenMode) {
    setCustomGreen(S.course.key, S.idx, p);
    S.setGreenMode = false;
    $('setgreen-banner').hidden = true;
    buildHoles();
    loadCourseElevations();
    showHole(S.idx);
    toast('Green saved for hole ' + S.holes[S.idx].label);
    return;
  }
  if (S.tap && map.latLngToContainerPoint([S.tap.lat, S.tap.lon]).distanceTo(e.containerPoint) < 30) {
    S.tap = null;
    tapLayer.clearLayers();
    return;
  }
  S.tap = p;
  S.tapElev = null;
  drawTap();
  try {
    S.tapElev = await getElevation(p);
    if (S.tap === p) drawTap();
  } catch { /* offline – distances only */ }
});

function drawTap() {
  tapLayer.clearLayers();
  const h = S.holes[S.idx];
  const ref = refPoint(h);
  const p = S.tap;
  L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', html: '<div class="tap-dot"></div>', iconSize: [14, 14] }), interactive: false }).addTo(tapLayer);
  const leg = (a, b, aElev, bElev) => {
    const d = distance(a, b);
    let el = '';
    if (aElev != null && bElev != null) {
      const dh = Math.round(bElev - aElev);
      if (dh) el = ` <small class="${dh > 0 ? 'up' : 'down'}">${dh > 0 ? '▲+' : '▼'}${dh}m</small>`;
    }
    L.polyline([[a.lat, a.lon], [b.lat, b.lon]], { color: '#fff', weight: 2, dashArray: '4 6', interactive: false })
      .bindTooltip(`${fmt(d)}${units()}${el}`, { permanent: true, direction: 'center', className: 'dist-label' })
      .addTo(tapLayer);
  };
  if (ref) leg(ref.pt, p, ref.elev, S.tapElev);
  if (h.greenPt) leg(p, h.greenPt, S.tapElev, S.greenElev[S.idx]);
}

// ---------------------------------------------------------------- tee detection
function checkTee() {
  if (!S.me || S.setGreenMode) return;
  for (let j = 0; j < S.holes.length; j++) {
    const h = S.holes[j];
    if (j === S.idx || !h.tee || S.dismissedTee.has(j)) continue;
    if (distance(S.me, h.tee) < 20) {
      const b = $('tee-banner');
      b.innerHTML = `On the tee of hole ${esc(h.label)}? <button class="pill small" id="tee-go">Go</button><button class="pill small" id="tee-no">✕</button>`;
      b.hidden = false;
      $('tee-go').onclick = () => { S.dismissedTee.add(j); showHole(j); };
      $('tee-no').onclick = () => { S.dismissedTee.add(j); b.hidden = true; };
      return;
    }
  }
}

// ---------------------------------------------------------------- buttons
$('btn-prev').onclick = () => showHole(S.idx - 1);
$('btn-next').onclick = () => showHole(S.idx + 1);
$('btn-fit').onclick = () => fitHole();
$('btn-follow').onclick = () => {
  if (!S.me) return toast('Waiting for GPS…');
  S.follow = !S.follow;
  $('btn-follow').classList.toggle('active', S.follow);
  if (S.follow) map.setView([S.me.lat, S.me.lon], Math.max(map.getZoom(), 17));
};
map.on('dragstart', () => { S.follow = false; $('btn-follow').classList.remove('active'); });
$('btn-layer').onclick = () => {
  settings.layer = settings.layer === 'sat' ? 'street' : 'sat';
  saveSettings();
  setLayer(settings.layer);
};
$('btn-back').onclick = () => {
  S.view = 'picker';
  $('play').hidden = true;
  $('picker').hidden = false;
  map.removeLayer(holeLayer);
  map.removeLayer(tapLayer);
  courseMarkers.addTo(map);
  setLayer(pickerLayer);
  releaseWakeLock();
  renderCourseList();
  if (S.course?.bounds) map.fitBounds(S.course.bounds, { maxZoom: 13 });
};
$('btn-hole').onclick = () => {
  const grid = $('hole-grid');
  grid.innerHTML = '';
  S.holes.forEach((h, i) => {
    const b = document.createElement('button');
    b.className = i === S.idx ? 'cur' : '';
    b.innerHTML = `${esc(h.label)}${h.par ? `<small>Par ${h.par}</small>` : ''}`;
    b.onclick = () => { $('hole-picker').close(); showHole(i); };
    grid.appendChild(b);
  });
  $('hole-picker').showModal();
};
$('btn-menu').onclick = () => {
  $('opt-units').value = settings.units;
  $('opt-wind').checked = settings.windAdjust;
  $('menu').showModal();
};
$('opt-units').onchange = (e) => { settings.units = e.target.value; saveSettings(); updatePlay(); if (S.tap) drawTap(); };
$('opt-wind').onchange = (e) => { settings.windAdjust = e.target.checked; saveSettings(); updatePlay(); };
$('btn-setgreen').onclick = () => {
  $('menu').close();
  S.setGreenMode = true;
  $('setgreen-banner').hidden = false;
  if (settings.layer !== 'sat') { settings.layer = 'sat'; saveSettings(); setLayer('sat'); }
};
$('btn-cancel-set').onclick = () => { S.setGreenMode = false; $('setgreen-banner').hidden = true; };
$('btn-cleargreen').onclick = () => {
  setCustomGreen(S.course.key, S.idx, null);
  $('menu').close();
  buildHoles();
  loadCourseElevations();
  showHole(S.idx);
};
$('btn-reload').onclick = async () => {
  $('menu').close();
  toast('Reloading course…', 8000);
  try {
    const c = recentCourses().find((r) => r.key === S.course.key) || S.course;
    const fresh = await loadCourse(c, { force: true });
    if (fresh.loadFailed) { toast('Map server still busy – try again shortly'); return; }
    S.course = fresh;
    buildHoles();
    showHole(Math.min(S.idx, S.holes.length - 1));
    loadCourseElevations();
    toast('Course updated');
  } catch {
    toast('Reload failed – check signal');
  }
};

// ---------------------------------------------------------------- wake lock
let wakeLock = null;
async function acquireWakeLock() {
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch { /* not allowed */ }
}
function releaseWakeLock() { wakeLock?.release?.(); wakeLock = null; }
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && S.view === 'play') { acquireWakeLock(); refreshWind(); }
});

// ---------------------------------------------------------------- boot
renderCourseList();
startGPS();
if (!last) $('course-status').textContent = 'Waiting for GPS… or search a town';
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// Exposed for debugging / tests.
window.__golf = { S, map, showHole, openCourse, loadNearby };
