/**
 * main.js — boot sequence.
 *
 * Load order matters and is set in index.html: this module runs *before* the
 * Alpine CDN bundle (both are deferred, so they execute in document order).
 * That lets us register the store, the panel components and the panel markup
 * inside the `alpine:init` hook, which Alpine fires before it walks the DOM.
 */

import { registerAppState, PANELS } from './app-state.js';
import { mapManager } from './map/map-manager.js';

import layerList from './ui/layer-list.js';
import landing from './ui/landing.js';
import { icon, wordmark } from './ui/icons.js';

import dataExplorerPanel from './ui/panel-data-explorer.js';
import integrityPanel from './ui/panel-integrity.js';
import eoExplorerPanel from './ui/panel-eo-explorer.js';
import spatialAnalysisPanel from './ui/panel-spatial-analysis.js';

import * as vectorLoader from './core/vector-loader.js';
import * as crsUtils from './core/crs-utils.js';
import * as geometryValidator from './core/geometry-validator.js';
import * as attributes from './core/attributes.js';
import * as rasterLoader from './core/raster-loader.js';
import * as ingest from './core/ingest.js';
import * as spectralIndices from './core/spectral-indices.js';
import * as spatialOps from './core/spatial-ops.js';
import { runDiagnostics } from './ui/panel-integrity.js';

export const VERSION = '0.8.0';

const PANEL_MODULES = [dataExplorerPanel, integrityPanel, eoExplorerPanel, spatialAnalysisPanel];

/** Parts of the shell around the panels: always present, panel-independent. */
const SHELL_MODULES = [layerList, landing];

/**
 * Marks the shell and the shared components draw. They live on the store so
 * that index.html — which cannot import anything — can render them with
 * x-html, and so there is one copy of each rather than one per panel.
 */
function iconSet() {
  return {
    wordmark: wordmark(),
    eye: icon('eye'),
    eyeOff: icon('eyeOff'),
    target: icon('target'),
    trash: icon('trash'),
    alert: icon('alert'),
    check: icon('check'),
    upload: icon('upload'),
    uploadLarge: icon('upload', 'h-7 w-7', 1.4),
    download: icon('download'),
    layers: icon('layers'),
    chevron: icon('chevron'),
  };
}

/** Warn loudly (console + banner) if a CDN dependency did not arrive. */
function checkDependencies() {
  const missing = [
    ['MapLibre GL JS', 'maplibregl'],
    ['PapaParse', 'Papa'],
    ['shpjs', 'shp'],
    ['Turf.js', 'turf'],
    ['proj4js', 'proj4'],
  ].filter(([, global]) => !window[global]).map(([name]) => name);

  if (missing.length) {
    console.error('[GeoLens] missing dependencies:', missing.join(', '));
    const banner = document.createElement('div');
    banner.className = 'fixed inset-x-0 top-0 z-50 bg-rose-600 px-4 py-2 text-center text-xs text-white';
    banner.textContent = `GeoLens could not load: ${missing.join(', ')}. Check your network connection and reload.`;
    document.body.prepend(banner);
  }
  return missing;
}

/** Inject each panel's markup into its sidebar mount point. */
function mountPanels() {
  for (const panel of PANEL_MODULES) {
    const mount = document.querySelector(`[data-panel-mount="${panel.id}"]`);
    if (!mount) {
      console.warn(`[GeoLens] no mount point for panel "${panel.id}"`);
      continue;
    }
    mount.innerHTML = panel.template();
  }
  for (const part of SHELL_MODULES) {
    const mount = document.querySelector(`[data-shell-mount="${part.id}"]`);
    if (!mount) {
      console.warn(`[GeoLens] no mount point for "${part.id}"`);
      continue;
    }
    mount.innerHTML = part.template();
  }
}

function boot(Alpine) {
  const store = registerAppState(Alpine);

  // index.html has already put the stored theme on <html> to avoid a flash;
  // this is the store catching up with what the page is already showing.
  try {
    store.setTheme(localStorage.getItem('geolens.theme') === 'light' ? 'light' : 'dark');
  } catch (err) { /* private mode */ }

  // Markup the shell needs before Alpine walks the DOM.
  store.icons = iconSet();
  for (const panel of store.panels) panel.iconSvg = icon(panel.icon, 'h-3.5 w-3.5', 1.55);

  for (const panel of PANEL_MODULES) panel.register(Alpine, store);
  for (const part of SHELL_MODULES) part.register(Alpine, store);

  /**
   * The sidebar's drag handle. Pointer capture keeps the drag alive when the
   * cursor crosses the map, and a synthetic pointer that cannot be captured
   * is not a reason to fail.
   */
  Alpine.data('sidebarResize', () => ({
    dragging: false,
    startX: 0,
    startWidth: 0,
    begin(event) {
      this.dragging = true;
      this.startX = event.clientX;
      this.startWidth = store.sidebarWidth;
      try { event.target.setPointerCapture(event.pointerId); } catch (err) { /* no capture */ }
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
    },
    move(event) {
      if (!this.dragging) return;
      store.setSidebarWidth(this.startWidth + (event.clientX - this.startX));
    },
    end() {
      if (!this.dragging) return;
      this.dragging = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    },
  }));
  mountPanels();

  // The map renders off registry events, so bind before the map exists —
  // anything added early is queued until the style has loaded.
  mapManager.bindRegistry(store);

  const container = document.getElementById('map');
  if (container) {
    mapManager.init(container, { center: [8, 30], zoom: 1.6 });
  } else {
    console.error('[GeoLens] no #map container found');
  }

  // Debug / test surface. Handy in the console; later phases can lean on it.
  window.GeoLens = {
    version: VERSION,
    store,
    mapManager,
    panels: PANELS,
    core: { vectorLoader, crsUtils, geometryValidator, attributes, rasterLoader, ingest, spectralIndices, spatialOps },
    runDiagnostics: (layerId) => runDiagnostics(store, store.getLayer(layerId)),
    /** Load a File exactly as the Data Explorer does (validate → parse → add). */
    async loadFile(file) {
      const { geojson, metadata } = await vectorLoader.loadVectorFile(file);
      const layer = store.addLayer({ name: file.name, type: 'vector', data: geojson, metadata });
      mapManager.fitToLayer(layer.id);
      return layer;
    },
  };

  console.info(`[GeoLens] ${VERSION} ready`);
}

document.addEventListener('alpine:init', () => {
  checkDependencies();
  boot(window.Alpine);
});

// Alpine already running (e.g. re-executed module): boot immediately.
if (window.Alpine && window.Alpine.version && window.Alpine.store) {
  try {
    boot(window.Alpine);
  } catch (err) {
    console.error('[GeoLens] late boot failed', err);
  }
}
