// Where the sun is: from a place (latitude, longitude), a date and a clock time there.
// (The usual low-precision solar formulas: good to a fraction of a degree, plenty for shadows.)

export const SANTA_FE = { lat: 35.687, lon: -105.938 };
const RAD = Math.PI / 180;

// The n-th given weekday (0 Sunday) of a month (1–12), or the last one (n = -1): its day of the month.
function nthDay(y, m, wd, n) {
  if (n > 0) { const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay(); return 1 + ((wd - first + 7) % 7) + (n - 1) * 7; }
  const last = new Date(Date.UTC(y, m, 0)), ld = last.getUTCDate();
  return ld - ((last.getUTCDay() - wd + 7) % 7);
}
// Clock time there, hours ahead of UTC: the standard time zone nearest its longitude, an hour more in
// summer where daylight time is kept (North America and Europe, by their rules).
export function utcOffset(lat, lon, y, m, d) {
  const std = Math.round(lon / 15);
  const k = m * 100 + d;
  let dst = false;
  if (lon < -50 && lat > 15) dst = k >= 300 + nthDay(y, 3, 0, 2) && k < 1100 + nthDay(y, 11, 0, 1); // (2nd Sunday of March to 1st of November)
  else if (lon > -25 && lon < 45 && lat > 34) dst = k >= 300 + nthDay(y, 3, 0, -1) && k < 1000 + nthDay(y, 10, 0, -1); // (last Sunday of March to last of October)
  return { hours: std + (dst ? 1 : 0), dst };
}

// The sun's height above the horizon and its bearing (from north, clockwise), in degrees, at a clock
// time there (minutes after midnight) on a date.
export function sunPosition(lat, lon, y, m, d, minutes) {
  const off = utcOffset(lat, lon, y, m, d).hours;
  const t = Date.UTC(y, m - 1, d) + (minutes - off * 60) * 60000;
  const n = t / 86400000 - 10957.5; // (days from noon, 1 Jan 2000)
  const L = 280.46 + 0.9856474 * n, g = (357.528 + 0.9856003 * n) * RAD;
  const lam = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD, eps = (23.439 - 0.0000004 * n) * RAD;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam)), dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  const gmst = (18.697374558 + 24.06570982441908 * n) * 15;
  const H = (gmst + lon) * RAD - ra, la = lat * RAD;
  const alt = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(H));
  const az = Math.atan2(-Math.cos(dec) * Math.sin(H), Math.sin(dec) * Math.cos(la) - Math.cos(dec) * Math.cos(H) * Math.sin(la));
  return { alt: alt / RAD, az: ((az / RAD) + 360) % 360 };
}

// Sunrise and sunset there on a date, as clock minutes (null in a polar day or night).
export function sunTimes(lat, lon, y, m, d) {
  const up = (t) => sunPosition(lat, lon, y, m, d, t).alt > -0.833;
  let rise = null, set = null;
  for (let t = 0; t <= 1440; t += 5) {
    if (rise == null && up(t)) rise = t;
    if (rise != null && !up(t)) { set = t; break; }
  }
  if (rise == null || set == null || rise === 0) return null;
  return { rise, set };
}

// The direction toward the sun in the model (x east-ish, y plan-up, z up), for a plan whose north
// is `north` degrees clockwise from up.
export function sunVector(alt, az, north) {
  const N = (north || 0) * RAD, A = az * RAD, h = alt * RAD;
  const nv = [Math.sin(N), Math.cos(N)], ev = [Math.cos(N), -Math.sin(N)];
  const hx = nv[0] * Math.cos(A) + ev[0] * Math.sin(A), hy = nv[1] * Math.cos(A) + ev[1] * Math.sin(A);
  return [hx * Math.cos(h), hy * Math.cos(h), Math.sin(h)];
}

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compassName = (az) => COMPASS[Math.round(az / 22.5) % 16];
export function clockText(minutes) {
  const h = Math.floor(minutes / 60) % 24, mm = Math.round(minutes % 60);
  return `${((h + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

// A drawing's sun setting ({ lat, lon, date 'YYYY-MM-DD', time: clock minutes }; any left out: Santa Fe,
// today, 3 PM), filled in.
export function sunSetting(s = {}) {
  const t = new Date(), iso = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  return { lat: s.lat ?? SANTA_FE.lat, lon: s.lon ?? SANTA_FE.lon, date: s.date || iso, time: s.time ?? 900 };
}
// ...and where the sun is then: its height and bearing, and the direction toward it in the model
export function sunFor(s, north) {
  const f = sunSetting(s), [y, m, d] = f.date.split('-').map(Number);
  const p = sunPosition(f.lat, f.lon, y, m, d, f.time);
  return { ...f, alt: p.alt, az: p.az, up: p.alt > 0.5, vec: sunVector(p.alt, p.az, north) };
}
