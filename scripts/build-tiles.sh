#!/usr/bin/env bash
# Regenerates the time-zone vector tiles + label index from timezone-boundary-builder.
# Requires: tippecanoe (https://github.com/felt/tippecanoe), curl, unzip, node.
# Usage: scripts/build-tiles.sh [release-tag]   (default: 2026f)
set -euo pipefail
TAG="${1:-2026f}"
WORK="$(mktemp -d)"
curl -fsSL -o "$WORK/tz.zip" \
  "https://github.com/evansiroky/timezone-boundary-builder/releases/download/${TAG}/timezones-with-oceans.geojson.zip"
unzip -o -q "$WORK/tz.zip" -d "$WORK"
GEOJSON="$(ls "$WORK"/*.json | head -1)"

# Full-precision geometry at z11 (~5 m grid); MapLibre over-zooms past that,
# so boundaries stay exact at street level. Lower zooms are simplified.
tippecanoe -o public/data/timezones.pmtiles -l timezones -Z0 -z11 \
  --detect-shared-borders --no-tiny-polygon-reduction \
  --simplification=2 --simplify-only-low-zooms \
  --coalesce-densest-as-needed --extend-zooms-if-still-dropping \
  -f -q "$GEOJSON"

node --max-old-space-size=6000 scripts/build-labels.mjs "$GEOJSON"
rm -rf "$WORK"
echo "Done: public/data/timezones.pmtiles, public/data/tz-labels.json"
