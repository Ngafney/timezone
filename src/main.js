import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Protocol } from 'pmtiles';
import './style.css';
import {
  offsetMinutes, formatOffset, formatDiff, timeString, dateString, zoneNames,
  dstInfo, prettyZone, offsetColor, isSupported, use12h,
} from './tz.js';
import { nightGeoJSON } from './terminator.js';
import { appleify, DEM } from './apple-style.js';

const BASE = import.meta.env.BASE_URL;
const abs = (p) => new URL(BASE + p, window.location.href).href;
const TILES_URL = 'pmtiles://' + abs('data/timezones.pmtiles');
const LABELS_URL = abs('data/tz-labels.json');
const GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

const mqMobile = window.matchMedia('(max-width: 700px)');
const mqHover = window.matchMedia('(hover: hover) and (pointer: fine)');
const isMobile = () => mqMobile.matches;

const BASEMAPS = {
  streets: { style: 'https://tiles.openfreemap.org/styles/liberty', theme: 'light' },
  dark: { style: 'https://tiles.openfreemap.org/styles/dark', theme: 'dark' },
  satellite: {
    theme: 'dark',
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

// Used if the basemap can't be reached (offline, blocked, …) so the zones still work.
const fallbackStyle = () => ({
  version: 8,
  glyphs: GLYPHS,
  sources: {},
  layers: [{ id: 'bg', type: 'background', paint: { 'background-color': isDarkMap() ? '#1b1d22' : '#f8f4f0' } }],
});

// ---------------------------------------------------------------- state
const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
const state = {
  basemap: localStorage.getItem('tz.basemap2') || (prefersDark ? 'dark' : 'streets'),
  selected: null,
  selectedPoint: null,
  hovered: null,
  highlightOffset: null,
  showNight: localStorage.getItem('tz.night') !== '0',
  showLabels: localStorage.getItem('tz.labels') !== '0',
  spinning: false,
  userTz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  zones: [],
  zoneById: new Map(),
  offsets: new Map(),
};

const $ = (id) => document.getElementById(id);
const isDarkMap = () => BASEMAPS[state.basemap].theme === 'dark';
const setTheme = () => (document.documentElement.dataset.theme = isDarkMap() ? 'dark' : 'light');
setTheme();

// ---------------------------------------------------------------- map
maplibregl.addProtocol('pmtiles', new Protocol().tile);

const openedWithView = /(^|[#&])map=/.test(location.hash);
const map = new maplibregl.Map({
  container: 'map',
  style: fallbackStyle(),
  // Start over the US; replaced below by the user's location or own time zone.
  center: [-96, 38.5],
  zoom: isMobile() ? 2.4 : 3.4,
  hash: 'map',
  maxPitch: 70,
  attributionControl: { compact: true },
  pixelRatio: Math.min(window.devicePixelRatio || 1, 2), // cap for phone GPUs
  fadeDuration: 150,
});

const geolocate = new maplibregl.GeolocateControl({
  positionOptions: { enableHighAccuracy: true, timeout: 15000 },
  trackUserLocation: false,
  showAccuracyCircle: true,
  fitBoundsOptions: { maxZoom: 10 },
});
map.addControl(geolocate, 'top-right'); // hidden; driven by our own button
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
  });

function refreshOffsets() {
  const now = new Date();
  for (const z of state.zones) state.offsets.set(z.tzid, offsetMinutes(z.tzid, now));
}

// ------------------------------------------------------- style expressions
function colorExpression() {
  const expr = ['match', ['get', 'tzid']];
  for (const [tzid, off] of state.offsets) expr.push(tzid, offsetColor(off));
  expr.push('#c7c7cc');
  return expr.length > 3 ? expr : '#c7c7cc';
}

function fillOpacityExpression() {
  const stops = {
    streets: [[0, 0.26], [4, 0.2], [7, 0.13], [11, 0.08], [14, 0.05]],
    // Kept lower on the dark map so the background stays dark and white text pops.
    dark: [[0, 0.5], [4, 0.4], [8, 0.3], [13, 0.22]],
    satellite: [[0, 0.6], [6, 0.42], [12, 0.28]],
  }[state.basemap];
  const hover = ['boolean', ['feature-state', 'hover'], false];
  // Open-ocean (nautical) zones are only a pale wash, so the land zones carry the colour.
  const ocean = ['==', ['slice', ['get', 'tzid'], 0, 4], 'Etc/'];
  let perStop = (v) => ['case', hover, Math.min(0.9, v + 0.15), ocean, v * 0.5, v];
  if (state.highlightOffset != null) {
    const ids = [...state.offsets].filter(([, o]) => o === state.highlightOffset).map(([id]) => id);
    perStop = (v) => ['case', ['in', ['get', 'tzid'], ['literal', ids]], Math.min(0.92, v + 0.2), 0.05];
  }
  // Zoom has to be the top-level input, so per-feature logic goes into each stop.
  return ['interpolate', ['linear'], ['zoom'], ...stops.flatMap(([z, v]) => [z, perStop(v)])];
}

function labelData() {
  const now = new Date();
  return {
    type: 'FeatureCollection',
    features: state.zones.map((z) => ({
      type: 'Feature',
      properties: {
        city: z.pretty.city,
        time: timeString(z.tzid, now),
        off: z.pretty.ocean ? '' : '  ' + formatOffset(state.offsets.get(z.tzid), { short: true }),
        ocean: z.pretty.ocean,
        rank: -z.area,
      },
      geometry: { type: 'Point', coordinates: [z.lon, z.lat] },
    })),
  };
}

const EMPTY = { type: 'FeatureCollection', features: [] };

function overlaySources() {
  return {
    tz: {
      type: 'vector',
      url: TILES_URL,
      promoteId: { timezones: 'tzid' },
      attribution: '<a href="https://github.com/evansiroky/timezone-boundary-builder">Time zones © timezone-boundary-builder / OSM (ODbL)</a>',
    },
    'tz-labels': { type: 'geojson', data: state.zones.length ? labelData() : EMPTY },
    night: { type: 'geojson', data: nightGeoJSON().geojson },
    'selected-point': { type: 'geojson', data: EMPTY },
  };
}

function overlayLayers() {
  const dark = isDarkMap();
  const line = dark ? 'rgba(255,255,255,0.7)' : 'rgba(40,44,56,0.55)';
  const casing = dark ? 'rgba(0,0,0,0.35)' : 'rgba(255,255,255,0.6)';
  const accent = dark ? '#0a84ff' : '#0a7aff';
  const sel = state.selected || '';
  const tzLine = { type: 'line', source: 'tz', 'source-layer': 'timezones' };

  const below = [
    {
      id: 'tz-fill',
      type: 'fill',
      source: 'tz',
      'source-layer': 'timezones',
      paint: { 'fill-color': colorExpression(), 'fill-opacity': fillOpacityExpression(), 'fill-antialias': false },
    },
  ];
  // Terrain shading drawn over the colours, so mountains read through the tint.
  if (state.basemap !== 'satellite') {
    below.push({
      id: 'tz-relief',
      type: 'hillshade',
      source: 'dem',
      paint: dark
        ? {
            'hillshade-exaggeration': ['interpolate', ['linear'], ['zoom'], 2, 0.6, 8, 0.5, 13, 0.35],
            'hillshade-shadow-color': 'rgba(0, 0, 0, 0.75)',
            'hillshade-highlight-color': 'rgba(255, 255, 255, 0.14)',
            'hillshade-accent-color': 'rgba(0, 0, 0, 0.35)',
            'hillshade-illumination-anchor': 'viewport',
          }
        : {
            'hillshade-exaggeration': ['interpolate', ['linear'], ['zoom'], 2, 0.65, 8, 0.5, 13, 0.32],
            'hillshade-shadow-color': 'rgba(55, 66, 48, 0.7)',
            'hillshade-highlight-color': 'rgba(255, 255, 255, 0.45)',
            'hillshade-accent-color': 'rgba(55, 66, 48, 0.3)',
            'hillshade-illumination-anchor': 'viewport',
          },
    });
  }
  const above = [
    {
      id: 'night',
      type: 'fill',
      source: 'night',
      layout: { visibility: state.showNight ? 'visible' : 'none' },
      // Four stacked twilight bands; kept faint so night shades the colours without greying them.
      paint: { 'fill-color': '#0b1030', 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 0, 0.022, 8, 0.014] },
    },
    {
      ...tzLine,
      id: 'tz-line-casing',
      layout: { 'line-join': 'round' },
      paint: { 'line-color': casing, 'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 0, 1, 8, 2.6, 16, 5] },
    },
    {
      ...tzLine,
      id: 'tz-line',
      layout: { 'line-join': 'round' },
      paint: { 'line-color': line, 'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 0, 0.4, 8, 1.1, 16, 2.2] },
    },
    {
      ...tzLine,
      id: 'tz-user',
      filter: ['==', ['get', 'tzid'], state.userTz],
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': dark ? '#ffffff' : '#1d1d1f',
        'line-width': ['interpolate', ['linear'], ['zoom'], 0, 1, 10, 2.4],
        'line-dasharray': [2, 2],
        'line-opacity': 0.8,
      },
    },
    {
      ...tzLine,
      id: 'tz-selected-casing',
      filter: ['==', ['get', 'tzid'], sel],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 0, 3.5, 10, 7] },
    },
    {
      ...tzLine,
      id: 'tz-selected',
      filter: ['==', ['get', 'tzid'], sel],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': accent, 'line-width': ['interpolate', ['linear'], ['zoom'], 0, 1.8, 10, 4] },
    },
    {
      id: 'selected-point',
      type: 'circle',
      source: 'selected-point',
      paint: { 'circle-radius': 6, 'circle-color': accent, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2.5 },
    },
    {
      id: 'tz-labels',
      type: 'symbol',
      source: 'tz-labels',
      layout: {
        visibility: state.showLabels ? 'visible' : 'none',
        'text-field': [
          'format',
          ['get', 'city'], { 'text-font': ['literal', ['Noto Sans Bold']] },
          '\n', {},
          ['get', 'time'], { 'text-font': ['literal', ['Noto Sans Regular']], 'font-scale': 0.92 },
          ['get', 'off'], { 'text-font': ['literal', ['Noto Sans Regular']], 'font-scale': 0.82 },
        ],
        'text-font': ['Noto Sans Regular'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 0, isMobile() ? 10.5 : 11.5, 6, isMobile() ? 13 : 14],
        'text-line-height': 1.2,
        'symbol-sort-key': ['get', 'rank'],
        'text-padding': isMobile() ? 10 : 6,
        'text-max-width': 12,
      },
      paint: {
        // Ink over a soft glow: no hard white "sticker" outline on the colour.
        'text-color': dark ? '#ffffff' : '#111318',
        'text-halo-color': dark ? 'rgba(0,0,0,0.92)' : 'rgba(255,255,255,0.96)',
        'text-halo-width': 2,
        'text-halo-blur': 0.25,
        'text-opacity': ['case', ['get', 'ocean'], 0.55, 1],
      },
    },
  ];
  return { below, above };
}

const OVERLAY_IDS = new Set(['night', 'selected-point']);
function withOverlay(style) {
  const { below, above } = overlayLayers();
  const dark = isDarkMap();
  const apple = state.basemap === 'streets' && style.layers?.some((l) => l.id === 'water');
  if (apple) style = appleify(style);
  const layers = (style.layers || [])
    .filter((l) => !l.id.startsWith('tz-') && !OVERLAY_IDS.has(l.id))
    .map((l) => {
      // The basemap's own labels were styled for a plain background. Over our
      // coloured fills they need a solid outline (and, on the dark map, brighter text).
      if (apple || l.type !== 'symbol' || !l.layout?.['text-field']) return l; // apple style sets its own
      const paint = {
        ...l.paint,
        'text-halo-color': dark ? 'rgba(0,0,0,0.9)' : 'rgba(255,255,255,0.95)',
        'text-halo-width': 1.6,
        'text-halo-blur': 0.25,
      };
      if (dark) paint['text-color'] = '#e4e7ee';
      return { ...l, paint };
    });
  // Colours + relief go just under the water, so oceans stay clean and roads,
  // borders and labels stay crisp on top.
  let at = layers.findIndex((l) => l.id === 'water');
  if (at < 0) at = layers.findIndex((l) => l.type === 'symbol');
  if (at < 0) at = layers.length;
  layers.splice(at, 0, ...below);
  layers.push(...above);
  return {
    ...style,
    glyphs: style.glyphs || GLYPHS,
    projection: { type: state.projection || 'globe' },
    sky: {
      'sky-color': isDarkMap() ? '#05070d' : '#cfe3ff',
      'horizon-color': isDarkMap() ? '#1d3a6e' : '#ffffff',
      'fog-color': '#ffffff',
      'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 1, 7, 0],
    },
    sources: { ...style.sources, dem: DEM, ...overlaySources() },
    layers,
  };
}

let styleFailed = false;
function applyBasemap(key) {
  state.basemap = BASEMAPS[key] ? key : 'streets';
  localStorage.setItem('tz.basemap2', state.basemap);
  setTheme();
  styleFailed = false;
  document.querySelectorAll('[data-basemap]').forEach((b) => b.classList.toggle('active', b.dataset.basemap === state.basemap));
  map.setStyle(BASEMAPS[state.basemap].style, { diff: false, transformStyle: (_prev, next) => withOverlay(next) });
}

map.on('error', (e) => {
  const msg = String(e?.error?.message || '');
  if (!styleFailed && !map.style?._loaded && /style|Failed to fetch|NetworkError|Load failed/i.test(msg)) {
    styleFailed = true;
    console.warn('Basemap unavailable, using fallback', msg);
    setTimeout(() => map.setStyle(withOverlay(fallbackStyle()), { diff: false }), 0);
  }
});

const refreshPaint = () => {
  if (!map.getLayer('tz-fill')) return;
  map.setPaintProperty('tz-fill', 'fill-color', colorExpression());
  map.setPaintProperty('tz-fill', 'fill-opacity', fillOpacityExpression());
};
const refreshLabels = () => map.getSource('tz-labels')?.setData(labelData());
const refreshNight = () => map.getSource('night')?.setData(nightGeoJSON().geojson);

// ------------------------------------------------------- hover (mouse only)
const tooltip = $('tooltip');
function setHover(tzid) {
  if (state.hovered === tzid) return;
  if (state.hovered) map.setFeatureState({ source: 'tz', sourceLayer: 'timezones', id: state.hovered }, { hover: false });
  state.hovered = tzid;
  if (tzid) map.setFeatureState({ source: 'tz', sourceLayer: 'timezones', id: tzid }, { hover: true });
}
map.on('mousemove', 'tz-fill', (e) => {
  if (!mqHover.matches) return;
  const f = e.features?.[0];
  if (!f) return;
  const tzid = f.properties.tzid;
  setHover(tzid);
  map.getCanvas().style.cursor = 'pointer';
  const p = prettyZone(tzid);
  tooltip.innerHTML = `<b>${p.city}</b> <span class="muted">${formatOffset(offsetMinutes(tzid))}</span><br><span class="tt-time">${timeString(tzid, new Date(), true)}</span>`;
  tooltip.style.transform = `translate(${e.point.x + 14}px, ${e.point.y + 14}px)`;
  tooltip.hidden = false;
});
map.on('mouseleave', 'tz-fill', () => {
  setHover(null);
  map.getCanvas().style.cursor = '';
  tooltip.hidden = true;
});

map.on('click', (e) => {
  closeLayers();
  const f = map.queryRenderedFeatures(e.point, { layers: ['tz-fill'] })[0];
  if (f) select(f.properties.tzid, [e.lngLat.lng, e.lngLat.lat]);
});

function sheetPadding() {
  if (isMobile()) {
    const sheetH = $('sheet').getBoundingClientRect().height;
    return { top: 120, bottom: sheetH + 30, left: 30, right: 30 };
  }
  return { top: 80, bottom: 60, left: 420, right: 80 };
}

function select(tzid, point = null, { fly = false } = {}) {
  state.selected = tzid;
  state.selectedPoint = point;
  for (const id of ['tz-selected', 'tz-selected-casing']) {
    if (map.getLayer(id)) map.setFilter(id, ['==', ['get', 'tzid'], tzid || '']);
  }
  map.getSource('selected-point')?.setData(
    point ? { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: point } } : EMPTY,
  );
  renderPanel();
  if (fly && tzid) {
    const z = state.zoneById.get(tzid);
    if (z) {
      stopSpin();
      map.fitBounds([[z.bbox[0], z.bbox[1]], [z.bbox[2], z.bbox[3]]], { padding: sheetPadding(), maxZoom: 8, duration: 1800 });
    }
  }
}

// ------------------------------------------------------- sheet / panel
const sheet = $('sheet');
const panel = $('panel');

function clockHTML(tz, now) {
  const t = timeString(tz, now);
  if (!use12h()) return t;
  const m = /^(.*?)\s?([AP]M)$/.exec(t);
  return m ? `${m[1]}<small>${m[2]}</small>` : t;
}

function renderPanel() {
  const tzid = state.selected || state.userTz;
  const isUser = tzid === state.userTz;
  const now = new Date();
  const p = prettyZone(tzid);
  const off = offsetMinutes(tzid, now);
  const mine = offsetMinutes(state.userTz, now);
  const names = zoneNames(tzid, now);
  const dst = dstInfo(tzid, now);
  const abbr = names.short && !/^GMT/.test(names.short) ? names.short : '';

  const sub = [abbr, formatOffset(off), isUser ? 'Your time zone' : formatDiff(off - mine)].filter(Boolean).join(' · ');

  let dstLine = 'Not observed';
  if (dst.observes) dstLine = dst.inDst ? 'On daylight time now' : 'On standard time now';
  let next = '';
  if (dst.next) {
    const d = dst.next;
    const when = new Intl.DateTimeFormat(undefined, {
      timeZone: tzid, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
    }).format(d.at);
    const amt = Math.abs(d.delta) % 60 ? `${Math.abs(d.delta)} min` : `${Math.abs(d.delta) / 60} hr`;
    next = `<div class="row"><span>Next change</span><span>${d.delta > 0 ? 'Forward' : 'Back'} ${amt}<br><span class="muted">${when}</span></span></div>`;
  }
  const coord = state.selectedPoint
    ? `<div class="row"><span>Pinned at</span><span class="mono">${state.selectedPoint[1].toFixed(5)}, ${state.selectedPoint[0].toFixed(5)}</span></div>`
    : '';

  panel.innerHTML = `
    <div class="summary${state.selected ? ' has-close' : ''}" id="summary">
      <span class="sum-dot" style="--c:${offsetColor(off)}"></span>
      <div class="sum-main">
        <div class="sum-title">${p.city}${isUser ? '<span class="you-badge">You</span>' : ''}</div>
        <div class="sum-sub">${sub}</div>
      </div>
      <div class="sum-time" id="sum-time">${clockHTML(tzid, now)}</div>
      ${state.selected ? '<button class="close-btn" id="panel-close" aria-label="Back to my time zone"><svg class="i" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>' : ''}
    </div>
    <div class="details">
      <div class="big-clock" id="big-clock">${timeString(tzid, now, true)}</div>
      <div class="big-date">${dateString(tzid, now)}</div>
      <div class="rows">
        ${names.long ? `<div class="row"><span>Name</span><span>${names.long}</span></div>` : ''}
        <div class="row"><span>Zone ID</span><span class="mono">${tzid}</span></div>
        <div class="row"><span>Daylight saving</span><span>${dstLine}</span></div>
        ${dst.observes ? `<div class="row"><span>Standard</span><span>${formatOffset(dst.standard)}</span></div>` : ''}
        ${next}
        ${coord}
      </div>
      <div class="btn-row">
        <button class="btn" id="panel-zoom">Show whole zone</button>
        ${!isUser ? '<button class="btn ghost" id="panel-mine">My zone</button>' : ''}
      </div>
    </div>
  `;
  $('panel-close')?.addEventListener('click', (e) => {
    e.stopPropagation();
    select(null);
  });
  $('panel-mine')?.addEventListener('click', () => select(null, null, { fly: true }) || flyToZone(state.userTz));
  $('panel-zoom')?.addEventListener('click', () => {
    if (isMobile()) setExpanded(false);
    flyToZone(tzid);
  });
}

function flyToZone(tzid) {
  const z = state.zoneById.get(tzid);
  if (!z) return;
  stopSpin();
  requestAnimationFrame(() =>
    map.fitBounds([[z.bbox[0], z.bbox[1]], [z.bbox[2], z.bbox[3]]], { padding: sheetPadding(), maxZoom: 8, duration: 1800 }),
  );
}

// Bottom-sheet behaviour on phones: tap or swipe the handle/summary.
function setExpanded(v) {
  const was = sheet.classList.contains('expanded');
  sheet.classList.toggle('expanded', v);
  if (v && !was) centerLegend();
}
// The phone legend is one scrolling strip: start it on the highlighted / user's own offset.
function centerLegend() {
  const lg = $('legend');
  const el = lg.querySelector('.swatch.on') || lg.querySelector('.swatch.mine');
  if (el && lg.scrollWidth > lg.clientWidth) lg.scrollLeft = el.offsetLeft - (lg.clientWidth - el.offsetWidth) / 2;
}
sheet.addEventListener('click', (e) => {
  if (!isMobile()) return;
  if (e.target.closest('button, a, .swatch')) return;
  if (e.target.closest('.grabber, #summary')) setExpanded(!sheet.classList.contains('expanded'));
});
let touchY = null;
sheet.addEventListener('touchstart', (e) => {
  touchY = sheet.scrollTop <= 0 ? e.touches[0].clientY : null;
}, { passive: true });
sheet.addEventListener('touchend', (e) => {
  if (touchY == null || !isMobile()) return;
  const dy = e.changedTouches[0].clientY - touchY;
  if (dy < -30) setExpanded(true);
  else if (dy > 40) setExpanded(false);
  touchY = null;
}, { passive: true });
map.on('dragstart', () => isMobile() && setExpanded(false));

// ------------------------------------------------------- legend
const legend = $('legend');
function renderLegend() {
  const offs = [...new Set([...state.offsets.values()].filter((o) => o != null))].sort((a, b) => a - b);
  const mine = offsetMinutes(state.userTz);
  legend.innerHTML = offs
    .map((o) => {
      const cls = ['swatch', o === mine && 'mine', o === state.highlightOffset && 'on'].filter(Boolean).join(' ');
      return `<button class="${cls}" data-off="${o}" style="--c:${offsetColor(o)}" title="${formatOffset(o)}"><i></i>${formatOffset(o, { short: true })}</button>`;
    })
    .join('');
  $('legend-hint').textContent = state.highlightOffset != null
    ? `Showing ${formatOffset(state.highlightOffset)} · tap again to clear`
    : mqHover.matches ? 'Hover or click to highlight' : 'Tap one to highlight';
}
function setHighlight(o) {
  state.highlightOffset = o;
  refreshPaint();
  renderLegend();
}
let pinnedOffset = null;
legend.addEventListener('mouseover', (e) => {
  const b = e.target.closest('.swatch');
  if (b && mqHover.matches && pinnedOffset == null) {
    state.highlightOffset = Number(b.dataset.off);
    refreshPaint();
  }
});
legend.addEventListener('mouseleave', () => {
  if (mqHover.matches && pinnedOffset == null) {
    state.highlightOffset = null;
    refreshPaint();
  }
});
legend.addEventListener('click', (e) => {
  const b = e.target.closest('.swatch');
  if (!b) return;
  const o = Number(b.dataset.off);
  pinnedOffset = pinnedOffset === o ? null : o;
  setHighlight(pinnedOffset);
  if (pinnedOffset != null && isMobile()) setExpanded(false); // reveal the map
});

// ------------------------------------------------------- search
const searchInput = $('search');
const results = $('results');
let activeIdx = -1;

function searchZones(q) {
  q = q.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!q) return [];
  const now = new Date();
  const offQ = /^(?:utc|gmt)?\s*([+\-−])\s*(\d{1,2})(?::?(\d{2}))?$/.exec(q);
  const want = offQ ? (offQ[1] === '+' ? 1 : -1) * (Number(offQ[2]) * 60 + Number(offQ[3] || 0)) : null;
  const scored = [];
  for (const z of state.zones) {
    const names = zoneNames(z.tzid, now);
    const city = z.pretty.city.toLowerCase();
    const hay = `${z.tzid.replace(/_/g, ' ')} ${names.long || ''} ${names.short || ''}`.toLowerCase();
    let score = -1;
    if (city === q) score = 100;
    else if (city.startsWith(q)) score = 80;
    else if ((names.short || '').toLowerCase() === q) score = 70;
    else if (hay.includes(q)) score = 40;
    if (want != null && state.offsets.get(z.tzid) === want) score = 50;
    if (score >= 0) scored.push({ z, score: score + Math.min(z.area * 100, 10) });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, 12).map((s) => s.z);
}

function renderResults(list) {
  activeIdx = list.length ? 0 : -1;
  const q = searchInput.value.trim();
  results.hidden = !q;
  if (!list.length) {
    results.innerHTML = `<li class="no-results">No time zones match “${q.replace(/</g, '&lt;')}”</li>`;
    return;
  }
  const now = new Date();
  results.innerHTML = list
    .map(
      (z, i) => `<li data-tz="${z.tzid}" class="${i === 0 ? 'active' : ''}">
        <span class="dot" style="--c:${offsetColor(state.offsets.get(z.tzid))}"></span>
        <span class="r-main"><b>${z.pretty.city}</b><span class="muted small">${z.pretty.ocean ? z.pretty.region : z.tzid.replace(/_/g, ' ')}</span></span>
        <span class="r-time">${timeString(z.tzid, now)}<span class="muted small">${formatOffset(state.offsets.get(z.tzid))}</span></span>
      </li>`,
    )
    .join('');
}

searchInput.addEventListener('input', () => renderResults(searchZones(searchInput.value)));
searchInput.addEventListener('keydown', (e) => {
  const items = [...results.querySelectorAll('li[data-tz]')];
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
results.addEventListener('click', (e) => {
  const li = e.target.closest('li[data-tz]');
  if (li) choose(li.dataset.tz);
});
results.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus so blur doesn't hide first
searchInput.addEventListener('blur', () => setTimeout(() => (results.hidden = true), 150));
searchInput.addEventListener('focus', () => {
  closeLayers();
  if (isMobile()) setExpanded(false);
  if (searchInput.value) renderResults(searchZones(searchInput.value));
});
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

// ------------------------------------------------------- map options popover
const layersBtn = $('layers-btn');
const layersPop = $('layers');
function closeLayers() {
  layersPop.hidden = true;
  layersBtn.setAttribute('aria-expanded', 'false');
}
layersBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  const open = layersPop.hidden;
  layersPop.hidden = !open;
  layersBtn.setAttribute('aria-expanded', String(open));
  if (open && isMobile()) setExpanded(false);
});
document.addEventListener('pointerdown', (e) => {
  if (!layersPop.hidden && !e.target.closest('#layers, #layers-btn')) closeLayers();
});

document.querySelectorAll('[data-basemap]').forEach((b) =>
  b.addEventListener('click', () => b.dataset.basemap !== state.basemap && applyBasemap(b.dataset.basemap)),
);

const nightBox = $('toggle-night');
const labelsBox = $('toggle-labels');
const spinBox = $('toggle-spin');
function syncToggles() {
  nightBox.checked = state.showNight;
  labelsBox.checked = state.showLabels;
  spinBox.checked = state.spinning;
}
nightBox.addEventListener('change', () => {
  state.showNight = nightBox.checked;
  localStorage.setItem('tz.night', state.showNight ? '1' : '0');
  map.getLayer('night') && map.setLayoutProperty('night', 'visibility', state.showNight ? 'visible' : 'none');
});
labelsBox.addEventListener('change', () => {
  state.showLabels = labelsBox.checked;
  localStorage.setItem('tz.labels', state.showLabels ? '1' : '0');
  map.getLayer('tz-labels') && map.setLayoutProperty('tz-labels', 'visibility', state.showLabels ? 'visible' : 'none');
});
spinBox.addEventListener('change', () => (spinBox.checked ? startSpin() : stopSpin()));

// ------------------------------------------------------- floating buttons
$('zoom-in').addEventListener('click', () => map.zoomIn());
$('zoom-out').addEventListener('click', () => map.zoomOut());
$('north').addEventListener('click', () => map.easeTo({ bearing: 0, pitch: 0 }));
const northBtn = $('north');
const compass = northBtn.querySelector('.compass');
map.on('rotate', syncCompass);
map.on('pitch', syncCompass);
function syncCompass() {
  const b = map.getBearing();
  northBtn.hidden = Math.abs(b) < 0.5 && map.getPitch() < 1;
  compass.style.transform = `rotate(${-b}deg)`;
}

const locateBtn = $('locate');
locateBtn.addEventListener('click', () => {
  stopSpin();
  locateBtn.classList.add('active');
  geolocate.trigger();
});
geolocate.on('error', () => locateBtn.classList.remove('active'));
geolocate.on('geolocate', (pos) => {
  const lngLat = [pos.coords.longitude, pos.coords.latitude];
  // Which zone polygon are you physically standing in? Check once tiles render.
  map.once('idle', () => {
    const f = map.queryRenderedFeatures(map.project(lngLat), { layers: ['tz-fill'] })[0];
    if (f) select(f.properties.tzid, lngLat);
  });
});

state.projection = localStorage.getItem('tz.projection') || 'globe';
function syncProjection() {
  document.body.classList.toggle('flat', state.projection === 'mercator');
}
$('projection').addEventListener('click', () => {
  state.projection = state.projection === 'globe' ? 'mercator' : 'globe';
  localStorage.setItem('tz.projection', state.projection);
  map.setProjection({ type: state.projection });
  syncProjection();
});
syncProjection();

// ------------------------------------------------------- globe spin
let spinTimer = null;
function spinStep() {
  if (!state.spinning || map.getZoom() > 4 || map.isMoving() || document.hidden) return;
  const c = map.getCenter();
  c.lng -= 3; // ~2 minutes per revolution
  map.easeTo({ center: c, duration: 1000, easing: (n) => n });
}
function startSpin() {
  state.spinning = true;
  syncToggles();
  if (!spinTimer) spinTimer = setInterval(spinStep, 1000);
  spinStep();
}
function stopSpin() {
  if (!state.spinning) return;
  state.spinning = false;
  syncToggles();
  clearInterval(spinTimer);
  spinTimer = null;
  map.stop();
}
for (const ev of ['mousedown', 'touchstart', 'wheel', 'dragstart']) {
  map.on(ev, (e) => e.originalEvent && stopSpin());
}

// ------------------------------------------------------- clocks
let lastMinute = -1;
function tick() {
  const now = new Date();
  $('utc-clock').textContent = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(now);
  const tz = state.selected || state.userTz;
  const big = $('big-clock');
  if (big) big.textContent = timeString(tz, now, true);
  if (now.getMinutes() !== lastMinute) {
    const first = lastMinute === -1;
    lastMinute = now.getMinutes();
    const sum = $('sum-time');
    if (sum) sum.innerHTML = clockHTML(tz, now);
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
syncToggles();

/** Pick the opening view: your location (if already allowed), else your own time zone, else the US. */
async function initialView() {
  if (openedWithView || urlTz) return; // deep links win
  let granted = false;
  try {
    granted = (await navigator.permissions?.query({ name: 'geolocation' }))?.state === 'granted';
  } catch {}
  if (granted) {
    // No prompt: permission was given on an earlier visit.
    const prev = geolocate.options.fitBoundsOptions;
    geolocate.options.fitBoundsOptions = { maxZoom: isMobile() ? 4.6 : 5.2, duration: 0 };
    geolocate.once('geolocate', () => (geolocate.options.fitBoundsOptions = prev));
    geolocate.once('error', () => (geolocate.options.fitBoundsOptions = prev));
    $('locate').classList.add('active');
    geolocate.trigger();
    return;
  }
  const z = state.zoneById.get(state.userTz);
  if (z && !z.pretty.ocean) {
    map.fitBounds([[z.bbox[0], z.bbox[1]], [z.bbox[2], z.bbox[3]]], {
      padding: sheetPadding(),
      maxZoom: isMobile() ? 4.2 : 4.8,
      duration: 0,
    });
  }
}

labelsPromise.then(() => {
  renderLegend();
  renderPanel();
  applyBasemap(state.basemap);
  initialView();
  map.once('style.load', () => {
    if (urlTz && state.zoneById.has(urlTz)) choose(urlTz);
  });
  tick();
  setInterval(tick, 1000);
});

// Re-apply selection after a basemap switch rebuilds the style.
map.on('style.load', () => {
  state.hovered = null;
  select(state.selected, state.selectedPoint);
});

mqMobile.addEventListener('change', () => setExpanded(false));

window.tzmap = { map, state, select };
