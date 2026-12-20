import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Protocol } from 'pmtiles';
import './style.css';
import {
  offsetMinutes, formatOffset, formatDiff, timeString, dateString, zoneNames,
  dstInfo, prettyZone, offsetColor, isSupported,
} from './tz.js';
import { nightGeoJSON } from './terminator.js';

const BASE = import.meta.env.BASE_URL;
const abs = (p) => new URL(BASE + p, window.location.href).href;
const TILES_URL = 'pmtiles://' + abs('data/timezones.pmtiles');
const LABELS_URL = abs('data/tz-labels.json');
const GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

const BASEMAPS = {
  streets: { name: 'Streets', style: 'https://tiles.openfreemap.org/styles/liberty' },
  dark: { name: 'Dark', style: 'https://tiles.openfreemap.org/styles/dark' },
  satellite: {
    name: 'Satellite',
    style: {
      version: 8,
      glyphs: GLYPHS,
      sources: {
        imagery: {
          type: 'raster',
          tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
          tileSize: 256,
          maxzoom: 19,
          attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
        },
        places: {
          type: 'raster',
          tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}'],
          tileSize: 256,
          maxzoom: 19,
        },
      },
      layers: [
        { id: 'bg', type: 'background', paint: { 'background-color': '#0b1020' } },
        { id: 'imagery', type: 'raster', source: 'imagery' },
        { id: 'places', type: 'raster', source: 'places', paint: { 'raster-opacity': 0.9 } },
      ],
    },
  },
};

// A minimal style used if the basemap can't be reached (offline, blocked, …).
const FALLBACK_STYLE = {
  version: 8,
  glyphs: GLYPHS,
  sources: {},
  layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#0e1626' } }],
};

// ---------------------------------------------------------------- state
const state = {
  basemap: localStorage.getItem('tz.basemap') || 'streets',
  selected: null, // tzid
  selectedPoint: null, // [lng, lat] the user clicked
  hovered: null,
  highlightOffset: null, // minutes, from legend hover
  showNight: localStorage.getItem('tz.night') !== '0',
  showLabels: true,
  spinning: true,
  userTz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  userLocation: null,
  zones: [], // from tz-labels.json
  zoneById: new Map(),
  offsets: new Map(), // tzid -> minutes (current)
};

// ---------------------------------------------------------------- map
const protocol = new Protocol();
maplibregl.addProtocol('pmtiles', protocol.tile);

const map = new maplibregl.Map({
  container: 'map',
  style: FALLBACK_STYLE,
  center: [0, 20],
  zoom: window.innerWidth < 600 ? 0.6 : 1.6,
  hash: 'map',
  maxPitch: 75,
  attributionControl: { compact: true },
  canvasContextAttributes: { antialias: true },
});

map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
const geolocate = new maplibregl.GeolocateControl({
  positionOptions: { enableHighAccuracy: true },
  trackUserLocation: false,
  showAccuracyCircle: true,
  fitBoundsOptions: { maxZoom: 9 },
});
map.addControl(geolocate, 'top-right');
map.addControl(new maplibregl.GlobeControl(), 'top-right');
map.addControl(new maplibregl.ScaleControl({ unit: navigator.language === 'en-US' ? 'imperial' : 'metric' }), 'bottom-left');

// ---------------------------------------------------------------- data
const labelsPromise = fetch(LABELS_URL)
  .then((r) => r.json())
  .then((zones) => {
    state.zones = zones.filter((z) => isSupported(z.tzid));
    for (const z of state.zones) {
      z.pretty = prettyZone(z.tzid);
      state.zoneById.set(z.tzid, z);
    }
    refreshOffsets();
    return zones;
  });

function refreshOffsets() {
  const now = new Date();
  for (const z of state.zones) state.offsets.set(z.tzid, offsetMinutes(z.tzid, now));
}

// ------------------------------------------------------- style expressions
function colorExpression() {
  const expr = ['match', ['get', 'tzid']];
  for (const [tzid, off] of state.offsets) expr.push(tzid, offsetColor(off));
  expr.push('hsl(0, 0%, 55%)');
  return expr.length > 3 ? expr : 'hsl(0,0%,55%)';
}

function fillOpacityExpression() {
  const sat = state.basemap === 'satellite';
  const stops = sat ? [[0, 0.45], [6, 0.28], [12, 0.18]] : [[0, 0.62], [5, 0.45], [9, 0.3], [14, 0.22]];
  const hover = ['boolean', ['feature-state', 'hover'], false];
  let perStop = (v) => ['case', hover, Math.min(0.9, v * 1.45), v];
  if (state.highlightOffset != null) {
    const ids = [...state.offsets].filter(([, o]) => o === state.highlightOffset).map(([id]) => id);
    perStop = (v) => ['case', ['in', ['get', 'tzid'], ['literal', ids]], Math.min(0.85, v * 1.6), 0.06];
  }
  // Zoom must be the top-level input, so build the per-feature logic into each stop.
  return ['interpolate', ['linear'], ['zoom'], ...stops.flatMap(([z, v]) => [z, perStop(v)])];
}

function labelData() {
  const now = new Date();
  return {
    type: 'FeatureCollection',
    features: state.zones.map((z) => {
      const off = state.offsets.get(z.tzid);
      const time = timeString(z.tzid, now);
      return {
        type: 'Feature',
        properties: {
          tzid: z.tzid,
          ocean: z.pretty.ocean,
          label: z.pretty.ocean ? `${z.pretty.city}\n${time}` : `${z.pretty.city}\n${time} · ${formatOffset(off, { short: true })}`,
          rank: -z.area,
        },
        geometry: { type: 'Point', coordinates: [z.lon, z.lat] },
      };
    }),
  };
}

const EMPTY = { type: 'FeatureCollection', features: [] };

function overlaySources() {
  return {
    tz: {
      type: 'vector',
      url: TILES_URL,
      promoteId: { timezones: 'tzid' },
      attribution: '<a href="https://github.com/evansiroky/timezone-boundary-builder">Time zone boundaries © Evan Siroky / OpenStreetMap contributors (ODbL)</a>',
    },
    'tz-labels': { type: 'geojson', data: state.zones.length ? labelData() : EMPTY },
    night: { type: 'geojson', data: nightGeoJSON().geojson },
    'selected-point': { type: 'geojson', data: EMPTY },
  };
}

function overlayLayers() {
  const sat = state.basemap === 'satellite';
  const dark = state.basemap === 'dark' || sat;
  const lineColor = dark ? 'rgba(255,255,255,0.85)' : 'rgba(30,35,60,0.85)';
  const casing = dark ? 'rgba(0,0,0,0.6)' : 'rgba(255,255,255,0.7)';
  const sel = state.selected || '';
  const nightVis = state.showNight ? 'visible' : 'none';
  const labelVis = state.showLabels ? 'visible' : 'none';
  const font = ['Noto Sans Bold'];

  const below = [
    {
      id: 'tz-fill',
      type: 'fill',
      source: 'tz',
      'source-layer': 'timezones',
      paint: { 'fill-color': colorExpression(), 'fill-opacity': fillOpacityExpression(), 'fill-antialias': false },
    },
  ];
  const above = [
    {
      id: 'night',
      type: 'fill',
      source: 'night',
      layout: { visibility: nightVis },
      paint: { 'fill-color': '#000a24', 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 0, 0.16, 8, 0.1] },
    },
    {
      id: 'tz-line-casing',
      type: 'line',
      source: 'tz',
      'source-layer': 'timezones',
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': casing,
        'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 0, 1.2, 8, 3, 16, 6],
        'line-blur': 0.5,
      },
    },
    {
      id: 'tz-line',
      type: 'line',
      source: 'tz',
      'source-layer': 'timezones',
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': lineColor,
        'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 0, 0.4, 8, 1.3, 16, 2.6],
      },
    },
    {
      id: 'tz-user',
      type: 'line',
      source: 'tz',
      'source-layer': 'timezones',
      filter: ['==', ['get', 'tzid'], state.userTz],
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': '#3ee6c1',
        'line-width': ['interpolate', ['linear'], ['zoom'], 0, 1.2, 10, 3],
        'line-dasharray': [2, 1.5],
      },
    },
    {
      id: 'tz-selected-glow',
      type: 'line',
      source: 'tz',
      'source-layer': 'timezones',
      filter: ['==', ['get', 'tzid'], sel],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': '#ffd84d', 'line-width': ['interpolate', ['linear'], ['zoom'], 0, 5, 10, 12], 'line-blur': 6, 'line-opacity': 0.6 },
    },
    {
      id: 'tz-selected',
      type: 'line',
      source: 'tz',
      'source-layer': 'timezones',
      filter: ['==', ['get', 'tzid'], sel],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': '#ffd84d', 'line-width': ['interpolate', ['linear'], ['zoom'], 0, 1.6, 10, 3.5] },
    },
    {
      id: 'selected-point',
      type: 'circle',
      source: 'selected-point',
      paint: {
        'circle-radius': 5,
        'circle-color': '#ffd84d',
        'circle-stroke-color': '#1a1a1a',
        'circle-stroke-width': 2,
      },
    },
    {
      id: 'tz-labels',
      type: 'symbol',
      source: 'tz-labels',
      layout: {
        visibility: labelVis,
        'text-field': ['get', 'label'],
        'text-font': font,
        'text-size': ['interpolate', ['linear'], ['zoom'], 1, 11, 6, ['case', ['get', 'ocean'], 11, 14]],
        'text-line-height': 1.15,
        'symbol-sort-key': ['get', 'rank'],
        'text-padding': 6,
        'text-max-width': 12,
      },
      paint: {
        'text-color': dark ? '#ffffff' : '#141a2e',
        'text-halo-color': dark ? 'rgba(0,0,0,0.85)' : 'rgba(255,255,255,0.9)',
        'text-halo-width': 1.6,
        'text-opacity': ['case', ['get', 'ocean'], 0.7, 1],
      },
    },
  ];
  return { below, above };
}

function currentProjection() {
  try {
    return map.getProjection()?.type === 'mercator' ? 'mercator' : 'globe';
  } catch {
    return 'globe';
  }
}

/** Merge our overlay into any basemap style. */
function withOverlay(style) {
  const { below, above } = overlayLayers();
  const layers = (style.layers || []).filter((l) => !l.id.startsWith('tz-') && l.id !== 'night' && l.id !== 'selected-point');
  // Put fills under the basemap's labels so streets/places stay readable.
  let firstSymbol = layers.findIndex((l) => l.type === 'symbol');
  if (firstSymbol < 0) firstSymbol = layers.length;
  layers.splice(firstSymbol, 0, ...below);
  layers.push(...above);
  return {
    ...style,
    glyphs: style.glyphs || GLYPHS,
    projection: { type: currentProjection() },
    sky: {
      'sky-color': '#0a1330',
      'horizon-color': '#3a6fd8',
      'fog-color': '#ffffff',
      'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 1, 7, 0],
    },
    sources: { ...style.sources, ...overlaySources() },
    layers,
  };
}

let styleFailed = false;
function applyBasemap(key) {
  state.basemap = BASEMAPS[key] ? key : 'streets';
  localStorage.setItem('tz.basemap', state.basemap);
  styleFailed = false;
  document.querySelectorAll('[data-basemap]').forEach((b) => b.classList.toggle('active', b.dataset.basemap === state.basemap));
  map.setStyle(BASEMAPS[state.basemap].style, {
    diff: false,
    transformStyle: (_prev, next) => withOverlay(next),
  });
}

map.on('error', (e) => {
  // If the remote basemap style can't load, keep the time-zone map usable.
  const msg = String(e?.error?.message || '');
  if (!styleFailed && !map.style?._loaded && /style|Failed to fetch|NetworkError|Load failed/i.test(msg)) {
    styleFailed = true;
    console.warn('Basemap unavailable, using fallback', msg);
    // Defer: MapLibre is still unwinding the failed style load at this point.
    setTimeout(() => map.setStyle(withOverlay(FALLBACK_STYLE), { diff: false }), 0);
  }
});

function refreshPaint() {
  if (!map.getLayer('tz-fill')) return;
  map.setPaintProperty('tz-fill', 'fill-color', colorExpression());
  map.setPaintProperty('tz-fill', 'fill-opacity', fillOpacityExpression());
}

function refreshLabels() {
  map.getSource('tz-labels')?.setData(labelData());
}

function refreshNight() {
  map.getSource('night')?.setData(nightGeoJSON().geojson);
}

// ------------------------------------------------------- interaction
const tooltip = document.getElementById('tooltip');

function setHover(tzid) {
  if (state.hovered === tzid) return;
  if (state.hovered) map.setFeatureState({ source: 'tz', sourceLayer: 'timezones', id: state.hovered }, { hover: false });
  state.hovered = tzid;
  if (tzid) map.setFeatureState({ source: 'tz', sourceLayer: 'timezones', id: tzid }, { hover: true });
}

map.on('mousemove', 'tz-fill', (e) => {
  const f = e.features?.[0];
  if (!f) return;
  const tzid = f.properties.tzid;
  setHover(tzid);
  map.getCanvas().style.cursor = 'pointer';
  const p = prettyZone(tzid);
  const off = offsetMinutes(tzid);
  tooltip.innerHTML = `<b>${p.city}</b> <span class="muted">${formatOffset(off)}</span><br><span class="tt-time">${timeString(tzid, new Date(), true)}</span> <span class="muted">${p.ocean ? '' : tzid}</span>`;
  tooltip.style.transform = `translate(${e.point.x + 16}px, ${e.point.y + 16}px)`;
  tooltip.hidden = false;
});
map.on('mouseleave', 'tz-fill', () => {
  setHover(null);
  map.getCanvas().style.cursor = '';
  tooltip.hidden = true;
});

map.on('click', (e) => {
  const f = map.queryRenderedFeatures(e.point, { layers: ['tz-fill'] })[0];
  if (!f) return;
  select(f.properties.tzid, [e.lngLat.lng, e.lngLat.lat]);
});

function select(tzid, point = null, { fly = false } = {}) {
  state.selected = tzid;
  state.selectedPoint = point;
  for (const id of ['tz-selected', 'tz-selected-glow']) {
    if (map.getLayer(id)) map.setFilter(id, ['==', ['get', 'tzid'], tzid || '']);
  }
  map.getSource('selected-point')?.setData(
    point ? { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: point } } : EMPTY,
  );
  if (fly && tzid) {
    const z = state.zoneById.get(tzid);
    if (z) {
      stopSpin();
      map.fitBounds([[z.bbox[0], z.bbox[1]], [z.bbox[2], z.bbox[3]]], {
        padding: { top: 80, bottom: 120, left: 40, right: window.innerWidth > 800 ? 380 : 40 },
        maxZoom: 9,
        duration: 2200,
      });
    }
  }
  renderPanel();
}

// ------------------------------------------------------- info panel
const panel = document.getElementById('panel');

function renderPanel() {
  const tzid = state.selected || state.userTz;
  const isUser = tzid === state.userTz;
  const now = new Date();
  const p = prettyZone(tzid);
  const off = offsetMinutes(tzid, now);
  const mine = offsetMinutes(state.userTz, now);
  const names = zoneNames(tzid, now);
  const dst = dstInfo(tzid, now);

  let dstLine = 'Does not observe daylight saving time';
  if (dst.observes) {
    dstLine = dst.inDst ? 'Currently on <b>daylight saving</b> time' : 'Currently on <b>standard</b> time';
  }
  let nextLine = '';
  if (dst.next) {
    const d = dst.next;
    const when = new Intl.DateTimeFormat(undefined, {
      timeZone: tzid, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
    }).format(d.at);
    const verb = d.delta > 0 ? 'spring forward' : 'fall back';
    const amt = Math.abs(d.delta) % 60 ? `${Math.abs(d.delta)} min` : `${Math.abs(d.delta) / 60} h`;
    nextLine = `<div class="row"><span>Next change</span><span>Clocks ${verb} ${amt} on ${when} → ${formatOffset(d.after)}</span></div>`;
  }

  const coord = state.selectedPoint
    ? `<div class="row"><span>Clicked at</span><span class="mono">${state.selectedPoint[1].toFixed(5)}, ${state.selectedPoint[0].toFixed(5)}</span></div>`
    : '';

  panel.innerHTML = `
    <div class="panel-head">
      <div>
        <div class="eyebrow">${isUser ? '📍 Your time zone' : p.region || 'Time zone'}</div>
        <h2>${p.city}</h2>
        <div class="muted mono small">${tzid}</div>
      </div>
      ${state.selected ? '<button class="icon-btn" id="panel-close" title="Back to my zone">✕</button>' : ''}
    </div>
    <div class="clock" id="panel-clock">${timeString(tzid, now, true)}</div>
    <div class="muted date">${dateString(tzid, now)}</div>
    <div class="chip-row">
      <span class="chip" style="--c:${offsetColor(off)}">${formatOffset(off)}</span>
      ${names.short && !/^GMT/.test(names.short) ? `<span class="chip ghost">${names.short}</span>` : ''}
      ${!isUser ? `<span class="chip ghost">${formatDiff(off - mine)}</span>` : ''}
      <button class="more-btn" id="panel-more">${panel.classList.contains('expanded') ? 'Less' : 'More'}</button>
    </div>
    <div class="rows">
      ${names.long ? `<div class="row"><span>Name</span><span>${names.long}</span></div>` : ''}
      <div class="row"><span>DST</span><span>${dstLine}</span></div>
      ${dst.observes ? `<div class="row"><span>Standard offset</span><span>${formatOffset(dst.standard)}</span></div>` : ''}
      ${nextLine}
      ${coord}
    </div>
    <div class="btn-row">
      <button class="btn" id="panel-zoom">Zoom to zone</button>
      ${!isUser ? '<button class="btn ghost" id="panel-mine">My zone</button>' : ''}
    </div>
  `;
  panel.querySelector('#panel-more')?.addEventListener('click', () => {
    panel.classList.toggle('expanded');
    renderPanel();
  });
  panel.querySelector('#panel-close')?.addEventListener('click', () => select(null));
  panel.querySelector('#panel-mine')?.addEventListener('click', () => select(null));
  panel.querySelector('#panel-zoom')?.addEventListener('click', () => select(tzid, state.selectedPoint, { fly: true }));
}

// ------------------------------------------------------- legend
const legend = document.getElementById('legend');
function renderLegend() {
  const offs = [...new Set([...state.offsets.values()].filter((o) => o != null))].sort((a, b) => a - b);
  const mine = offsetMinutes(state.userTz);
  legend.innerHTML = offs
    .map(
      (o) =>
        `<button class="swatch${o === mine ? ' mine' : ''}" data-off="${o}" style="--c:${offsetColor(o)}" title="${formatOffset(o)}">${formatOffset(o, { short: true })}</button>`,
    )
    .join('');
}
legend.addEventListener('mouseover', (e) => {
  const b = e.target.closest('.swatch');
  if (!b) return;
  state.highlightOffset = Number(b.dataset.off);
  refreshPaint();
});
legend.addEventListener('mouseleave', () => {
  state.highlightOffset = null;
  refreshPaint();
});
legend.addEventListener('click', (e) => {
  const b = e.target.closest('.swatch');
  if (!b) return;
  const o = Number(b.dataset.off);
  state.highlightOffset = state.highlightOffset === o && e.pointerType !== 'mouse' ? null : o;
  refreshPaint();
});

// ------------------------------------------------------- search
const searchInput = document.getElementById('search');
const results = document.getElementById('results');
let activeIdx = -1;

function searchZones(q) {
  q = q.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!q) return [];
  const now = new Date();
  const offQ = /^(?:utc|gmt)?\s*([+-−])\s*(\d{1,2})(?::?(\d{2}))?$/.exec(q);
  const scored = [];
  for (const z of state.zones) {
    const names = zoneNames(z.tzid, now);
    const hay = `${z.tzid.replace(/_/g, ' ')} ${names.long || ''} ${names.short || ''}`.toLowerCase();
    let score = -1;
    const city = z.pretty.city.toLowerCase();
    if (city === q) score = 100;
    else if (city.startsWith(q)) score = 80;
    else if ((names.short || '').toLowerCase() === q) score = 70;
    else if (hay.includes(q)) score = 40;
    if (offQ) {
      const sign = offQ[1] === '+' ? 1 : -1;
      const want = sign * (Number(offQ[2]) * 60 + Number(offQ[3] || 0));
      if (state.offsets.get(z.tzid) === want) score = 50;
    }
    if (score >= 0) scored.push({ z, score: score + Math.min(z.area * 100, 10) });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, 12).map((s) => s.z);
}

function renderResults(list) {
  activeIdx = list.length ? 0 : -1;
  results.hidden = !list.length;
  const now = new Date();
  results.innerHTML = list
    .map(
      (z, i) => `<li data-tz="${z.tzid}" class="${i === 0 ? 'active' : ''}">
        <span class="dot" style="--c:${offsetColor(state.offsets.get(z.tzid))}"></span>
        <span class="r-main"><b>${z.pretty.city}</b><span class="muted small">${z.pretty.ocean ? z.pretty.region : z.tzid}</span></span>
        <span class="r-time">${timeString(z.tzid, now)}<span class="muted small">${formatOffset(state.offsets.get(z.tzid), { short: true })}</span></span>
      </li>`,
    )
    .join('');
}

searchInput.addEventListener('input', () => renderResults(searchZones(searchInput.value)));
searchInput.addEventListener('keydown', (e) => {
  const items = [...results.querySelectorAll('li')];
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (!items.length) return;
    activeIdx = (activeIdx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items.forEach((li, i) => li.classList.toggle('active', i === activeIdx));
  } else if (e.key === 'Enter' && items[activeIdx]) {
    choose(items[activeIdx].dataset.tz);
  } else if (e.key === 'Escape') {
    results.hidden = true;
    searchInput.blur();
  }
});
results.addEventListener('mousedown', (e) => {
  const li = e.target.closest('li');
  if (li) {
    e.preventDefault();
    choose(li.dataset.tz);
  }
});
searchInput.addEventListener('blur', () => setTimeout(() => (results.hidden = true), 100));
searchInput.addEventListener('focus', () => searchInput.value && renderResults(searchZones(searchInput.value)));
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement !== searchInput) {
    e.preventDefault();
    searchInput.focus();
  }
});

function choose(tzid) {
  const z = state.zoneById.get(tzid);
  searchInput.value = '';
  results.hidden = true;
  searchInput.blur();
  select(tzid, z ? [z.lon, z.lat] : null, { fly: true });
}

// ------------------------------------------------------- toolbar
document.querySelectorAll('[data-basemap]').forEach((b) =>
  b.addEventListener('click', () => b.dataset.basemap !== state.basemap && applyBasemap(b.dataset.basemap)),
);

const nightBtn = document.getElementById('toggle-night');
const labelsBtn = document.getElementById('toggle-labels');
const spinBtn = document.getElementById('toggle-spin');
const locateBtn = document.getElementById('locate');

function syncToggles() {
  nightBtn.classList.toggle('active', state.showNight);
  labelsBtn.classList.toggle('active', state.showLabels);
  spinBtn.classList.toggle('active', state.spinning);
}
nightBtn.addEventListener('click', () => {
  state.showNight = !state.showNight;
  localStorage.setItem('tz.night', state.showNight ? '1' : '0');
  map.getLayer('night') && map.setLayoutProperty('night', 'visibility', state.showNight ? 'visible' : 'none');
  syncToggles();
});
labelsBtn.addEventListener('click', () => {
  state.showLabels = !state.showLabels;
  map.getLayer('tz-labels') && map.setLayoutProperty('tz-labels', 'visibility', state.showLabels ? 'visible' : 'none');
  syncToggles();
});
spinBtn.addEventListener('click', () => {
  state.spinning ? stopSpin() : startSpin();
});
locateBtn.addEventListener('click', () => {
  stopSpin();
  geolocate.trigger();
});

geolocate.on('geolocate', (pos) => {
  const lngLat = [pos.coords.longitude, pos.coords.latitude];
  state.userLocation = lngLat;
  // Figure out which zone polygon you're physically standing in once tiles render.
  map.once('idle', () => {
    const pt = map.project(lngLat);
    const f = map.queryRenderedFeatures(pt, { layers: ['tz-fill'] })[0];
    if (f) select(f.properties.tzid, lngLat);
  });
});

// ------------------------------------------------------- globe spin
let spinTimer = null;
function spinStep() {
  if (!state.spinning) return;
  if (map.getZoom() > 4 || map.isMoving()) return;
  const c = map.getCenter();
  c.lng -= 360 / 120; // one revolution every ~2 minutes
  map.easeTo({ center: c, duration: 1000, easing: (n) => n });
}
function startSpin() {
  state.spinning = true;
  syncToggles();
  if (!spinTimer) spinTimer = setInterval(spinStep, 1000);
  spinStep();
}
function stopSpin() {
  state.spinning = false;
  syncToggles();
  clearInterval(spinTimer);
  spinTimer = null;
  map.stop();
}
for (const ev of ['mousedown', 'touchstart', 'wheel', 'dragstart']) {
  map.on(ev, (e) => e.originalEvent && state.spinning && stopSpin());
}

// ------------------------------------------------------- clocks
const utcClock = document.getElementById('utc-clock');
let lastMinute = -1;
function tick() {
  const now = new Date();
  utcClock.textContent = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(now);
  const clock = document.getElementById('panel-clock');
  if (clock) clock.textContent = timeString(state.selected || state.userTz, now, true);
  if (now.getMinutes() !== lastMinute) {
    const first = lastMinute === -1;
    lastMinute = now.getMinutes();
    if (!first) {
      refreshOffsets();
      refreshPaint();
      refreshLabels();
      refreshNight();
      renderLegend();
    }
  }
}

// ------------------------------------------------------- boot
const urlTz = new URLSearchParams(location.search).get('tz');
if (map.getZoom() > 3) state.spinning = false; // opened at a deep link: don't spin
syncToggles();

labelsPromise.then(() => {
  renderLegend();
  applyBasemap(state.basemap);
  renderPanel();
  map.once('style.load', () => {
    if (urlTz && state.zoneById.has(urlTz)) choose(urlTz);
    if (state.spinning) startSpin();
  });
  tick();
  setInterval(tick, 1000);
});

// Re-apply selection/hover after basemap switches rebuild the style.
map.on('style.load', () => {
  // Keep the attribution collapsed to its (i) button on small screens.
  if (window.innerWidth < 800) {
    document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
  }
  state.hovered = null;
  select(state.selected, state.selectedPoint);
});

// Expose for debugging in the console.
window.tzmap = { map, state, select };
