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

// ------------------------------------------------------------ zone colours
// One continuous ramp across the day instead of a patchwork of unrelated hues:
// the hue drifts steadily from blue (UTC−12) through teal, green, gold and
// coral to rose (UTC+14), so any region you look at shows a few neighbouring,
// harmonious colours. Lightness alternates between consecutive hours so that
// zones one hour apart still separate cleanly, and the unusual :30 / :45 zones
// get their own deeper / paler step of the same hue. Built in OKLCH so every
// colour has comparable visual weight (and dark text is legible on all of them).

function oklch(L, C, hDeg) {
  const h = (hDeg * Math.PI) / 180;
  const toRgb = (c) => {
    const a = c * Math.cos(h);
    const b = c * Math.sin(h);
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
  };
  // Pull chroma in until the colour fits sRGB (keeps hue and lightness true).
  let rgb = toRgb(C);
  for (let c = C; c > 0 && rgb.some((v) => v < -0.0005 || v > 1.0005); c -= 0.004) rgb = toRgb(c);
  const hex = rgb
    .map((v) => {
      const x = Math.min(1, Math.max(0, v));
      const g = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
      return Math.round(g * 255).toString(16).padStart(2, '0');
    })
    .join('');
  return '#' + hex;
}

const HUE_WEST = 256; // UTC−12: blue
const HUE_EAST = 2; //   UTC+14: rose
const colorCache = new Map();

/** Colour for a UTC offset in minutes. */
export function offsetColor(min) {
  if (min == null) return '#c7c7cc';
  let c = colorCache.get(min);
  if (c) return c;
  const t = Math.min(1, Math.max(0, (min + 720) / 1560));
  const hue = HUE_WEST + (HUE_EAST - HUE_WEST) * t;
  // Yellows only look clean when they are light, so the ramp crests there.
  const base = 0.775 + 0.09 * Math.exp(-(((hue - 108) / 58) ** 2));
  const frac = ((min % 60) + 60) % 60;
  const odd = Math.abs(Math.floor(min / 60)) % 2 === 1;
  let L, C;
  if (frac === 0) [L, C] = odd ? [base - 0.045, 0.145] : [base + 0.04, 0.12];
  else if (frac === 30) [L, C] = [base - 0.09, 0.165];
  else [L, C] = [base + 0.085, 0.075];
  c = oklch(L, C, hue);
  colorCache.set(min, c);
  return c;
}
