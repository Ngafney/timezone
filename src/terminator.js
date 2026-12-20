// Day/night terminator + twilight bands as GeoJSON polygons.

const RAD = Math.PI / 180;

/** Subsolar point (declination, longitude) in degrees for a given instant. */
export function subsolarPoint(date) {
  const jd = date.getTime() / 86400000 + 2440587.5;
  const n = jd - 2451545.0;
  const L = (280.46 + 0.9856474 * n) % 360;
  const g = ((357.528 + 0.9856003 * n) % 360) * RAD;
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const eps = (23.439 - 0.0000004 * n) * RAD;
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
  // Greenwich mean sidereal time (degrees)
  const gmst = (280.46061837 + 360.98564736629 * n) % 360;
  let lon = (ra / RAD - gmst) % 360;
  if (lon > 180) lon -= 360;
  if (lon < -180) lon += 360;
  return { lat: dec / RAD, lon };
}

/**
 * Polygon of the region where the sun is below `altitude` degrees.
 * Along each meridian that region is a single interval touching the "dark" pole,
 * so we bisect for its edge column by column.
 */
function darkPolygon(sun, altitude) {
  const dec = sun.lat * RAD;
  const sinH = Math.sin(altitude * RAD);
  const darkPole = dec >= 0 ? -90 : 90;
  const coords = [];
  const LIM = 89.5;

  for (let lon = -180; lon <= 180; lon += 1) {
    const dl = (lon - sun.lon) * RAD;
    const A = Math.sin(dec);
    const B = Math.cos(dec) * Math.cos(dl);
    const alt = (lat) => A * Math.sin(lat * RAD) + B * Math.cos(lat * RAD); // sin(altitude)
    // Latitude of maximum sun altitude along this meridian.
    let peak = Math.atan2(A, B) / RAD;
    if (peak > 90) peak = 90;
    if (peak < -90) peak = -90;

    let edge;
    if (alt(darkPole) >= sinH) edge = darkPole; // no darkness in this column
    else if (alt(peak) < sinH) edge = -darkPole; // whole column dark
    else {
      let a = darkPole;
      let b = peak;
      for (let i = 0; i < 30; i++) {
        const m = (a + b) / 2;
        if (alt(m) < sinH) a = m;
        else b = m;
      }
      edge = (a + b) / 2;
    }
    coords.push([lon, Math.max(-LIM, Math.min(LIM, edge))]);
  }
  const pole = darkPole > 0 ? LIM : -LIM;
  coords.push([180, pole], [-180, pole], coords[0]);
  return coords;
}

export function nightGeoJSON(date = new Date()) {
  const sun = subsolarPoint(date);
  const bands = [
    { altitude: 0, name: 'night' },
    { altitude: -6, name: 'civil' },
    { altitude: -12, name: 'nautical' },
    { altitude: -18, name: 'astronomical' },
  ];
  return {
    sun,
    geojson: {
      type: 'FeatureCollection',
      features: bands.map((b) => ({
        type: 'Feature',
        properties: { band: b.name },
        geometry: { type: 'Polygon', coordinates: [darkPolygon(sun, b.altitude)] },
      })),
    },
  };
}
