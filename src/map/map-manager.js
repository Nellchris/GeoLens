/**
 * map-manager.js — the only module that talks to MapLibre.
 *
 * It renders layers *from* the app-state registry; it never owns layer data.
 * Registry events (layer:add / layer:remove / layer:visibility) drive it, so
 * any panel that mutates the registry updates the map for free.
 */

import { getLayerData, FILL_OPACITY_RATIO } from '../app-state.js';
import { renderKindsFor, eachPart } from '../core/geometry-validator.js';
import { bboxFromGeoJson } from '../core/crs-utils.js';
import { defaultRenderOptions } from '../core/raster-loader.js';

/**
 * Free raster basemaps, keyless, each carrying its own attribution. Carto's
 * tiles went behind an API key, so the two canvas grounds come from the same
 * Esri service as the imagery.
 *
 * The default is dark on purpose: data is the subject here and a bright
 * basemap competes with it. A dark ground lets a 2 px line in the qualitative
 * palette read at a glance, which is the whole job of the map.
 */
export const BASEMAPS = {
  dark: {
    label: 'Dark Canvas',
    short: 'DARK',
    tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}'],
    maxzoom: 16,
    attribution: 'Basemap &copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors',
    backgroundColor: '#080d13',
    rasterOpacity: 0.95,
  },
  light: {
    label: 'Light Canvas',
    short: 'LIGHT',
    tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}'],
    maxzoom: 16,
    attribution: 'Basemap &copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors',
    backgroundColor: '#e9eef2',
    rasterOpacity: 1,
  },
  osm: {
    short: 'OSM',
    label: 'OpenStreetMap',
    tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
    maxzoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    backgroundColor: '#080d13',
    rasterOpacity: 1,
  },
  satellite: {
    label: 'Esri World Imagery',
    short: 'SAT',
    tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
    maxzoom: 19,
    attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics',
    backgroundColor: '#080d13',
    rasterOpacity: 1,
  },
};

export const DEFAULT_BASEMAP = 'dark';

/** The opacity property of each layer type, for the fade-in on add. */
const OPACITY_PROPS = {
  fill: ['fill-opacity'],
  line: ['line-opacity'],
  circle: ['circle-opacity', 'circle-stroke-opacity'],
  raster: ['raster-opacity'],
};

const SOURCE_PREFIX = 'geolens-src-';
/** Milliseconds between raster re-renders while a control is being dragged. */
const RASTER_RENDER_INTERVAL = 90;
const LAYER_PREFIX = 'geolens-lyr-';

/** Diagnostic overlay ids — one set, repointed at whichever layer is selected. */
/** Emphasis overlay — the Data Explorer's light touch, distinct from DIAG. */
const EMPH = {
  source: 'geolens-emph',
  line: 'geolens-emph-line',
  point: 'geolens-emph-point',
};
const EMPHASIS_COLOR = '#cfd9e4';

const DIAG = {
  featureSource: 'geolens-diag-feature',
  vertexSource: 'geolens-diag-vertices',
  fill: 'geolens-diag-fill',
  halo: 'geolens-diag-halo',
  core: 'geolens-diag-core',
  point: 'geolens-diag-point',
  vertices: 'geolens-diag-vertex',
};

/** Severity palette for the overlay. Shape and motion carry the signal too. */
export const DIAGNOSTIC_COLORS = {
  error: '#e8615d',
  warning: '#e8b451',
  info: '#3ccfbb',
};

function basemapStyle(key) {
  const basemap = BASEMAPS[key] || BASEMAPS[DEFAULT_BASEMAP];
  return {
    version: 8,
    glyphs: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf',
    sources: {
      basemap: {
        type: 'raster',
        tiles: basemap.tiles,
        tileSize: 256,
        maxzoom: basemap.maxzoom || 19,
        attribution: basemap.attribution,
      },
    },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': basemap.backgroundColor || '#080d13' } },
      { id: 'basemap', type: 'raster', source: 'basemap', paint: { 'raster-opacity': basemap.rasterOpacity ?? 1 } },
    ],
  };
}

export class MapManager {
  constructor() {
    this.map = null;
    this.container = null;
    this.resizeObserver = null;
    this.ready = false;
    this.basemapKey = DEFAULT_BASEMAP;
    /** layer id -> { layer, maplibreLayerIds } */
    this.rendered = new Map();
    this.queue = [];
    this.popup = null;

    // diagnostic overlay
    this.diagnosticMode = false;
    this.highlight = null;          // { layerId, featureIndex, severity }
    this.pulseFrame = null;
    this.hatchImages = new Set();
    this.onDiagnosticSelect = null; // set by the Integrity panel
    this.onFeatureSelect = null;    // set by the Data Explorer
    this.emphasis = null;

    // swipe comparison
    /** layer id -> { side: 'left'|'right', split: 0..1 } */
    this.clips = new Map();
    this.compare = { active: false, leftId: null, rightId: null, split: 0.5 };
    this.swipe = null;              // the divider overlay, while compare is on
    this.onCompareSplit = null;     // set by the EO Explorer

    this.picking = null;            // the click handler while picking points
  }

  /**
   * Create the MapLibre map on a container element.
   * @param {string|HTMLElement} container
   */
  init(container, options = {}) {
    if (typeof window === 'undefined' || !window.maplibregl) {
      throw new Error('map-manager: MapLibre GL JS is not loaded');
    }
    const maplibregl = window.maplibregl;

    const element = typeof container === 'string'
      ? document.getElementById(container.replace(/^#/, ''))
      : container;
    if (!element) throw new Error('map-manager: map container not found');
    this.container = element;

    this.basemapKey = options.basemap || this.basemapKey;
    this.map = new maplibregl.Map({
      container: element,
      style: basemapStyle(this.basemapKey),
      center: options.center || [0, 20],
      zoom: options.zoom ?? 1.4,
      attributionControl: { compact: true },
      hash: false,
    });

    this.map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), 'top-right');
    this.map.addControl(new maplibregl.ScaleControl({ maxWidth: 110, unit: 'metric' }), 'bottom-left');

    this.popup = new maplibregl.Popup({
      closeButton: true,
      closeOnClick: true,
      maxWidth: '320px',
      className: 'geolens-popup',
    });

    // Ready means "the style is parsed, so sources and layers can be added".
    //
    // The obvious event for that is 'load', but MapLibre withholds it until
    // the first screenful of tiles has arrived as well — so one hanging
    // basemap tile leaves every uploaded layer stuck in the queue, unrendered,
    // on a map that otherwise looks fine. 'style.load' fires as soon as the
    // style document itself is ready, which is the condition that actually
    // matters here. Both are wired up; whichever comes first wins.
    const markReady = () => {
      if (this.ready) return;
      this.ready = true;
      this.map.resize();
      const pending = this.queue.splice(0);
      for (const fn of pending) {
        // Each task stands alone: a layer that fails to draw must not strand
        // the layers queued behind it.
        try {
          fn();
        } catch (err) {
          console.error('[map-manager] queued task failed', err);
        }
      }
    };
    this.map.on('style.load', markReady);
    this.map.on('load', markReady);

    // The container is laid out by Tailwind/flex and by the surrounding app
    // chrome, both of which can settle after the map is constructed. Watching
    // the element keeps the canvas in step; window resize alone does not.
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.map) this.map.resize();
      });
      this.resizeObserver.observe(element);
    }

    return this.map;
  }

  /** Run now if the style is loaded, otherwise queue until it is. */
  whenReady(fn) {
    if (this.ready) fn();
    else this.queue.push(fn);
  }

  sourceId(id) { return `${SOURCE_PREFIX}${id}`; }

  /** Wire the manager to the app-state registry. */
  bindRegistry(store) {
    this.store = store;
    store.subscribe((event, layer) => {
      if (event === 'layer:add') this.addLayer(layer);
      else if (event === 'layer:remove') this.removeLayer(layer.id);
      else if (event === 'layer:visibility') this.setVisibility(layer.id, layer.visible);
      else if (event === 'layer:style') this.applyStyle(layer.id);
      else if (event === 'layer:render') this.updateRasterRender(layer.id, layer.render || {});
      else if (event === 'compare:change') this.setCompare(layer);
      else if (event === 'basemap:change') this.setBasemap(layer.key);
      else if (event === 'layer:data') {
        this.refreshLayer(layer.id);
        if (this.highlight && this.highlight.layerId === layer.id) this.clearHighlight();
      }
    });
    // Render anything already in the registry (e.g. after a hot reload).
    for (const layer of store.layers) this.addLayer(layer);
  }

  /**
   * Add a vector layer from the registry.
   * @param {{id,name,type,metadata,style,visible}} layer
   */
  addLayer(layer) {
    if (!layer) return;
    if (layer.type === 'raster') {
      this.whenReady(() => this._addRasterNow(layer));
      return;
    }
    if (layer.type !== 'vector') return;
    this.whenReady(() => this._addLayerNow(layer));
  }

  _addLayerNow(layer) {
    if (!this.map || this.rendered.has(layer.id)) return;

    const data = getLayerData(layer.id) || layer.data;
    if (!data) return;

    const sourceId = this.sourceId(layer.id);
    if (!this.map.getSource(sourceId)) {
      this.map.addSource(sourceId, { type: 'geojson', data: withFeatureIds(data) });
    }

    const style = layer.style || {};
    const paint = this._paintValues(style);
    const visibility = layer.visible === false ? 'none' : 'visible';
    const types = (layer.metadata && layer.metadata.geometryTypes) || [];
    const kinds = types.length ? renderKindsFor(types) : ['fill', 'outline', 'line', 'circle'];
    const added = [];

    const push = (definition) => {
      this.map.addLayer(definition);
      added.push(definition.id);
    };

    if (kinds.includes('fill')) {
      push({
        id: `${LAYER_PREFIX}${layer.id}-fill`,
        type: 'fill',
        source: sourceId,
        filter: ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false],
        layout: { visibility },
        paint: { 'fill-color': paint.color, 'fill-opacity': paint.fillOpacity },
      });
    }
    if (kinds.includes('outline')) {
      push({
        id: `${LAYER_PREFIX}${layer.id}-outline`,
        type: 'line',
        source: sourceId,
        filter: ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false],
        layout: { visibility, 'line-join': 'round' },
        paint: {
          'line-color': paint.color,
          'line-width': paint.strokeWidth + 0.4,
          'line-opacity': paint.lineOpacity,
          ...(paint.dash ? { 'line-dasharray': paint.dash } : {}),
        },
      });
    }
    if (kinds.includes('line')) {
      push({
        id: `${LAYER_PREFIX}${layer.id}-line`,
        type: 'line',
        source: sourceId,
        filter: ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false],
        layout: { visibility, 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': paint.color,
          'line-width': paint.strokeWidth,
          'line-opacity': paint.lineOpacity,
          ...(paint.dash ? { 'line-dasharray': paint.dash } : {}),
        },
      });
    }
    if (kinds.includes('circle')) {
      push({
        id: `${LAYER_PREFIX}${layer.id}-circle`,
        type: 'circle',
        source: sourceId,
        filter: ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false],
        layout: { visibility },
        paint: {
          'circle-radius': paint.circleRadius,
          'circle-color': paint.color,
          'circle-opacity': paint.circleOpacity,
          'circle-stroke-color': paint.outlineColor,
          'circle-stroke-width': 1,
        },
      });
    }

    this.rendered.set(layer.id, { layer, maplibreLayerIds: added });
    for (const id of added) this._attachInspect(id, layer);
    this._fadeIn(layer.id);
  }

  /**
   * Bring a layer up rather than snapping it on. Three hundred milliseconds,
   * which is long enough to see where a result landed on a busy map and short
   * enough that nobody is waiting for it.
   *
   * The target is whatever the paint properties already say, read back after
   * the layer is seated, so this never has an opinion about styling. Anything
   * driven by an expression rather than a number is left alone.
   */
  _fadeIn(layerId, duration = 300) {
    const entry = this.rendered.get(layerId);
    if (!entry || !this.map || typeof requestAnimationFrame !== 'function') return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const ramps = [];
    for (const id of entry.maplibreLayerIds || []) {
      const seated = this.map.getLayer(id);
      if (!seated) continue;
      for (const name of OPACITY_PROPS[seated.type] || []) {
        const target = this.map.getPaintProperty(id, name);
        if (typeof target !== 'number') continue;
        ramps.push({ id, name, target });
        this.map.setPaintProperty(id, name, 0);
      }
    }
    if (!ramps.length) return;

    const started = performance.now();
    const step = () => {
      if (!this.map) return;
      const t = Math.min(1, (performance.now() - started) / duration);
      const eased = t * (2 - t);
      for (const ramp of ramps) {
        if (!this.map.getLayer(ramp.id)) continue;
        try {
          this.map.setPaintProperty(ramp.id, ramp.name, ramp.target * eased);
        } catch (err) { /* the layer went away mid-ramp */ }
      }
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /** Click a feature to inspect its attributes. */
  _attachInspect(maplibreLayerId, layer) {
    this.map.on('click', maplibreLayerId, (event) => {
      const feature = event.features && event.features[0];
      if (!feature) return;

      // In diagnostic mode the Integrity panel owns feature clicks.
      if (this.diagnosticMode && typeof this.onDiagnosticSelect === 'function') {
        this.onDiagnosticSelect({
          layerId: layer.id,
          featureIndex: typeof feature.id === 'number' ? feature.id : null,
          geometryType: feature.geometry ? feature.geometry.type : null,
          lngLat: event.lngLat,
        });
        return;
      }

      // Outside diagnostics the Data Explorer gets first refusal, so a click
      // on the map can drive the attribute table.
      if (typeof this.onFeatureSelect === 'function') {
        const handled = this.onFeatureSelect({
          layerId: layer.id,
          featureIndex: typeof feature.id === 'number' ? feature.id : null,
          geometryType: feature.geometry ? feature.geometry.type : null,
          lngLat: event.lngLat,
        });
        if (handled !== false) return;
      }

      const props = feature.properties || {};
      const rows = Object.keys(props).slice(0, 12).map((key) => {
        const value = props[key] === null || props[key] === '' ? '—' : String(props[key]);
        return `<tr><td style="padding:1px 8px 1px 0;color:#8b9aab;white-space:nowrap">${escapeHtml(key)}</td>`
             + `<td style="padding:1px 0;color:#cfd9e4">${escapeHtml(value.slice(0, 80))}</td></tr>`;
      }).join('');

      this.popup
        .setLngLat(event.lngLat)
        .setHTML(
          `<div style="font:12px/1.5 ui-sans-serif,system-ui,sans-serif;color:#cfd9e4">
             <div style="font-weight:600;margin-bottom:4px">${escapeHtml(layer.name)}</div>
             <div style="color:#6b7b8d;margin-bottom:6px">${escapeHtml(feature.geometry ? feature.geometry.type : '')}</div>
             ${rows ? `<table style="border-collapse:collapse">${rows}</table>` : '<em style="color:#6b7b8d">No attributes</em>'}
           </div>`,
        )
        .addTo(this.map);
    });

    this.map.on('mouseenter', maplibreLayerId, () => { this.map.getCanvas().style.cursor = 'pointer'; });
    this.map.on('mouseleave', maplibreLayerId, () => { this.map.getCanvas().style.cursor = ''; });
  }

  // ── Rasters ───────────────────────────────────────────────────────────
  //
  // A single-file raster is composited into a canvas and shown through an
  // image source, positioned by its lon/lat corners. Band and stretch changes
  // rewrite the canvas pixels and hand the new picture to the same source —
  // the source and layer are created once and never replaced.
  //
  // One MapLibre quirk cost an afternoon and is worth recording: a raster
  // layer drawn with 'raster-resampling': 'nearest' renders solid black from
  // an image source in 4.7.1, verified side by side against the identical
  // image without it. Nearest is the honest filter for pixel data, so it is
  // the first thing to put back when that is fixed upstream.

  _addRasterNow(layer) {
    if (!this.map || this.rendered.has(layer.id)) return;

    const raster = getLayerData(layer.id) || layer.data;
    if (!raster || !raster.bands || !raster.bands.length) return;

    const bbox = (layer.metadata && layer.metadata.bbox) || raster.bbox;
    if (!bbox) return;   // nothing to position it by; the loader has warned

    const canvas = document.createElement('canvas');
    canvas.width = raster.width;
    canvas.height = raster.height;

    // Band stats ride along so the compositor can fall back to full range.
    raster.stats = (layer.metadata && layer.metadata.bands) || null;
    const render = layer.render || defaultRenderOptions(layer.metadata);
    renderRasterToCanvas(canvas, raster, render);

    const [west, south, east, north] = bbox;
    const sourceId = this.sourceId(layer.id);
    const maplibreLayerId = `${LAYER_PREFIX}${layer.id}-raster`;
    const coordinates = [[west, north], [east, north], [east, south], [west, south]];

    this.map.addSource(sourceId, {
      type: 'image',
      url: canvas.toDataURL('image/png'),
      coordinates,
    });

    this.map.addLayer({
      id: maplibreLayerId,
      type: 'raster',
      source: sourceId,
      layout: { visibility: layer.visible === false ? 'none' : 'visible' },
      paint: {
        'raster-opacity': render.opacity ?? 1,
        'raster-fade-duration': 0,
      },
    }, this._firstVectorLayerId());

    this.rendered.set(layer.id, {
      layer,
      maplibreLayerIds: [maplibreLayerId],
      kind: 'raster',
      canvas,
      raster,
      coordinates,
      lastRender: renderKey(render),
    });
    this._fadeIn(layer.id);

    // A layer re-added under an active comparison — a basemap switch, say —
    // takes its side back.
    if (this.compare.active && (this.compare.leftId === layer.id || this.compare.rightId === layer.id)) {
      this.setLayerClip(layer.id, this.compare.leftId === layer.id ? 'left' : 'right', this.compare.split);
    }
  }

  /**
   * Rasters go under vector layers, so an uploaded outline stays visible on
   * top of the imagery it describes.
   */
  _firstVectorLayerId() {
    for (const entry of this.rendered.values()) {
      if (entry.kind === 'raster') continue;
      const first = entry.maplibreLayerIds[0];
      if (first && this.map.getLayer(first)) return first;
    }
    return undefined;
  }

  /**
   * Re-render a raster with different bands, stretch or ramp.
   *
   * @param {string} layerId registry id
   * @param {object} render  { mode, band, bands, stretch, ramp, opacity }
   */
  updateRasterRender(layerId, render) {
    this.whenReady(() => {
      const entry = this.rendered.get(layerId);
      if (!entry || entry.kind !== 'raster') return;

      entry.pendingRender = render;
      if (entry.renderTimer) return;

      // Leading edge first, so a single click feels immediate, then a trailing
      // pass picks up whatever the last drag event left behind.
      this._applyRasterRender(entry);
      entry.renderTimer = setTimeout(() => {
        entry.renderTimer = null;
        if (entry.pendingRender) this._applyRasterRender(entry);
      }, RASTER_RENDER_INTERVAL);
    });
  }

  _applyRasterRender(entry) {
    const render = entry.pendingRender;
    if (!render) return;
    entry.pendingRender = null;

    // A layer added while the map was still loading draws once from its own
    // render options, and the queued update that follows asks for exactly the
    // same picture. Re-pushing it would abort the image request already in
    // flight for no change on screen.
    const key = renderKey(render);
    if (key === entry.lastRender) return;
    entry.lastRender = key;

    renderRasterToCanvas(entry.canvas, entry.raster, render);

    const maplibreLayerId = entry.maplibreLayerIds[0];
    if (maplibreLayerId && this.map.getLayer(maplibreLayerId)) {
      this.map.setPaintProperty(maplibreLayerId, 'raster-opacity', render.opacity ?? 1);
    }

    const source = this.map.getSource(this.sourceId(entry.layer.id));
    if (source && typeof source.updateImage === 'function') {
      source.updateImage({ url: entry.canvas.toDataURL('image/png') });
    }
  }

  /** The canvas a raster is composited into — for tests and screenshots. */
  rasterCanvas(layerId) {
    const entry = this.rendered.get(layerId);
    return entry && entry.kind === 'raster' ? entry.canvas : null;
  }

  /** Remove a layer and its source by registry id. */
  // ── Swipe comparison ────────────────────────────────────────────────

  /**
   * Clip a raster layer to one side of the map.
   *
   * The clip is a scissor rectangle in screen space, set by a custom layer
   * that draws immediately before the raster and cleared by one immediately
   * after. Screen space is the whole point: the rectangle is read fresh on
   * every frame, so the divider stays put while the map moves underneath it.
   * Nothing is re-encoded, no pixels are touched on the CPU, and because both
   * rasters sit on the one map there is no pan or zoom to synchronise.
   *
   * @param {string} layerId registry id of a raster layer
   * @param {'left'|'right'|'none'} side
   * @param {number} [splitPosition] 0..1 across the map's width
   * @returns {boolean} whether the layer was there to clip
   */
  setLayerClip(layerId, side, splitPosition = 0.5) {
    if (!layerId) return false;

    if (side === 'none') {
      this.clips.delete(layerId);
      this._removeClipLayers(layerId);
      if (this.map) this.map.triggerRepaint();
      return true;
    }

    const entry = this.rendered.get(layerId);
    if (!entry || entry.kind !== 'raster') return false;

    this.clips.set(layerId, { side, split: clamp01(splitPosition) });
    this._ensureClipLayers(layerId, entry.maplibreLayerIds[0]);
    if (this.map) this.map.triggerRepaint();
    return true;
  }

  /** Turn the comparison on or off, or move it. */
  setCompare(compare = {}) {
    const previous = this.compare;
    const next = { ...previous, ...compare };
    next.split = clamp01(next.split);
    this.compare = next;
    if (!this.map) return;

    if (!next.active) {
      this._clearClips();
      this._destroySwipe();
      return;
    }

    const sidesChanged = next.leftId !== previous.leftId || next.rightId !== previous.rightId;
    if (sidesChanged) this._clearClips();     // a swap must not leave a stale side
    this._applyClips();
    this._ensureSwipe();
    this._updateSwipe();
  }

  _applyClips() {
    const { leftId, rightId, split } = this.compare;
    this.setLayerClip(leftId, 'left', split);
    this.setLayerClip(rightId, 'right', split);
  }

  _clearClips() {
    for (const layerId of [...this.clips.keys()]) this.setLayerClip(layerId, 'none');
  }

  _clipIds(layerId) {
    return { on: `${CLIP_PREFIX}${layerId}-on`, off: `${CLIP_PREFIX}${layerId}-off` };
  }

  _ensureClipLayers(layerId, targetLayerId) {
    if (!this.map || !this.map.getLayer(targetLayerId)) return;
    const { on, off } = this._clipIds(layerId);

    // Already in place? Nothing to do. The scissor reads the split live, so
    // moving the divider must not touch the layer list: this runs on every
    // frame of a drag. The pair only goes stale when the raster layer itself
    // goes, and both paths that do that remove the clips first — removeLayer
    // explicitly, a style reload by wiping every layer, custom ones included.
    if (this.map.getLayer(on)) return;

    this.map.addLayer({
      id: on,
      type: 'custom',
      renderingMode: '2d',
      render: (gl) => this._applyScissor(gl, layerId),
    }, targetLayerId);

    const after = this._layerAfter(targetLayerId);
    this.map.addLayer({
      id: off,
      type: 'custom',
      renderingMode: '2d',
      render: (gl) => gl.disable(gl.SCISSOR_TEST),
    }, after || undefined);
  }

  _removeClipLayers(layerId) {
    if (!this.map) return;
    const { on, off } = this._clipIds(layerId);
    for (const id of [on, off]) {
      if (this.map.getLayer(id)) this.map.removeLayer(id);
    }
  }

  _applyScissor(gl, layerId) {
    const clip = this.clips.get(layerId);
    if (!clip || !this.map) { gl.disable(gl.SCISSOR_TEST); return; }

    // Canvas dimensions are already in device pixels, which is what the
    // scissor rectangle is measured in.
    const canvas = this.map.getCanvas();
    const x = Math.round(canvas.width * clip.split);
    gl.enable(gl.SCISSOR_TEST);
    if (clip.side === 'left') gl.scissor(0, 0, x, canvas.height);
    else gl.scissor(x, 0, Math.max(0, canvas.width - x), canvas.height);
  }

  /**
   * The style layer drawn after this one, or null if it is the topmost.
   *
   * getStyle() cannot serialise a custom layer, so clip layers are missing
   * from what it returns. That is harmless here: anything invisible between
   * this layer and the next style layer is a clip of its own, and those
   * belong after it anyway.
   */
  _layerAfter(maplibreLayerId) {
    if (!this.map) return null;
    const style = this.map.getStyle();
    const ids = style && style.layers ? style.layers.map((l) => l.id) : [];
    const i = ids.indexOf(maplibreLayerId);
    return i >= 0 && i + 1 < ids.length ? ids[i + 1] : null;
  }

  /** The divider itself: a DOM overlay, so dragging it never redraws the map. */
  _ensureSwipe() {
    if (this.swipe || !this.map) return;

    const root = document.createElement('div');
    root.className = 'pointer-events-none absolute inset-0 z-10';
    root.innerHTML = `
      <div data-swipe-label="left"
           class="absolute left-3 top-3 max-w-[38%] truncate border border-ink-600/70 bg-ink-900/85 px-2 py-1 font-mono text-[10px] uppercase tracking-[0.14em] text-slate-200"></div>
      <div data-swipe-label="right"
           class="absolute right-14 top-3 max-w-[38%] truncate border border-ink-600/70 bg-ink-900/85 px-2 py-1 text-right font-mono text-[10px] uppercase tracking-[0.14em] text-slate-200"></div>
      <button data-swipe-exit type="button" title="Leave comparison and show one layer again"
           class="pointer-events-auto absolute right-14 top-11 flex items-center gap-1 border border-ink-600/70 bg-ink-900/85 px-2 py-1 font-mono text-[9px] uppercase tracking-[0.14em] text-slate-300 transition-colors hover:border-accent-500/60 hover:text-accent-300">
        <svg viewBox="0 0 24 24" class="h-2.5 w-2.5" fill="none" stroke="currentColor" stroke-width="2.4">
          <path d="m6 6 12 12M18 6 6 18" stroke-linecap="round" />
        </svg>
        exit compare
      </button>
      <div data-swipe-divider role="separator" tabindex="0" aria-orientation="vertical"
           aria-label="Comparison divider" aria-valuemin="0" aria-valuemax="100"
           class="pointer-events-auto absolute inset-y-0 -ml-3 w-6 cursor-ew-resize touch-none outline-none">
        <div class="absolute inset-y-0 left-1/2 -ml-px w-0.5 bg-white/95 shadow-[0_0_0_1px_rgba(2,6,23,0.7)]"></div>
        <div class="absolute left-1/2 top-1/2 -ml-2.5 -mt-2.5 h-5 w-5 rounded-full border border-slate-900/60 bg-white/95 shadow-[0_1px_5px_rgba(2,6,23,0.55)]">
          <span class="absolute left-1/2 top-1/2 -ml-[3px] -mt-1 h-2 w-px bg-slate-500"></span>
          <span class="absolute left-1/2 top-1/2 ml-[2px] -mt-1 h-2 w-px bg-slate-500"></span>
        </div>
        <div data-swipe-readout
             class="absolute left-1/2 top-1/2 -mt-9 -translate-x-1/2 border border-slate-900/50 bg-ink-900/85 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-slate-100"></div>
      </div>`;
    this.map.getContainer().appendChild(root);

    const exit = root.querySelector('[data-swipe-exit]');
    exit.addEventListener('click', () => {
      if (this.store) this.store.setCompare({ active: false });
    });

    const divider = root.querySelector('[data-swipe-divider]');
    const state = {
      root,
      divider,
      labelLeft: root.querySelector('[data-swipe-label="left"]'),
      labelRight: root.querySelector('[data-swipe-label="right"]'),
      readout: root.querySelector('[data-swipe-readout]'),
      dragging: false,
      pointerX: 0,
      frame: null,
    };

    const commit = () => {
      state.frame = null;
      const rect = this.map.getContainer().getBoundingClientRect();
      if (!rect.width) return;
      this._moveSplit((state.pointerX - rect.left) / rect.width);
    };

    const onPointerMove = (event) => {
      if (!state.dragging) return;
      event.preventDefault();
      state.pointerX = event.clientX;
      // One update per frame however fast the pointer reports.
      if (state.frame === null) state.frame = requestAnimationFrame(commit);
    };

    const onPointerUp = (event) => {
      if (!state.dragging) return;
      state.dragging = false;
      divider.classList.remove('cursor-grabbing');
      if (divider.hasPointerCapture && divider.hasPointerCapture(event.pointerId)) {
        divider.releasePointerCapture(event.pointerId);
      }
    };

    const onPointerDown = (event) => {
      state.dragging = true;
      state.pointerX = event.clientX;
      // Capture keeps the drag alive past the divider's six pixels; a browser
      // that refuses it still drags, just not beyond the element.
      try { divider.setPointerCapture(event.pointerId); } catch (err) { /* no capture */ }
      divider.classList.add('cursor-grabbing');
      // The map is listening on the same container: without this, dragging
      // the divider would pan the map underneath it.
      event.stopPropagation();
      event.preventDefault();
      if (state.frame === null) state.frame = requestAnimationFrame(commit);
    };

    const onKeyDown = (event) => {
      const step = event.shiftKey ? 0.1 : 0.01;
      if (event.key === 'ArrowLeft') this._moveSplit(this.compare.split - step);
      else if (event.key === 'ArrowRight') this._moveSplit(this.compare.split + step);
      else if (event.key === 'Home') this._moveSplit(0);
      else if (event.key === 'End') this._moveSplit(1);
      else return;
      event.preventDefault();
    };

    divider.addEventListener('pointerdown', onPointerDown);
    divider.addEventListener('pointermove', onPointerMove);
    divider.addEventListener('pointerup', onPointerUp);
    divider.addEventListener('pointercancel', onPointerUp);
    divider.addEventListener('keydown', onKeyDown);
    divider.addEventListener('dblclick', () => this._moveSplit(0.5));
    state.teardown = () => {
      divider.removeEventListener('pointerdown', onPointerDown);
      divider.removeEventListener('pointermove', onPointerMove);
      divider.removeEventListener('pointerup', onPointerUp);
      divider.removeEventListener('pointercancel', onPointerUp);
      divider.removeEventListener('keydown', onKeyDown);
    };

    this.swipe = state;
  }

  /** Move the divider: clips, overlay and the panel's readout in one frame. */
  _moveSplit(value) {
    const split = clamp01(value);
    this.compare.split = split;
    for (const clip of this.clips.values()) clip.split = split;
    this._updateSwipe();
    if (this.map) this.map.triggerRepaint();
    if (this.onCompareSplit) this.onCompareSplit(split);
  }

  _updateSwipe() {
    if (!this.swipe) return;
    const { split, leftId, rightId } = this.compare;
    const percent = split * 100;
    this.swipe.divider.style.left = `${percent.toFixed(3)}%`;
    this.swipe.divider.setAttribute('aria-valuenow', String(Math.round(percent)));
    this.swipe.readout.textContent = `${Math.round(percent)}%`;
    this.swipe.labelLeft.textContent = this._layerName(leftId);
    this.swipe.labelRight.textContent = this._layerName(rightId);
  }

  _layerName(layerId) {
    const entry = this.rendered.get(layerId);
    return entry && entry.layer ? entry.layer.name : '—';
  }

  _destroySwipe() {
    if (!this.swipe) return;
    if (this.swipe.frame !== null) cancelAnimationFrame(this.swipe.frame);
    if (this.swipe.teardown) this.swipe.teardown();
    this.swipe.root.remove();
    this.swipe = null;
  }

  // ── Measuring ────────────────────────────────────────────

  /**
   * Let the user click positions on the map.
   *
   * Each click reports [lon, lat] to the caller, which decides when enough
   * have been collected. The cursor changes, because a map that is about to
   * take a click for something other than panning should say so.
   */
  beginPick(onPick) {
    if (!this.map) return;
    this.endPick();
    this.picking = (event) => onPick([event.lngLat.lng, event.lngLat.lat]);
    this.map.on('click', this.picking);
    this.map.getCanvas().style.cursor = 'crosshair';
  }

  endPick() {
    if (!this.map || !this.picking) return;
    this.map.off('click', this.picking);
    this.picking = null;
    this.map.getCanvas().style.cursor = '';
  }

  /** Draw the measured positions and the line between them. */
  setMeasure(positions = []) {
    this.whenReady(() => {
      const features = positions.map((position, index) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: position },
        properties: { order: index + 1 },
      }));
      if (positions.length >= 2) {
        features.push({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: positions },
          properties: { order: 0 },
        });
      }
      const data = { type: 'FeatureCollection', features };

      const source = this.map.getSource(MEASURE_SOURCE);
      if (source) { source.setData(data); return; }
      if (!features.length) return;

      this.map.addSource(MEASURE_SOURCE, { type: 'geojson', data });
      this.map.addLayer({
        id: `${MEASURE_SOURCE}-line`,
        type: 'line',
        source: MEASURE_SOURCE,
        filter: ['==', ['geometry-type'], 'LineString'],
        layout: { 'line-cap': 'round' },
        paint: {
          'line-color': MEASURE_COLOR,
          'line-width': 1.6,
          'line-dasharray': [2.2, 1.6],
        },
      });
      this.map.addLayer({
        id: `${MEASURE_SOURCE}-points`,
        type: 'circle',
        source: MEASURE_SOURCE,
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-radius': 4.5,
          'circle-color': '#080d13',
          'circle-stroke-color': MEASURE_COLOR,
          'circle-stroke-width': 1.8,
        },
      });
    });
  }

  clearMeasure() {
    if (!this.map) return;
    for (const id of [`${MEASURE_SOURCE}-line`, `${MEASURE_SOURCE}-points`]) {
      if (this.map.getLayer(id)) this.map.removeLayer(id);
    }
    if (this.map.getSource(MEASURE_SOURCE)) this.map.removeSource(MEASURE_SOURCE);
  }

  removeLayer(id) {
    this._removeClipLayers(id);
    this.clips.delete(id);
    this.whenReady(() => {
      const entry = this.rendered.get(id);
      if (!entry) return;
      if (entry.renderTimer) { clearTimeout(entry.renderTimer); entry.renderTimer = null; }
      for (const maplibreLayerId of entry.maplibreLayerIds) {
        if (this.map.getLayer(maplibreLayerId)) this.map.removeLayer(maplibreLayerId);
      }
      const sourceId = this.sourceId(id);
      if (this.map.getSource(sourceId)) this.map.removeSource(sourceId);
      this.rendered.delete(id);
      if (this.highlight && this.highlight.layerId === id) this.clearHighlight();
      if (this.popup) this.popup.remove();
    });
  }

  /** Show or hide an already-rendered layer. */
  setVisibility(id, visible) {
    this.whenReady(() => {
      const entry = this.rendered.get(id);
      if (!entry) return;
      for (const maplibreLayerId of entry.maplibreLayerIds) {
        if (this.map.getLayer(maplibreLayerId)) {
          this.map.setLayoutProperty(maplibreLayerId, 'visibility', visible ? 'visible' : 'none');
        }
      }
    });
  }

  /** Refresh a layer's GeoJSON from the registry (later phases: edits, filters). */
  refreshLayer(id) {
    this.whenReady(() => {
      const source = this.map.getSource(this.sourceId(id));
      const data = getLayerData(id);
      if (source && data) source.setData(withFeatureIds(data));
    });
  }

  /** Zoom to a layer's bbox. */
  fitToLayer(id, options = {}) {
    this.whenReady(() => {
      const entry = this.rendered.get(id);
      const bbox = entry && entry.layer.metadata && entry.layer.metadata.bbox;
      if (!bbox) return;
      this._fitBbox(bbox, options);
    });
  }

  /** Zoom to every visible layer. */
  fitToAll(options = {}) {
    this.whenReady(() => {
      let union = null;
      for (const { layer } of this.rendered.values()) {
        const bbox = layer.metadata && layer.metadata.bbox;
        if (!bbox || layer.visible === false) continue;
        union = union
          ? [Math.min(union[0], bbox[0]), Math.min(union[1], bbox[1]),
             Math.max(union[2], bbox[2]), Math.max(union[3], bbox[3])]
          : [...bbox];
      }
      if (union) this._fitBbox(union, options);
    });
  }

  _fitBbox(bbox, options = {}) {
    if (!bbox || !bbox.every(Number.isFinite)) return;

    // Swapped axes and projected coordinates produce bboxes MapLibre refuses
    // (latitude beyond +-90). Clamp rather than throw: the Integrity panel
    // explains the cause, and the camera still moves somewhere defensible.
    const clampLon = (v) => Math.max(-180, Math.min(180, v));
    const clampLat = (v) => Math.max(-85.05112878, Math.min(85.05112878, v));
    const [minX, minY, maxX, maxY] = [
      clampLon(bbox[0]), clampLat(bbox[1]), clampLon(bbox[2]), clampLat(bbox[3]),
    ];
    if (minX !== bbox[0] || minY !== bbox[1] || maxX !== bbox[2] || maxY !== bbox[3]) {
      console.warn('[map-manager] extent falls outside lon/lat; clamped for the camera', bbox);
    }

    const degenerate = Math.abs(maxX - minX) < 1e-7 && Math.abs(maxY - minY) < 1e-7;
    if (degenerate) {
      this.map.easeTo({ center: [minX, minY], zoom: options.pointZoom ?? 11, duration: options.duration ?? 700 });
      return;
    }
    this.map.fitBounds([[minX, minY], [maxX, maxY]], {
      padding: options.padding ?? 56,
      maxZoom: options.maxZoom ?? 15,
      duration: options.duration ?? 700,
    });
  }

  /** Swap the basemap, keeping all data layers. */
  setBasemap(key) {
    if (!BASEMAPS[key] || !this.map) return;
    this.basemapKey = key;
    const layers = [...this.rendered.values()].map((e) => e.layer);
    this.rendered.clear();
    this.ready = false;
    this.map.setStyle(basemapStyle(key));
    this.map.once('styledata', () => {
      this.ready = true;
      for (const layer of layers) {
        if (layer.type === 'raster') this._addRasterNow(layer);
        else this._addLayerNow(layer);
      }
      if (this.compare.active) this._applyClips();
      const pending = this.queue.splice(0);
      for (const fn of pending) {
        // Each task stands alone: a layer that fails to draw must not strand
        // the layers queued behind it.
        try {
          fn();
        } catch (err) {
          console.error('[map-manager] queued task failed', err);
        }
      }
    });
  }

  // ── Symbology ───────────────────────────────────────────────────────

  /**
   * Paint values for a style, with the diagnostic dimming folded in so the
   * same numbers are used whether a layer is being created, restyled or
   * dimmed behind an integrity highlight.
   */
  _paintValues(style = {}) {
    const dim = this.diagnosticMode ? 0.35 : 1;
    const opacity = style.opacity ?? 0.8;
    const pointRadius = style.pointRadius ?? 4.5;
    return {
      color: colorExpression(style),
      fillOpacity: (style.fillEnabled === false ? 0 : opacity * FILL_OPACITY_RATIO) * dim,
      lineOpacity: opacity * (this.diagnosticMode ? 0.5 : 1),
      circleOpacity: opacity * dim,
      strokeWidth: style.strokeWidth ?? 1.6,
      outlineColor: style.outlineColor || '#080d13',
      dash: style.dashed ? [2.4, 1.6] : null,
      circleRadius: [
        'interpolate', ['linear'], ['zoom'],
        2, Math.max(1.5, pointRadius * 0.55),
        8, pointRadius,
        14, pointRadius * 1.5,
      ],
    };
  }

  /** Repaint one layer from its current symbology. */
  applyStyle(layerId) {
    const rasterEntry = this.rendered.get(layerId);
    if (rasterEntry && rasterEntry.kind === 'raster') return;
    this.whenReady(() => {
      const entry = this.rendered.get(layerId);
      if (!entry) return;
      const paint = this._paintValues(entry.layer.style || {});

      for (const id of entry.maplibreLayerIds) {
        if (!this.map.getLayer(id)) continue;
        const kind = id.slice(id.lastIndexOf('-') + 1);
        switch (kind) {
          case 'fill':
            this.map.setPaintProperty(id, 'fill-color', paint.color);
            this.map.setPaintProperty(id, 'fill-opacity', paint.fillOpacity);
            break;
          case 'outline':
            this.map.setPaintProperty(id, 'line-color', paint.color);
            this.map.setPaintProperty(id, 'line-width', paint.strokeWidth + 0.4);
            this.map.setPaintProperty(id, 'line-dasharray', paint.dash || null);
            this.map.setPaintProperty(id, 'line-opacity', paint.lineOpacity);
            break;
          case 'line':
            this.map.setPaintProperty(id, 'line-color', paint.color);
            this.map.setPaintProperty(id, 'line-width', paint.strokeWidth);
            this.map.setPaintProperty(id, 'line-dasharray', paint.dash || null);
            this.map.setPaintProperty(id, 'line-opacity', paint.lineOpacity);
            break;
          case 'circle':
            this.map.setPaintProperty(id, 'circle-color', paint.color);
            this.map.setPaintProperty(id, 'circle-opacity', paint.circleOpacity);
            this.map.setPaintProperty(id, 'circle-radius', paint.circleRadius);
            this.map.setPaintProperty(id, 'circle-stroke-color', paint.outlineColor);
            break;
          default:
            break;
        }
      }
    });
  }

  /** Repaint every layer — used when diagnostic dimming turns on or off. */
  applyAllStyles() {
    for (const layerId of this.rendered.keys()) this.applyStyle(layerId);
  }

  // ── Emphasis (Data Explorer) ────────────────────────────────────────

  /**
   * A light, momentary outline of one feature — the table's pointer. It is
   * deliberately plainer than the diagnostic overlay: no hatch, no pulse.
   */
  emphasizeFeature(layerId, featureIndex, options = {}) {
    this.whenReady(() => {
      const data = getLayerData(layerId);
      const feature = data && data.features && data.features[featureIndex];
      if (!feature || !feature.geometry) return;

      if (!this.map.getSource(EMPH.source)) {
        this.map.addSource(EMPH.source, {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
      }
      this.map.getSource(EMPH.source).setData({
        type: 'FeatureCollection',
        features: diagnosticParts(feature.geometry),
      });

      if (!this.map.getLayer(EMPH.line)) {
        this.map.addLayer({
          id: EMPH.line,
          type: 'line',
          source: EMPH.source,
          filter: ['==', ['get', 'role'], 'outline'],
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-color': EMPHASIS_COLOR, 'line-width': 2.2, 'line-opacity': 0.95 },
        });
      }
      if (!this.map.getLayer(EMPH.point)) {
        this.map.addLayer({
          id: EMPH.point,
          type: 'circle',
          source: EMPH.source,
          filter: ['==', ['get', 'role'], 'point'],
          paint: {
            'circle-radius': 8,
            'circle-color': 'rgba(0,0,0,0)',
            'circle-stroke-color': EMPHASIS_COLOR,
            'circle-stroke-width': 2,
          },
        });
      }

      this.emphasis = { layerId, featureIndex };
      if (options.fit) this.zoomToFeature(layerId, featureIndex, options);
    });
  }

  clearEmphasis() {
    if (!this.map) return;
    for (const id of [EMPH.line, EMPH.point]) {
      if (this.map.getLayer(id)) this.map.removeLayer(id);
    }
    this.emphasis = null;
  }

  // ── Diagnostic overlay ──────────────────────────────────────────────

  /**
   * Diagnostic mode dims the ordinary cartography so flagged geometry reads
   * first, and hands feature clicks to the Integrity panel.
   */
  setDiagnosticMode(on) {
    this.diagnosticMode = !!on;
    this.whenReady(() => {
      this.applyAllStyles();
      if (!this.diagnosticMode) this.clearHighlight();
      else this.clearEmphasis();
    });
  }

  /**
   * Mark one feature as the subject of a diagnostic, and optionally the exact
   * positions that triggered it.
   *
   * The geometry is copied into the overlay's own source rather than filtered
   * out of the layer's: MapLibre discards some of the very geometry this panel
   * exists to show (a symmetric bowtie has zero net area and never reaches a
   * tile), and rings are redrawn as lines so a broken ring still outlines.
   *
   * @param {string} layerId   registry layer id
   * @param {number} featureIndex index into the layer's FeatureCollection
   * @param {{severity?:string, coordinates?:Array, zoom?:boolean}} [options]
   */
  highlightFeature(layerId, featureIndex, options = {}) {
    this.whenReady(() => {
      const data = getLayerData(layerId);
      const feature = data && data.features && data.features[featureIndex];
      if (!feature || !feature.geometry) return;

      const severity = options.severity || 'error';
      const color = DIAGNOSTIC_COLORS[severity] || DIAGNOSTIC_COLORS.error;

      this._removeDiagnosticLayers();
      this._ensureHatch(severity, color);
      this._ensureDiagnosticSources();

      this.map.getSource(DIAG.featureSource).setData({
        type: 'FeatureCollection',
        features: diagnosticParts(feature.geometry),
      });

      const roleIs = (role) => ['==', ['get', 'role'], role];

      // hatched interior — a pattern, not a flat wash
      this.map.addLayer({
        id: DIAG.fill,
        type: 'fill',
        source: DIAG.featureSource,
        filter: roleIs('fill'),
        paint: { 'fill-pattern': `geolens-hatch-${severity}`, 'fill-opacity': 0.9 },
      });

      // pulsing dashed halo around every ring or line of the feature
      this.map.addLayer({
        id: DIAG.halo,
        type: 'line',
        source: DIAG.featureSource,
        filter: roleIs('outline'),
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': color,
          'line-width': 6,
          'line-opacity': 0.45,
          'line-dasharray': [1.4, 1.4],
        },
      });

      // crisp core stroke so the shape stays readable under the pulse
      this.map.addLayer({
        id: DIAG.core,
        type: 'line',
        source: DIAG.featureSource,
        filter: roleIs('outline'),
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': color, 'line-width': 1.4, 'line-opacity': 1 },
      });

      // flagged point features
      this.map.addLayer({
        id: DIAG.point,
        type: 'circle',
        source: DIAG.featureSource,
        filter: roleIs('point'),
        paint: {
          'circle-radius': 9,
          'circle-color': 'rgba(0,0,0,0)',
          'circle-stroke-color': color,
          'circle-stroke-width': 2.5,
          'circle-stroke-opacity': 0.9,
        },
      });

      // the exact offending vertices
      const coordinates = (options.coordinates || []).filter(
        (c) => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]),
      );
      this.map.getSource(DIAG.vertexSource).setData({
        type: 'FeatureCollection',
        features: coordinates.map((c) => ({
          type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [c[0], c[1]] },
        })),
      });
      this.map.addLayer({
        id: DIAG.vertices,
        type: 'circle',
        source: DIAG.vertexSource,
        paint: {
          'circle-radius': 5,
          'circle-color': color,
          'circle-stroke-color': '#080d13',
          'circle-stroke-width': 1.5,
        },
      });

      this.highlight = { layerId, featureIndex, severity, color, vertices: coordinates.length };
      this._startPulse();

      if (options.zoom !== false) this.zoomToFeature(layerId, featureIndex, options);
    });
  }

  /** Drop the overlay and stop the animation. */
  clearHighlight() {
    this._stopPulse();
    this._removeDiagnosticLayers();
    this.highlight = null;
  }

  /** Zoom to one feature of a layer. */
  zoomToFeature(layerId, featureIndex, options = {}) {
    this.whenReady(() => {
      const data = getLayerData(layerId);
      const feature = data && data.features && data.features[featureIndex];
      if (!feature) return;
      const bbox = options.coordinates && options.coordinates.length
        ? bboxOfPositions(options.coordinates)
        : bboxFromGeoJson(feature);
      if (bbox) this._fitBbox(bbox, { padding: 110, maxZoom: 17, pointZoom: 15, ...options });
    });
  }

  _ensureDiagnosticSources() {
    const empty = { type: 'FeatureCollection', features: [] };
    for (const id of [DIAG.featureSource, DIAG.vertexSource]) {
      if (!this.map.getSource(id)) this.map.addSource(id, { type: 'geojson', data: empty });
    }
  }

  _removeDiagnosticLayers() {
    for (const id of [DIAG.fill, DIAG.halo, DIAG.core, DIAG.point, DIAG.vertices]) {
      if (this.map && this.map.getLayer(id)) this.map.removeLayer(id);
    }
  }

  /** A diagonal hatch image, drawn once per severity. */
  _ensureHatch(severity, color) {
    const name = `geolens-hatch-${severity}`;
    if (this.hatchImages.has(name) || this.map.hasImage(name)) {
      this.hatchImages.add(name);
      return;
    }
    const size = 16;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, size, size);
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = 2;
    for (let offset = -size; offset < size * 2; offset += 6) {
      ctx.beginPath();
      ctx.moveTo(offset, 0);
      ctx.lineTo(offset + size, size);
      ctx.stroke();
    }
    this.map.addImage(name, ctx.getImageData(0, 0, size, size), { pixelRatio: 2 });
    this.hatchImages.add(name);
  }

  /**
   * MapLibre expressions cannot read the clock, so the pulse is driven here:
   * halo width and opacity breathe, vertex markers throb in counter-phase.
   */
  _startPulse() {
    this._stopPulse();
    const started = performance.now();
    const step = (now) => {
      if (!this.map || !this.highlight) return;
      const t = (now - started) / 1000;
      const wave = (Math.sin(t * 2.4) + 1) / 2;          // 0 … 1
      if (this.map.getLayer(DIAG.halo)) {
        this.map.setPaintProperty(DIAG.halo, 'line-width', 4 + wave * 5);
        this.map.setPaintProperty(DIAG.halo, 'line-opacity', 0.25 + wave * 0.45);
      }
      if (this.map.getLayer(DIAG.vertices)) {
        this.map.setPaintProperty(DIAG.vertices, 'circle-radius', 4.5 + (1 - wave) * 3);
      }
      if (this.map.getLayer(DIAG.point)) {
        this.map.setPaintProperty(DIAG.point, 'circle-radius', 8 + wave * 5);
        this.map.setPaintProperty(DIAG.point, 'circle-stroke-opacity', 0.55 + wave * 0.45);
      }
      this.pulseFrame = requestAnimationFrame(step);
    };
    this.pulseFrame = requestAnimationFrame(step);
  }

  _stopPulse() {
    if (this.pulseFrame) cancelAnimationFrame(this.pulseFrame);
    this.pulseFrame = null;
  }

  resize() {
    if (this.map) this.map.resize();
  }

  /** Tear down (used by tests and future hot reloads). */
  destroy() {
    this._destroySwipe();
    this.endPick();
    if (this.resizeObserver) this.resizeObserver.disconnect();
    if (this.map) this.map.remove();
    this.map = null;
    this.ready = false;
    this.rendered.clear();
  }
}

/**
 * MapLibre needs a feature id to filter on. Index-as-id is assigned on a
 * shallow copy so the registry's own GeoJSON — what Fix & Export writes out —
 * is never touched.
 */
function withFeatureIds(data) {
  if (!data || data.type !== 'FeatureCollection' || !Array.isArray(data.features)) return data;
  return {
    ...data,
    features: data.features.map((feature, index) => (
      feature && typeof feature === 'object' ? { ...feature, id: index } : feature
    )),
  };
}

/**
 * Split a geometry into the pieces the overlay draws: the polygon itself for
 * the hatch, every ring and line re-expressed as lines for the outline, and
 * any point positions for the marker. Rings are left exactly as authored, so
 * an unclosed ring still reads as unclosed.
 */
/**
 * Fill/line/circle colour for a style: a constant, or a match expression over
 * the categorical field. Values are compared as strings so numeric and text
 * categories behave the same.
 */
function colorExpression(style = {}) {
  const fallback = style.color || '#3ccfbb';
  if (style.mode !== 'categorical' || !style.categoryField) return fallback;

  const categories = (style.categories || []).filter((c) => c && c.value !== undefined);
  if (!categories.length) return fallback;

  const pairs = [];
  for (const category of categories) {
    pairs.push(String(category.value), category.color || fallback);
  }
  return ['match', ['to-string', ['get', style.categoryField]], ...pairs, style.otherColor || '#6b7b8d'];
}

function diagnosticParts(geometry) {
  const features = [];
  const lines = [];
  const points = [];

  eachPart(geometry, (part) => {
    if (part.kind === 'point') {
      for (const position of part.positions) if (Array.isArray(position)) points.push(position);
    } else if (part.positions.length >= 2) {
      lines.push(part.positions);
    }
  });

  if (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon') {
    features.push({ type: 'Feature', properties: { role: 'fill' }, geometry });
  }
  if (lines.length) {
    features.push({
      type: 'Feature',
      properties: { role: 'outline' },
      geometry: { type: 'MultiLineString', coordinates: lines },
    });
  }
  if (points.length) {
    features.push({
      type: 'Feature',
      properties: { role: 'point' },
      geometry: { type: 'MultiPoint', coordinates: points },
    });
  }
  return features;
}

function bboxOfPositions(positions) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of positions) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Single instance shared by the app. */
export const mapManager = new MapManager();

/** Custom clip layers are named from the registry id they belong to. */
const CLIP_PREFIX = 'geolens-clip-';

/** The measuring overlay: one source, drawn above everything else. */
const MEASURE_SOURCE = 'geolens-measure';
const MEASURE_COLOR = '#dd6fd6';

/** @returns {number} value clamped to 0..1 */
function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

// ── Raster compositing ──────────────────────────────────────────────────────

/** A comparable snapshot of render options, for skipping redundant redraws. */
function renderKey(render = {}) {
  try {
    return JSON.stringify([
      render.mode, render.band, render.bands, render.stretch,
      render.ramp, render.opacity, render.index, render.indexRamp, render.indexStretch,
    ]);
  } catch (err) {
    return Math.random().toString(36);   // never equal: redraw rather than skip
  }
}

/**
 * Colour ramps for single-band display, as 256-entry lookup tables.
 *
 * Viridis is the default for a reason: it is perceptually uniform, so equal
 * steps in pixel value look like equal steps in colour, and it survives
 * greyscale printing and the common forms of colour blindness. Grey is kept
 * because for a single band it is the honest default — no colour implies a
 * classification that isn't there.
 */
const RAMP_ANCHORS = {
  // Index ramps. NDVI diverges because its zero means something — bare ground
  // between water below and vegetation above — so white is pinned there
  // rather than drifting to the middle of whatever range is on display.
  ndvi: [
    [94, 60, 24], [140, 98, 57], [193, 154, 107], [229, 206, 170],
    [247, 247, 243], [182, 215, 168], [109, 179, 102], [49, 136, 62], [14, 82, 38],
  ],
  ndwi: [
    [166, 138, 100], [202, 183, 148], [225, 219, 196], [176, 206, 214],
    [104, 168, 201], [45, 116, 178], [16, 62, 125],
  ],
  ndbi: [
    [37, 78, 134], [70, 136, 178], [146, 197, 206], [240, 231, 184],
    [240, 179, 97], [217, 112, 57], [162, 48, 40],
  ],
  viridis: [
    [68, 1, 84], [72, 40, 120], [62, 74, 137], [49, 104, 142], [38, 130, 142],
    [31, 158, 137], [53, 183, 121], [109, 205, 89], [180, 222, 44], [253, 231, 37],
  ],
  magma: [
    [0, 0, 4], [28, 16, 68], [79, 18, 123], [129, 37, 129], [181, 54, 122],
    [229, 80, 100], [251, 135, 97], [254, 194, 135], [252, 253, 191],
  ],
  inferno: [
    [0, 0, 4], [31, 12, 72], [85, 15, 109], [136, 34, 106], [186, 54, 85],
    [227, 89, 51], [249, 140, 10], [249, 201, 50], [252, 255, 164],
  ],
};

const rampCache = new Map();

export function colorRamp(name) {
  if (name === 'gray' || !RAMP_ANCHORS[name]) return null;
  if (rampCache.has(name)) return rampCache.get(name);

  const anchors = RAMP_ANCHORS[name];
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i += 1) {
    const t = (i / 255) * (anchors.length - 1);
    const lo = Math.floor(t);
    const hi = Math.min(anchors.length - 1, lo + 1);
    const f = t - lo;
    for (let c = 0; c < 3; c += 1) {
      lut[i * 3 + c] = Math.round(anchors[lo][c] + (anchors[hi][c] - anchors[lo][c]) * f);
    }
  }
  rampCache.set(name, lut);
  return lut;
}

/** Ramps offered for plain single-band display. */
export const RAMP_NAMES = ['gray', 'viridis', 'magma', 'inferno'];

/** Ramps whose midpoint is anchored at zero rather than mid-range. */
const DIVERGING_RAMPS = new Set(['ndvi']);

/** A CSS gradient for a ramp, for legends and swatches. */
export function rampGradient(name) {
  const anchors = RAMP_ANCHORS[name];
  if (!anchors) return 'linear-gradient(90deg,#000,#fff)';
  const stops = anchors.map((c, i) => (
    `rgb(${c[0]},${c[1]},${c[2]}) ${((i / (anchors.length - 1)) * 100).toFixed(1)}%`
  ));
  return `linear-gradient(90deg,${stops.join(',')})`;
}

/** Clamp a band value into 0–255 for the given display range. */
function scaler(min, max) {
  const span = max - min;
  if (!Number.isFinite(span) || span === 0) {
    // A flat band: show it mid-grey rather than as a divide-by-zero.
    return () => 128;
  }
  const k = 255 / span;
  return (v) => {
    const scaled = (v - min) * k;
    return scaled <= 0 ? 0 : scaled >= 255 ? 255 : scaled;
  };
}

function rangeFor(render, bandIndex, fallbackBands) {
  const entry = render.stretch && render.stretch[bandIndex];
  if (entry && Number.isFinite(entry.min) && Number.isFinite(entry.max)) return entry;
  const band = fallbackBands && fallbackBands[bandIndex];
  if (band) return { min: band.min, max: band.max };
  return { min: 0, max: 255 };
}

/**
 * Composite band data into a canvas: one band through a ramp, or three bands
 * as RGB. Nodata and non-finite pixels are written transparent, so the
 * basemap shows through the raster's blank edges instead of a black frame.
 *
 * @param {HTMLCanvasElement} canvas sized to the raster
 * @param {{width,height,bands,nodata}} raster
 * @param {{mode,band,bands,stretch,ramp}} render
 */
export function renderRasterToCanvas(canvas, raster, render = {}) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const { width, height, bands } = raster;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;

  const pixels = width * height;
  const image = ctx.createImageData(width, height);
  const out = image.data;
  const nodata = raster.nodata;
  const hasNodata = nodata !== null && nodata !== undefined && Number.isFinite(nodata);

  const indexResult = render.mode === 'index' && raster.indices
    ? raster.indices[render.index]
    : null;
  const mode = indexResult ? 'index'
    : render.mode === 'rgb' && bands.length >= 2 ? 'rgb'
    : 'single';

  if (mode === 'index') {
    // Index values are already physically meaningful, so the display range is
    // the only decision left. NaN — nodata, or a zero denominator — is drawn
    // transparent: an invalid pixel must not read as a value.
    const values = indexResult.values;
    const range = render.indexStretch
      && Number.isFinite(render.indexStretch.min) && Number.isFinite(render.indexStretch.max)
      ? render.indexStretch
      : { min: indexResult.min, max: indexResult.max };
    const lut = colorRamp(render.indexRamp || 'viridis') || colorRamp('viridis');
    const diverging = DIVERGING_RAMPS.has(render.indexRamp);
    const low = Math.min(range.min, range.max);
    const high = Math.max(range.min, range.max);
    const span = high - low;
    const negativeSpan = Math.max(1e-9, -Math.min(low, -1e-9));
    const positiveSpan = Math.max(1e-9, Math.max(high, 1e-9));

    for (let i = 0, p = 0; i < pixels; i += 1, p += 4) {
      const v = values[i];
      if (!Number.isFinite(v)) { out[p + 3] = 0; continue; }

      let t;
      if (diverging) {
        t = v >= 0 ? 0.5 + 0.5 * (v / positiveSpan) : 0.5 - 0.5 * (v / -negativeSpan);
      } else {
        t = span === 0 ? 0.5 : (v - low) / span;
      }
      t = t <= 0 ? 0 : t >= 1 ? 1 : t;

      const slot = Math.round(t * 255) * 3;
      out[p] = lut[slot];
      out[p + 1] = lut[slot + 1];
      out[p + 2] = lut[slot + 2];
      out[p + 3] = 255;
    }
  } else if (mode === 'rgb') {
    const picks = (render.bands || [0, 1, 2]).map((i) => Math.min(bands.length - 1, Math.max(0, i | 0)));
    const [rB, gB, bB] = picks.map((i) => bands[i]);
    const [rR, gR, bR] = picks.map((i) => rangeFor(render, i, raster.stats));
    const rScale = scaler(rR.min, rR.max);
    const gScale = scaler(gR.min, gR.max);
    const bScale = scaler(bR.min, bR.max);

    for (let i = 0, p = 0; i < pixels; i += 1, p += 4) {
      const rv = rB[i];
      const gv = gB[i];
      const bv = bB[i];
      const blank = (!Number.isFinite(rv) && !Number.isFinite(gv) && !Number.isFinite(bv))
        || (hasNodata && rv === nodata && gv === nodata && bv === nodata);
      if (blank) { out[p + 3] = 0; continue; }
      out[p] = rScale(rv);
      out[p + 1] = gScale(gv);
      out[p + 2] = bScale(bv);
      out[p + 3] = 255;
    }
  } else {
    const index = Math.min(bands.length - 1, Math.max(0, (render.band ?? 0) | 0));
    const values = bands[index];
    const range = rangeFor(render, index, raster.stats);
    const scale = scaler(range.min, range.max);
    const lut = colorRamp(render.ramp || 'gray');

    for (let i = 0, p = 0; i < pixels; i += 1, p += 4) {
      const v = values[i];
      if (!Number.isFinite(v) || (hasNodata && v === nodata)) { out[p + 3] = 0; continue; }
      const g = scale(v);
      if (lut) {
        const slot = (g | 0) * 3;
        out[p] = lut[slot];
        out[p + 1] = lut[slot + 1];
        out[p + 2] = lut[slot + 2];
      } else {
        out[p] = g;
        out[p + 1] = g;
        out[p + 2] = g;
      }
      out[p + 3] = 255;
    }
  }

  ctx.putImageData(image, 0, 0);
  return image;
}
