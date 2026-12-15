// localStorage helpers: settings, cached API data, user-set greens.
const NS = 'golfgps:';

function read(k, def) {
  try {
    const v = localStorage.getItem(NS + k);
    return v == null ? def : JSON.parse(v);
  } catch {
    return def;
  }
}
function write(k, v) {
  try {
    localStorage.setItem(NS + k, JSON.stringify(v));
  } catch {
    // Storage full – drop cached course data and retry once.
    Object.keys(localStorage)
      .filter((key) => key.startsWith(NS + 'cache:'))
      .forEach((key) => localStorage.removeItem(key));
    try { localStorage.setItem(NS + k, JSON.stringify(v)); } catch { /* give up */ }
  }
}

export const settings = Object.assign(
  { units: 'm', windAdjust: true, layer: 'sat' },
  read('settings', {})
);
export function saveSettings() {
  write('settings', settings);
}

export function cacheGet(key, maxAgeMs) {
  const v = read('cache:' + key, null);
  if (!v) return null;
  if (maxAgeMs && Date.now() - v.t > maxAgeMs) return null;
  return v.d;
}
export function cacheSet(key, data) {
  write('cache:' + key, { t: Date.now(), d: data });
}

// User-placed greens: { [courseKey]: { [holeIndex]: {lat, lon} } }
export function getCustomGreens(courseKey) {
  return read('greens', {})[courseKey] || {};
}
export function setCustomGreen(courseKey, holeIdx, point) {
  const all = read('greens', {});
  all[courseKey] = all[courseKey] || {};
  if (point) all[courseKey][holeIdx] = point;
  else delete all[courseKey][holeIdx];
  write('greens', all);
}

export function recentCourses() {
  return read('recent', []);
}
export function addRecent(course) {
  const list = recentCourses().filter((c) => c.key !== course.key);
  const { key, type, id, name, center, bounds, phone, website, par, holesTag, town } = course;
  list.unshift({ key, type, id, name, center, bounds, phone, website, par, holesTag, town });
  write('recent', list.slice(0, 8));
}
