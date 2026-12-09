/**
 * map-manager.js — the only module that talks to MapLibre.
 *
 * It renders layers *from* the app-state registry; it never owns layer data.
 * Registry events (layer:add / layer:remove / layer:visibility) drive it, so
 * any panel that mutates the registry updates the map for free.
 */

import { getLayerData } from '../app-state.js';
import { renderKindsFor } from '../core/geometry-validator.js';

/**
 * Free raster basemaps. Both need attribution (set below) and are fine for
 * development; swap in a keyed provider (MapTiler, Stadia) for production use.
 */
export const BASEMAPS = {
  osm: {
    label: 'OpenStreetMap',
    tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
    maxzoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    backgroundColor: '#0b0f14',
    rasterOpacity: 1,
  },
  satellite: {
    label: 'Esri World Imagery',
    tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
    maxzoom: 19,
    attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics',
    backgroundColor: '#0b0f14',
    rasterOpacity: 1,
  },
};

export const DEFAULT_BASEMAP = 'osm';

const SOURCE_PREFIX = 'geolens-src-';
const LAYER_PREFIX = 'geolens-lyr-';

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
      { id: 'background', type: 'background', paint: { 'background-color': basemap.backgroundColor || '#0b0f14' } },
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

    this.map.on('load', () => {
      this.ready = true;
      this.map.resize();
      const pending = this.queue.splice(0);
      for (const fn of pending) fn();
    });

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
    store.subscribe((event, layer) => {
      if (event === 'layer:add') this.addLayer(layer);
      else if (event === 'layer:remove') this.removeLayer(layer.id);
      else if (event === 'layer:visibility') this.setVisibility(layer.id, layer.visible);
    });
    // Render anything already in the registry (e.g. after a hot reload).
    for (const layer of store.layers) this.addLayer(layer);
  }

  /**
   * Add a vector layer from the registry.
   * @param {{id,name,type,metadata,style,visible}} layer
   */
  addLayer(layer) {
    if (!layer || layer.type !== 'vector') return;
    this.whenReady(() => this._addLayerNow(layer));
  }

  _addLayerNow(layer) {
    if (!this.map || this.rendered.has(layer.id)) return;

    const data = getLayerData(layer.id) || layer.data;
    if (!data) return;

    const sourceId = this.sourceId(layer.id);
    if (!this.map.getSource(sourceId)) {
      this.map.addSource(sourceId, { type: 'geojson', data });
    }

    const style = layer.style || {};
    const color = style.color || '#38bdf8';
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
        paint: { 'fill-color': color, 'fill-opacity': style.fillOpacity ?? 0.35 },
      });
    }
    if (kinds.includes('outline')) {
      push({
        id: `${LAYER_PREFIX}${layer.id}-outline`,
        type: 'line',
        source: sourceId,
        filter: ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false],
        layout: { visibility, 'line-join': 'round' },
        paint: { 'line-color': color, 'line-width': (style.lineWidth ?? 1.6) + 0.4, 'line-opacity': 0.95 },
      });
    }
    if (kinds.includes('line')) {
      push({
        id: `${LAYER_PREFIX}${layer.id}-line`,
        type: 'line',
        source: sourceId,
        filter: ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false],
        layout: { visibility, 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': color, 'line-width': style.lineWidth ?? 1.8 },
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
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 2, 2.5, 8, style.circleRadius ?? 4.5, 14, 7],
          'circle-color': color,
          'circle-opacity': 0.85,
          'circle-stroke-color': style.outlineColor || '#0b0f14',
          'circle-stroke-width': 1,
        },
      });
    }

    this.rendered.set(layer.id, { layer, maplibreLayerIds: added });
    for (const id of added) this._attachInspect(id, layer);
  }

  /** Click a feature to inspect its attributes. */
  _attachInspect(maplibreLayerId, layer) {
    this.map.on('click', maplibreLayerId, (event) => {
      const feature = event.features && event.features[0];
      if (!feature) return;
      const props = feature.properties || {};
      const rows = Object.keys(props).slice(0, 12).map((key) => {
        const value = props[key] === null || props[key] === '' ? '—' : String(props[key]);
        return `<tr><td style="padding:1px 8px 1px 0;color:#94a3b8;white-space:nowrap">${escapeHtml(key)}</td>`
             + `<td style="padding:1px 0;color:#e2e8f0">${escapeHtml(value.slice(0, 80))}</td></tr>`;
      }).join('');

      this.popup
        .setLngLat(event.lngLat)
        .setHTML(
          `<div style="font:12px/1.5 ui-sans-serif,system-ui,sans-serif;color:#e2e8f0">
             <div style="font-weight:600;margin-bottom:4px">${escapeHtml(layer.name)}</div>
             <div style="color:#64748b;margin-bottom:6px">${escapeHtml(feature.geometry ? feature.geometry.type : '')}</div>
             ${rows ? `<table style="border-collapse:collapse">${rows}</table>` : '<em style="color:#64748b">No attributes</em>'}
           </div>`,
        )
        .addTo(this.map);
    });

    this.map.on('mouseenter', maplibreLayerId, () => { this.map.getCanvas().style.cursor = 'pointer'; });
    this.map.on('mouseleave', maplibreLayerId, () => { this.map.getCanvas().style.cursor = ''; });
  }

  /** Remove a layer and its source by registry id. */
  removeLayer(id) {
    this.whenReady(() => {
      const entry = this.rendered.get(id);
      if (!entry) return;
      for (const maplibreLayerId of entry.maplibreLayerIds) {
        if (this.map.getLayer(maplibreLayerId)) this.map.removeLayer(maplibreLayerId);
      }
      const sourceId = this.sourceId(id);
      if (this.map.getSource(sourceId)) this.map.removeSource(sourceId);
      this.rendered.delete(id);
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
      if (source && data) source.setData(data);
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
    const [minX, minY, maxX, maxY] = bbox;
    if (![minX, minY, maxX, maxY].every(Number.isFinite)) return;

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
      for (const layer of layers) this._addLayerNow(layer);
      const pending = this.queue.splice(0);
      for (const fn of pending) fn();
    });
  }

  resize() {
    if (this.map) this.map.resize();
  }

  /** Tear down (used by tests and future hot reloads). */
  destroy() {
    if (this.resizeObserver) this.resizeObserver.disconnect();
    if (this.map) this.map.remove();
    this.map = null;
    this.ready = false;
    this.rendered.clear();
  }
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
