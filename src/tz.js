// Time-zone helpers built on the browser's own IANA database (Intl).

const fmtCache = new Map();
function fmt(tz, opts) {
  const key = tz + JSON.stringify(opts);
  let f = fmtCache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, ...opts });
    fmtCache.set(key, f);
  }
  return f;
}

export function isSupported(tz) {
  try {
    fmt(tz, {});
    return true;
  } catch {
    return false;
  }
}

/** UTC offset of `tz` at `date`, in minutes (e.g. +330 for India). null if unknown. */
export function offsetMinutes(tz, date = new Date()) {
  try {
    const part = fmt(tz, { timeZoneName: 'longOffset' })
      .formatToParts(date)
      .find((p) => p.type === 'timeZoneName').value; // "GMT+05:30" or "GMT"
    const m = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(part);
    if (!m) return 0;
    const v = Number(m[2]) * 60 + Number(m[3] || 0);
    return m[1] === '-' ? -v : v;
  } catch {
    return null;
  }
}

export function formatOffset(min, { short = false } = {}) {
  if (min == null) return '?';
  const sign = min < 0 ? '−' : '+';
  const a = Math.abs(min);
  const h = Math.floor(a / 60);
  const m = a % 60;
  if (short) return `${sign}${h}${m ? ':' + String(m).padStart(2, '0') : ''}`;
  return `UTC${sign}${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatDiff(min) {
  if (min === 0) return 'Same time as you';
  const a = Math.abs(min);
  const h = Math.floor(a / 60);
  const m = a % 60;
  const s = `${h ? h + 'h' : ''}${m ? (h ? ' ' : '') + m + 'm' : ''}`;
  return min > 0 ? `${s} ahead of you` : `${s} behind you`;
}

export function timeString(tz, date = new Date(), seconds = false) {
  return fmt(tz, {
    hour: 'numeric',
    minute: '2-digit',
    ...(seconds ? { second: '2-digit' } : {}),
    hour12: use12h(),
  }).format(date);
}

export function dateString(tz, date = new Date()) {
  return fmt(tz, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(date);
}

export function zoneNames(tz, date = new Date()) {
  const pick = (style) =>
    fmt(tz, { timeZoneName: style }).formatToParts(date).find((p) => p.type === 'timeZoneName')?.value;
  return { long: pick('long'), short: pick('short') };
}

let _12h;
export function use12h() {
  if (_12h === undefined) {
    _12h = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hour12 ?? false;
  }
  return _12h;
}

/** Info about daylight saving for a zone around `date`. */
export function dstInfo(tz, date = new Date()) {
  const y = date.getUTCFullYear();
  const jan = offsetMinutes(tz, new Date(Date.UTC(y, 0, 1)));
  const jul = offsetMinutes(tz, new Date(Date.UTC(y, 6, 1)));
  const now = offsetMinutes(tz, date);
  const observes = jan !== jul;
  return {
    observes,
    inDst: observes && now === Math.max(jan, jul),
    standard: Math.min(jan, jul),
    next: nextTransition(tz, date),
  };
}

/** Next instant (within ~13 months) when the zone's UTC offset changes. */
export function nextTransition(tz, from = new Date()) {
  const start = offsetMinutes(tz, from);
  const DAY = 86400000;
  let lo = from.getTime();
  let hi = null;
  for (let t = lo + DAY; t < lo + 400 * DAY; t += DAY) {
    if (offsetMinutes(tz, new Date(t)) !== start) {
      hi = t;
      lo = t - DAY;
      break;
    }
  }
  if (hi == null) return null;
  while (hi - lo > 60000) {
    const mid = Math.floor((lo + hi) / 2);
    if (offsetMinutes(tz, new Date(mid)) === start) lo = mid;
    else hi = mid;
  }
  const at = new Date(Math.floor(hi / 60000) * 60000); // transitions fall on whole minutes
  const after = offsetMinutes(tz, at);
  return { at, before: start, after, delta: after - start };
}

/** Human-friendly name pieces for an IANA id. */
export function prettyZone(tzid) {
  const etc = /^Etc\/GMT([+-])(\d+)$/.exec(tzid);
  if (etc) {
    // POSIX-style names have inverted signs: Etc/GMT+5 is UTC−5.
    const h = Number(etc[2]);
    const sign = etc[1] === '+' ? '−' : '+';
    return { city: `UTC${sign}${h}`, region: 'International waters (nautical time)', ocean: true };
  }
  if (tzid === 'Etc/UTC' || tzid === 'Etc/GMT') {
    return { city: 'UTC', region: 'Coordinated Universal Time', ocean: false };
  }
  const parts = tzid.split('/');
  const city = parts.pop().replace(/_/g, ' ');
  return { city, region: parts.join(' / ').replace(/_/g, ' '), ocean: false };
}

// Colour schemes for UTC offsets. Neighbouring whole-hour zones always contrast.
const VIVID = ['#ffc800', '#ff4fa3', '#34d058', '#ff6b4a', '#14c8b4', '#ff9500', '#a6d900', '#2f9bff'];
const SIMPLE = { even: '#14a89e', odd: '#f2a516', fractional: '#e2557a' };

let scheme = 'simple';
export function setColorScheme(name) {
  scheme = name === 'vivid' ? 'vivid' : 'simple';
}

function mixWhite(hex, t) {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.round(c + (255 - c) * t));
  return `rgb(${ch.join(',')})`;
}

/** Colour for a UTC offset in minutes. */
export function offsetColor(min) {
  if (min == null) return '#c7c7cc';
  const hour = Math.floor(min / 60);
  const whole = min % 60 === 0;
  if (scheme === 'simple') {
    // Two alternating colours, plus one accent for the unusual :30 / :45 zones.
    if (!whole) return SIMPLE.fractional;
    return Math.abs(hour) % 2 === 0 ? SIMPLE.even : SIMPLE.odd;
  }
  const base = VIVID[(((hour + 12) % VIVID.length) + VIVID.length) % VIVID.length];
  return whole ? base : mixWhite(base, 0.4);
}
