# Time Zone Globe 🌐

A high-resolution, zoomable, interactive 3D globe of the world's time zones —
zoom from space down to street level and see **exactly** where each time zone boundary falls.

## Features

- **Spinning 3D globe** that becomes a flat street map as you zoom in (MapLibre GL v5 globe projection).
- **Precise boundaries** — the full [timezone-boundary-builder](https://github.com/evansiroky/timezone-boundary-builder)
  dataset (derived from OpenStreetMap), tiled with no simplification at max zoom (~5 m precision).
  Includes enclaves, exclaves, and oddities like the Navajo Nation / Hopi Reservation in Arizona, plus the
  nautical zones over the oceans.
- **Zones coloured by their current UTC offset** (DST-aware, updated live). Hover a legend swatch to light up
  every zone on that offset.
- **Live clocks** on every zone label, a hover tooltip, and an info panel with local time, zone name,
  DST status, the next clock change, and how far ahead/behind you it is.
- **Your location**: your own zone is outlined (dashed teal); 📍 *Me* flies to your GPS position and
  tells you which zone polygon you're physically standing in.
- **Day / night** terminator with twilight bands.
- **Streets / Satellite / Dark** basemaps.
- **Search** by city, IANA id, abbreviation (PST, IST…), or offset (`+5:30`, `UTC-3`). Press `/` to focus.
- Deep links: map position is kept in the URL hash; `?tz=Asia/Kolkata` opens a zone.

## Run locally

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # static site in dist/
```

## Data

| File | What |
| --- | --- |
| `public/data/timezones.pmtiles` | Vector tiles of the boundaries (single-file [PMTiles](https://protomaps.com/docs/pmtiles), fetched with HTTP range requests — no tile server needed) |
| `public/data/tz-labels.json` | Label point + bounding box for each zone |

To rebuild from a newer boundary release (needs [tippecanoe](https://github.com/felt/tippecanoe)):

```bash
scripts/build-tiles.sh 2026f
```

## Deploy

It's a static site. `.github/workflows/deploy.yml` builds and publishes to **GitHub Pages** on every push to
`main` (enable Pages → Source: *GitHub Actions* in the repo settings). Any static host that supports HTTP
range requests (Netlify, Cloudflare Pages, Vercel, S3…) works too.

## Credits

- Time zone boundaries: © Evan Siroky, [timezone-boundary-builder](https://github.com/evansiroky/timezone-boundary-builder), data © OpenStreetMap contributors (ODbL)
- Basemaps: [OpenFreeMap](https://openfreemap.org) / © OpenStreetMap contributors; satellite imagery © Esri
- Rendering: [MapLibre GL JS](https://maplibre.org), [PMTiles](https://github.com/protomaps/PMTiles)
