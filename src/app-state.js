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

import { BASEMAPS } from './map/map-manager.js';

/**
 * The four panels, in the order you would use them: load and look, check,
 * render, analyse. `blurb` is what the tab says under its name — plain
 * language, because the label alone tells a newcomer nothing. `icon` names a
 * mark in ui/icons.js; main.js renders it in at boot, so the store stays free
 * of markup. `needs` is what the panel has nothing to do without.
 */
export const PANELS = [
  {
    id: 'data', label: 'Data Explorer', enabled: true, icon: 'data',
    blurb: 'Inspect attributes & style layers',
    needs: 'Load a GeoJSON, Shapefile or CSV to inspect its attributes.',
  },
  {
    id: 'integrity', label: 'Integrity', enabled: true, icon: 'integrity',
    blurb: 'Validate CRS & geometry',
    needs: 'Load a vector layer to check its coordinate system and geometry.',
  },
  {
    id: 'eo', label: 'EO Explorer', enabled: true, icon: 'eo',
    blurb: 'Bands, indices & date comparison',
    needs: 'Upload a GeoTIFF to explore bands and spectral indices.',
  },
  {
    id: 'spatial', label: 'Spatial Analysis', enabled: true, icon: 'spatial',
    blurb: 'Buffer, intersect & zonal stats',
    needs: 'Load a layer to buffer, intersect, measure or summarise.',
  },
];

/** Qualitative palette — colour-blind-safe ordering, cycled per layer. */
/**
 * Colours handed to layers in turn. Teal is deliberately absent: the interface
 * uses it to mean "live, selected, yours to change", and a layer drawn in the
 * same teal would blur that. These eight stay apart from each other at a
 * glance and on a dark ground.
 */
const PALETTE = [
  '#5d9bf0', // blue
  '#f08f45', // orange
  '#9d87f5', // violet
  '#45c88d', // green
  '#ee6fa8', // pink
  '#e8b451', // amber
  '#46b6d9', // cyan
  '#e8615d', // red
];

/** Raw (non-proxied) layer payloads, keyed by layer id. */
const rawData = new Map();

/** Raw parsed GeoJSON for a layer — never a reactive proxy. */
export function getLayerData(id) {
  return rawData.get(id) || null;
}

let idSeq = 0;
const nextId = () => `layer-${Date.now().toString(36)}-${(++idSeq).toString(36)}`;

/** The qualitative ramp categorical symbology draws from. */
export const CATEGORY_PALETTE = PALETTE;

/**
 * Default cartography for a layer. This object is the symbology state: the
 * Data Explorer edits it in place through updateLayerStyle(), the map renders
 * from it, and because it lives on the layer it survives panel switches.
 */
export function defaultStyle(index = 0) {
  return {
    mode: 'single',               // 'single' | 'categorical'
    color: PALETTE[index % PALETTE.length],
    categoryField: null,          // property name driving categorical colour
    categories: [],               // [{ value, color, count }]
    otherColor: '#6b7b8d',        // values beyond the palette, and nulls
    outlineColor: '#080d13',
    opacity: 0.8,                 // strokes and points literally; fills at 45% of it
    strokeWidth: 1.6,
    fillEnabled: true,
    pointRadius: 4.5,
  };
}

/**
 * Derived layers are drawn dashed, in a colour the palette never issues, so a
 * buffer is never mistaken for something that was surveyed.
 */
export const RESULT_COLOR = '#dd6fd6';

export function resultStyle() {
  return { ...defaultStyle(0), color: RESULT_COLOR, dashed: true, strokeWidth: 1.4 };
}

/** Fills read lighter than strokes at the same nominal opacity. */
export const FILL_OPACITY_RATIO = 0.45;

export function createAppState() {
  return {
    // ── shared registry ───────────────────────────────────────────────
    /** @type {Array<{id,name,type,data,metadata,visible,style}>} */
    layers: [],

    /** Active panel id — one of PANELS[].id */
    activePanel: 'data',

    /** Widened sidebar, for reading the attribute table. */
    panelWide: false,
    /** Sidebar width in pixels; the drag handle writes here. */
    sidebarWidth: 416,
    /** Collapsed to a rail of panel marks, to give the map the room. */
    sidebarCollapsed: false,
    /** 'dark' or 'light'. The basemap is chosen separately. */
    theme: 'dark',
    /** The layer the shared list has selected, for panels that take one. */
    selectedLayerId: null,
    /** Brief confirmations, bottom-left. */
    toasts: [],
    /** Which basemap is under the data. Mirrors map-manager's BASEMAPS keys. */
    basemap: 'dark',
    /** The catalogue the map offers, for the switcher on the map itself. */
    basemapOptions: Object.entries(BASEMAPS).map(([id, b]) => ({
      id, label: b.label, short: b.short || id.toUpperCase(),
    })),

    /**
     * Swipe comparison of two rasters. Both layers stay on the one map and
     * keep their own render settings; only the clip tells them apart, so
     * pan and zoom need no synchronising.
     */
    compare: {
      active: false,
      leftId: null,
      rightId: null,
      split: 0.5,              // 0 = divider hard left, 1 = hard right
    },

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
        // Raster layers carry their band/stretch choices here, so the render
        // survives panel switches exactly as vector symbology does.
        render: input.render || null,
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
      if (this.selectedLayerId === id) {
        const next = this.layers[this.layers.length - 1];
        this.selectedLayerId = next ? next.id : null;
      }
      this.emit('layer:remove', layer);

      // A comparison missing a side is not a comparison: drop to the layer
      // that is left rather than showing a clipped half-map.
      if (this.compare.leftId === id || this.compare.rightId === id) {
        this.setCompare({
          active: false,
          leftId: this.compare.leftId === id ? null : this.compare.leftId,
          rightId: this.compare.rightId === id ? null : this.compare.rightId,
        });
      }
      return true;
    },

    /** Look up a layer by id. */
    getLayer(id) {
      return this.layers.find((l) => l.id === id) || null;
    },

    /** Layers produced by an operation rather than loaded from a file. */
    get derivedLayers() {
      return this.layers.filter((l) => l.metadata && l.metadata.derived);
    },

    /** Two rasters are the minimum a comparison can be made of. */
    get canCompare() { return this.rasterLayers.length >= 2; },

    /**
     * Merge a patch into the comparison state. A split arrives on every
     * animation frame of a drag, so it is clamped here and nowhere else.
     */
    setCompare(patch) {
      const next = { ...this.compare, ...patch };
      if (patch.split !== undefined) {
        const value = Number(patch.split);
        next.split = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : this.compare.split;
      }
      if (next.active && (!next.leftId || !next.rightId || next.leftId === next.rightId)) {
        next.active = false;   // a comparison needs two distinct layers
      }
      this.compare = next;
      this.emit('compare:change', this.compare);
      return this.compare;
    },

    /** Set a layer's visibility outright. Returns the new value. */
    setVisibility(id, visible) {
      const layer = this.getLayer(id);
      if (!layer) return null;
      const next = !!visible;
      if (layer.visible === next) return next;
      layer.visible = next;
      this.emit('layer:visibility', layer);
      return next;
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

    /**
     * Merge a patch into a layer's symbology. The map listens for the event
     * and repaints; nothing else needs to know a style changed.
     */
    updateLayerStyle(id, patch) {
      const layer = this.getLayer(id);
      if (!layer) return null;
      layer.style = { ...layer.style, ...patch };
      this.emit('layer:style', layer);
      return layer.style;
    },

    /** Merge a patch into a raster layer's render options. */
    updateLayerRender(id, patch) {
      const layer = this.getLayer(id);
      if (!layer) return null;
      layer.render = { ...(layer.render || {}), ...patch };
      this.emit('layer:render', layer);
      return layer.render;
    },

    /**
     * Record an index's statistics on the layer. Only the summary numbers go
     * here — the Float32Array of values stays with the raster in the raw-data
     * map, where Alpine's proxy cannot reach it.
     */
    recordIndex(id, indexName, stats) {
      const layer = this.getLayer(id);
      if (!layer) return null;
      const { values, ...summary } = stats || {};
      layer.metadata.indices = { ...(layer.metadata.indices || {}), [indexName]: summary };
      return summary;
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

    get vectorLayers() {
      return this.layers.filter((l) => l.type === 'vector');
    },

    get rasterLayers() {
      return this.layers.filter((l) => l.type === 'raster');
    },

    // ── ui state ──────────────────────────────────────────────────────

    setPanelWide(wide) {
      this.panelWide = !!wide;
      this.sidebarWidth = wide ? 744 : 372;
    },

    /**
     * Drag-to-resize. Past a certain width the attribute table can show more
     * columns, so the wide flag follows the handle rather than a separate
     * toggle — one width, one source of truth.
     */
    setSidebarWidth(px) {
      const width = Math.round(Math.min(1000, Math.max(340, px)));
      this.sidebarWidth = width;
      this.panelWide = width >= 620;
    },

    /**
     * Pick a layer. The shared list calls this; panels adopt it if the layer
     * suits them. `silent` is for a panel reporting a choice it made itself,
     * which must not bounce back round the subscribers.
     */
    selectLayer(id, { silent = false } = {}) {
      if (id === this.selectedLayerId) return;
      this.selectedLayerId = id;
      if (!silent) this.emit('ui:select', { id });
    },

    /**
     * Say that something happened: an export written, a layer removed. Brief,
     * corner of the screen, gone by itself. Four at a time at most, because a
     * stack of confirmations is just noise.
     */
    notify(message, kind = 'info', ttl = 3400) {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      this.toasts.push({ id, message, kind });
      if (this.toasts.length > 4) this.toasts.splice(0, this.toasts.length - 4);
      setTimeout(() => this.dismissToast(id), ttl);
      return id;
    },

    dismissToast(id) {
      const at = this.toasts.findIndex((t) => t.id === id);
      if (at !== -1) this.toasts.splice(at, 1);
    },

    /** Swap the basemap. The map manager listens for this like any other event. */
    setBasemap(key) {
      if (!key || key === this.basemap) return;
      this.basemap = key;
      this.emit('basemap:change', { key });
    },

    /**
     * What a panel can do with the data that is loaded. Panels are never
     * disabled — a dimmed one still opens and explains itself — but the tabs
     * say plainly which tools are live right now, because with only a raster
     * loaded the attribute table is noise.
     */
    panelAvailability(id) {
      const vectors = this.vectorLayers.length;
      const rasters = this.rasterLayers.length;
      if (id === 'eo') {
        return rasters ? { ok: true } : { ok: false, reason: 'needs raster' };
      }
      return vectors ? { ok: true } : { ok: false, reason: 'needs vector' };
    },

    toggleSidebar() {
      this.sidebarCollapsed = !this.sidebarCollapsed;
    },

    /**
     * The interface's own light or dark, which has nothing to do with the
     * basemap: a light panel over a dark ground is a reasonable thing to
     * want. index.html applies the stored choice before first paint; this
     * keeps the two in step afterwards.
     */
    setTheme(theme) {
      const next = theme === 'light' ? 'light' : 'dark';
      this.theme = next;
      if (typeof document !== 'undefined') {
        const root = document.documentElement;
        /*
         * Suppress transitions across the switch.
         *
         * Hundreds of elements carry transition-colors, and flipping the
         * custom properties starts a transition on every one of them at
         * once. Caught mid-flight they can be left stranded — a sidebar
         * still dark under light-theme text, which is not a colour anyone
         * chose. A theme flip should be instant anyway.
         */
        root.classList.add('gl-theme-switching');
        root.classList.toggle('theme-light', next === 'light');
        void root.offsetWidth;   // force the suppression to take effect first
        requestAnimationFrame(() => requestAnimationFrame(() => {
          root.classList.remove('gl-theme-switching');
        }));
      }
      try { localStorage.setItem('geolens.theme', next); } catch (err) { /* private mode */ }
    },

    toggleTheme() {
      this.setTheme(this.theme === 'light' ? 'dark' : 'light');
    },

    /** Start again without reloading the page. */
    clearLayers() {
      const count = this.layers.length;
      for (const layer of this.layers.slice()) this.removeLayer(layer.id);
      if (count) this.notify(`Cleared ${count} layer${count === 1 ? '' : 's'}`, 'info');
      return count;
    },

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
