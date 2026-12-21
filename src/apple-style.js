// Restyles OpenFreeMap's "liberty" style (OpenMapTiles schema) toward an
// Apple Maps look: soft green land, deeper green forests, clear blue water,
// white roads with soft grey casings, mauve region labels, terrain relief.

const C = {
  land: '#e9eed9',
  urban: '#ecebe6',
  wood: '#c6dcaa',
  grass: '#d9e8c2',
  park: '#cde4b2',
  sand: '#f1ebd6',
  ice: '#ffffff',
  water: '#9ccbf2',
  waterLabel: '#4f7fb3',
  building: '#e2e0db',
  roadCasing: '#c9ced6',
  motorwayLow: '#a7b0bd',
  motorwayCasing: '#aeb6c2',
  country: '#a98bae',
  state: '#c2b0c6',
  regionLabel: '#9a6c9f',
  countryLabel: '#875a8d',
  cityLabel: '#2a2c31',
};

const DEM = {
  type: 'raster-dem',
  tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
  encoding: 'terrarium',
  tileSize: 256,
  maxzoom: 12,
  attribution: 'Terrain: Mapzen / AWS Open Data',
};

const HILLSHADE = {
  id: 'apple-hillshade',
  type: 'hillshade',
  source: 'apple-dem',
  paint: {
    'hillshade-exaggeration': ['interpolate', ['linear'], ['zoom'], 2, 0.45, 8, 0.35, 13, 0.2],
    'hillshade-shadow-color': 'rgba(70, 86, 60, 0.55)',
    'hillshade-highlight-color': 'rgba(255, 255, 255, 0.35)',
    'hillshade-accent-color': 'rgba(70, 86, 60, 0.25)',
    'hillshade-illumination-anchor': 'viewport',
  },
};

const halo = (w = 1.4) => ({ 'text-halo-color': 'rgba(255,255,255,0.92)', 'text-halo-width': w, 'text-halo-blur': 0.3 });

function restyleLayer(l) {
  const id = l.id;
  const p = { ...l.paint };
  const lay = { ...l.layout };
  const out = { ...l, paint: p, layout: lay };

  if (id === 'background') p['background-color'] = C.land;
  else if (id === 'natural_earth') p['raster-opacity'] = ['interpolate', ['linear'], ['zoom'], 0, 0.75, 4, 0.55, 7, 0.12];
  else if (id === 'park') {
    p['fill-color'] = C.park;
    p['fill-opacity'] = 0.8;
    delete p['fill-outline-color'];
  } else if (id === 'landcover_wood') {
    p['fill-color'] = C.wood;
    p['fill-opacity'] = ['interpolate', ['linear'], ['zoom'], 4, 0.55, 10, 0.75];
  } else if (id === 'landcover_grass') {
    p['fill-color'] = C.grass;
    p['fill-opacity'] = 0.6;
  } else if (id === 'landcover_sand') p['fill-color'] = C.sand;
  else if (id === 'landcover_ice') p['fill-color'] = C.ice;
  else if (id === 'landuse_residential') {
    p['fill-color'] = C.urban;
    p['fill-opacity'] = 0.8;
  } else if (id === 'water') p['fill-color'] = C.water;
  else if (id.startsWith('waterway') && l.type === 'line') p['line-color'] = C.water;
  else if (id === 'building' || id === 'building-3d') {
    if (l.type === 'fill') p['fill-color'] = C.building;
    if (l.type === 'fill-extrusion') p['fill-extrusion-color'] = C.building;
  } else if (l.type === 'line' && /^(road|bridge|tunnel)_/.test(id) && !/rail|path|one_way|area/.test(id)) {
    const casing = id.includes('casing');
    if (id.includes('motorway') && !id.includes('link')) {
      p['line-color'] = casing
        ? C.motorwayCasing
        : ['interpolate', ['linear'], ['zoom'], 5, C.motorwayLow, 9, '#c4cad4', 11, '#ffffff'];
      if (casing) p['line-opacity'] = ['interpolate', ['linear'], ['zoom'], 9, 0, 10, 1];
    } else {
      p['line-color'] = casing ? C.roadCasing : '#ffffff';
    }
  } else if (id === 'boundary_2') {
    p['line-color'] = C.country;
    p['line-opacity'] = 0.9;
  } else if (id === 'boundary_3') {
    p['line-color'] = C.state;
    delete p['line-dasharray'];
    out.minzoom = 3;
  } else if (id === 'label_state') {
    lay['text-font'] = ['Noto Sans Bold'];
    lay['text-transform'] = 'uppercase';
    lay['text-letter-spacing'] = 0.12;
    lay['text-size'] = ['interpolate', ['linear'], ['zoom'], 3, 10, 7, 14];
    out.minzoom = 3.5;
    Object.assign(p, { 'text-color': C.regionLabel }, halo(1.2));
  } else if (id.startsWith('label_country')) {
    lay['text-font'] = ['Noto Sans Bold'];
    lay['text-transform'] = 'uppercase';
    lay['text-letter-spacing'] = 0.1;
    Object.assign(p, { 'text-color': C.countryLabel }, halo(1.4));
  } else if (/^label_(city|town|village|other)/.test(id)) {
    Object.assign(p, { 'text-color': C.cityLabel }, halo(1.5));
  } else if (id.startsWith('water_name') || id === 'waterway_line_label') {
    Object.assign(p, { 'text-color': C.waterLabel }, halo(1));
  }
  return out;
}

/** Returns an Apple-like copy of an OpenFreeMap liberty style, with terrain. */
export function appleify(style) {
  const layers = style.layers.map(restyleLayer);
  // Relief goes just under the water so oceans/lakes stay clean.
  const waterIdx = layers.findIndex((l) => l.id === 'water');
  layers.splice(waterIdx < 0 ? 1 : waterIdx, 0, HILLSHADE);
  return { ...style, sources: { ...style.sources, 'apple-dem': DEM }, layers };
}
