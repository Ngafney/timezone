// Builds public/data/tz-labels.json: one label point (pole of inaccessibility of the
// largest polygon) plus a bounding box for every time zone in the boundary dataset.
// Usage: node scripts/build-labels.mjs path/to/combined-with-oceans.json
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import polylabel from 'polylabel';

const src = process.argv[2];
if (!src) {
  console.error('usage: node scripts/build-labels.mjs combined-with-oceans.json');
  process.exit(1);
}

const fc = JSON.parse(readFileSync(src, 'utf8'));

// Approximate spherical area of a ring (good enough for picking the largest part).
function ringArea(ring) {
  const R = Math.PI / 180;
  let a = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % n];
    a += (x2 - x1) * R * (2 + Math.sin(y1 * R) + Math.sin(y2 * R));
  }
  return Math.abs(a);
}

const round = (v) => Math.round(v * 1e4) / 1e4;
const out = [];

for (const f of fc.features) {
  const tzid = f.properties.tzid;
  const g = f.geometry;
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;

  let best = null;
  let bestArea = -1;
  let minX = 180, minY = 90, maxX = -180, maxY = -90;
  for (const p of polys) {
    const a = ringArea(p[0]);
    if (a > bestArea) { bestArea = a; best = p; }
    for (const [x, y] of p[0]) {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  // Bounding box of the largest part is what we fly to (avoids world-spanning boxes
  // for zones with far-flung islands, e.g. Pacific/Tarawa).
  let bx0 = 180, by0 = 90, bx1 = -180, by1 = -90;
  for (const [x, y] of best[0]) {
    if (x < bx0) bx0 = x; if (x > bx1) bx1 = x;
    if (y < by0) by0 = y; if (y > by1) by1 = y;
  }
  const precision = Math.max(bx1 - bx0, by1 - by0) / 200;
  const pt = polylabel(best, precision || 0.001);

  out.push({
    tzid,
    lon: round(pt[0]),
    lat: round(pt[1]),
    bbox: [bx0, by0, bx1, by1].map(round),
    // Rough area (steradian-ish units) used to rank label priority.
    area: Number(bestArea.toPrecision(3)),
    parts: polys.length,
  });
}

out.sort((a, b) => b.area - a.area);
mkdirSync('public/data', { recursive: true });
writeFileSync('public/data/tz-labels.json', JSON.stringify(out));
console.log(`wrote ${out.length} zones`);
