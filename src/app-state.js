/**
 * app-state.js — the spine of GeoLens.
 *
 * A single Alpine store ('app') owns the shared layer registry. Every panel
 * (now and in later phases) reads layers from here and never keeps its own copy.
 *
 * Reactivity note: parsed GeoJSON can be tens of megabytes. Alpine (Vue
 * reactivity) proxies object properties lazily, so holding `data` on a layer is
 * cheap *as long as nothing iterates it through the store proxy*. Anything that
 * walks the whole FeatureCollection (the map renderer, future analysis ops)
 * should take the raw object via `getLayerData(id)` instead of `layer.data`.
 */

export const PANELS = [
  { id: 'data',      label: 'Data Explorer',    enabled: true  },
  { id: 'integrity', label: 'Integrity',        enabled: true  },
  { id: 'eo',        label: 'EO Explorer',      enabled: false },
  { id: 'spatial',   label: 'Spatial Analysis', enabled: false },
];

/** Qualitative palette — colour-blind-safe ordering, cycled per layer. */
const PALETTE = [
  '#38bdf8', // sky
  '#fb923c', // orange
  '#a78bfa', // violet
  '#34d399', // emerald
  '#f472b6', // pink
  '#facc15', // amber
  '#60a5fa', // blue
  '#f87171', // red
];

/** Raw (non-proxied) layer payloads, keyed by layer id. */
const rawData = new Map();

/** Raw parsed GeoJSON for a layer — never a reactive proxy. */
export function getLayerData(id) {
  return rawData.get(id) || null;
}

let idSeq = 0;
const nextId = () => `layer-${Date.now().toString(36)}-${(++idSeq).toString(36)}`;

/** Default cartography for a layer, derived from its geometry types. */
export function defaultStyle(index = 0) {
  const color = PALETTE[index % PALETTE.length];
  return {
    color,
    outlineColor: '#0b0f14',
    fillOpacity: 0.35,
    lineWidth: 1.6,
    circleRadius: 4.5,
  };
}

export function createAppState() {
  return {
    // ── shared registry ───────────────────────────────────────────────
    /** @type {Array<{id,name,type,data,metadata,visible,style}>} */
    layers: [],

    /** Active panel id — one of PANELS[].id */
    activePanel: 'data',

    /** Upload lifecycle for the Data Explorer. */
    uploadStatus: {
      state: 'idle',           // 'idle' | 'loading' | 'success' | 'error'
      message: '',
      detail: null,            // { fileName, fileSize, format, featureCount, ... }
      errorCode: null,
    },

    panels: PANELS,

    /**
     * Integrity reports, keyed by layer id:
     * { layerId, crs, geometry, ranAt, durationMs }. Written by the Integrity
     * panel's runner as layers arrive, read by any panel that wants them.
     */
    diagnostics: {},

    /** Registry change subscribers (map manager, future panels). */
    listeners: [],

    // ── registry methods ──────────────────────────────────────────────

    /**
     * Add a layer to the registry.
     * @param {{name:string, type?:'vector'|'raster', data:object,
     *          metadata?:object, visible?:boolean, style?:object}} input
     * @returns {object} the stored layer
     */
    addLayer(input) {
      if (!input || !input.name) throw new Error('addLayer: a layer needs a name');

      const id = input.id || nextId();
      const layer = {
        id,
        name: this.uniqueName(input.name),
        type: input.type || 'vector',
        data: input.data || null,
        metadata: Object.assign(
          { crs: null, bbox: null, featureCount: 0, geometryTypes: [] },
          input.metadata || {},
        ),
        visible: input.visible !== false,
        style: input.style || defaultStyle(this.layers.length),
      };

      rawData.set(id, input.data || null);
      this.layers.push(layer);
      this.emit('layer:add', layer);
      return layer;
    },

    /** Remove a layer by id. Returns true if something was removed. */
    removeLayer(id) {
      const i = this.layers.findIndex((l) => l.id === id);
      if (i === -1) return false;
      const [layer] = this.layers.splice(i, 1);
      rawData.delete(id);
      delete this.diagnostics[id];
      this.emit('layer:remove', layer);
      return true;
    },

    /** Look up a layer by id. */
    getLayer(id) {
      return this.layers.find((l) => l.id === id) || null;
    },

    /** Flip a layer's visibility. Returns the new value, or null if unknown. */
    toggleVisibility(id) {
      const layer = this.getLayer(id);
      if (!layer) return null;
      layer.visible = !layer.visible;
      this.emit('layer:visibility', layer);
      return layer.visible;
    },

    /** Raw parsed GeoJSON (bypasses the reactive proxy). */
    layerData(id) {
      return getLayerData(id);
    },

    /**
     * Swap a layer's geometry for a corrected version (axis swap, repair),
     * keeping its id, name and style. Metadata is merged, not replaced.
     */
    replaceLayerData(id, geojson, metadataPatch = {}) {
      const layer = this.getLayer(id);
      if (!layer) return null;
      rawData.set(id, geojson);
      layer.data = geojson;
      layer.metadata = { ...layer.metadata, ...metadataPatch };
      this.emit('layer:data', layer);
      return layer;
    },

    // ── diagnostics ───────────────────────────────────────────────────

    setDiagnostic(layerId, report) {
      this.diagnostics = { ...this.diagnostics, [layerId]: report };
      return report;
    },

    getDiagnostic(layerId) {
      return this.diagnostics[layerId] || null;
    },

    clearDiagnostic(layerId) {
      const next = { ...this.diagnostics };
      delete next[layerId];
      this.diagnostics = next;
    },

    /** Keep sidebar names unambiguous when the same file is loaded twice. */
    uniqueName(name) {
      const taken = new Set(this.layers.map((l) => l.name));
      if (!taken.has(name)) return name;
      let n = 2;
      while (taken.has(`${name} (${n})`)) n += 1;
      return `${name} (${n})`;
    },

    totalFeatures() {
      return this.layers.reduce((sum, l) => sum + (l.metadata.featureCount || 0), 0);
    },

    // ── ui state ──────────────────────────────────────────────────────

    setActivePanel(id) {
      // Panels that are not functional yet are still navigable — they show
      // what is coming. `enabled` drives the badge, not access.
      if (PANELS.some((p) => p.id === id)) this.activePanel = id;
    },

    setUploadStatus(state, message, detail = null, errorCode = null) {
      this.uploadStatus = { state, message, detail, errorCode };
    },

    resetUploadStatus() {
      this.setUploadStatus('idle', '');
    },

    // ── events ────────────────────────────────────────────────────────

    /** Subscribe to registry changes. Returns an unsubscribe function. */
    subscribe(fn) {
      this.listeners.push(fn);
      return () => {
        const i = this.listeners.indexOf(fn);
        if (i > -1) this.listeners.splice(i, 1);
      };
    },

    emit(event, payload) {
      for (const fn of [...this.listeners]) {
        try {
          fn(event, payload);
        } catch (err) {
          console.error(`[app-state] listener failed on ${event}`, err);
        }
      }
    },
  };
}

/** Register the store with Alpine. Called from main.js before Alpine boots. */
export function registerAppState(Alpine) {
  Alpine.store('app', createAppState());
  return Alpine.store('app');
}
