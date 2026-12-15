// Live wind from Open-Meteo (free, no key).
import { cacheGet, cacheSet } from './storage.js';

export async function getWind(p) {
  const key = `wind:${p.lat.toFixed(2)},${p.lon.toFixed(2)}`;
  const cached = cacheGet(key, 10 * 60 * 1000);
  if (cached) return cached;
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${p.lat.toFixed(4)}&longitude=${p.lon.toFixed(4)}` +
    `&current=temperature_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,weather_code&wind_speed_unit=kmh&timezone=auto`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('Weather ' + res.status);
  const j = await res.json();
  const c = j.current;
  const out = {
    speed: c.wind_speed_10m,
    gust: c.wind_gusts_10m,
    dir: c.wind_direction_10m, // direction the wind blows FROM
    temp: c.temperature_2m,
    code: c.weather_code,
    time: c.time,
  };
  cacheSet(key, out);
  return out;
}

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compass = (deg) => COMPASS[Math.round(deg / 22.5) % 16];

/**
 * Wind relative to the shot line.
 * head > 0 = into the wind, head < 0 = helping. cross > 0 = blowing right-to-left.
 */
export function relativeWind(wind, shotBearing) {
  const a = ((wind.dir - shotBearing) * Math.PI) / 180;
  const head = wind.speed * Math.cos(a);
  const cross = wind.speed * Math.sin(a);
  let label;
  const ah = Math.abs(head), ac = Math.abs(cross);
  if (wind.speed < 3) label = 'Calm';
  else if (ah >= ac * 1.7) label = head > 0 ? 'Into the wind' : 'Wind helping';
  else if (ac >= ah * 1.7) label = cross > 0 ? 'Cross R → L' : 'Cross L → R';
  else label = (head > 0 ? 'Into, ' : 'Helping, ') + (cross > 0 ? 'R → L' : 'L → R');
  // Arrow rotation where "up" on screen = toward the target; arrow points where the wind blows TO.
  const arrow = (wind.dir + 180 - shotBearing + 360) % 360;
  return { head, cross, label, arrow };
}

const WMO = {
  0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Fog',
  51: 'Drizzle', 53: 'Drizzle', 55: 'Drizzle', 61: 'Rain', 63: 'Rain', 65: 'Heavy rain',
  80: 'Showers', 81: 'Showers', 82: 'Heavy showers', 95: 'Thunderstorm', 96: 'Thunderstorm', 99: 'Thunderstorm',
};
export const weatherText = (code) => WMO[code] || '';
