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

export const VERSION = '0.7.0-phase7';

const PANEL_MODULES = [dataExplorerPanel, integrityPanel, eoExplorerPanel, spatialAnalysisPanel];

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
}

function boot(Alpine) {
  const store = registerAppState(Alpine);

  for (const panel of PANEL_MODULES) panel.register(Alpine, store);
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
