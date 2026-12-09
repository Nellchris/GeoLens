/**
 * panel-data-explorer.js — the full vector workflow: load, inspect, style, export.
 *
 * Upload → validate (size cap at file-select) → parse → push into the shared
 * registry → the map manager renders it off the registry event.
 *
 * Everything below the upload box reads the selected layer: a summary block in
 * the same instrument language as the Integrity CRS readout, symbology stored
 * on the layer itself (so it survives panel switches), a dense attribute table
 * wired to the map in both directions, and export to GeoJSON or CSV.
 *
 * Panels own their own markup: `template()` is injected into the sidebar mount
 * point by main.js *before* Alpine boots, so Alpine picks up the directives on
 * its first pass.
 */

import {
  formatBytes,
  detectFormat,
  FORMAT_LABELS,
  MAX_FILE_BYTES,
  SUPPORTED_EXTENSIONS,
} from '../core/vector-loader.js';
import { RASTER_EXTENSIONS, MAX_RASTER_BYTES } from '../core/raster-loader.js';
import { ingestFiles } from '../core/ingest.js';
import { formatBbox } from '../core/crs-utils.js';
import {
  profileAttributes,
  sortedIndices,
  buildCategories,
  numericValue,
  toCsv,
  toGeoJsonText,
  downloadText,
  exportFileName,
} from '../core/attributes.js';
import { CATEGORY_PALETTE, FILL_OPACITY_RATIO } from '../app-state.js';
import { mapManager } from '../map/map-manager.js';

/** Paginate only once a table is long enough to need it. */
export const PAGINATE_ABOVE = 500;
export const PAGE_SIZE = 50;

/** Profiles keyed by the parsed GeoJSON itself, so a data swap invalidates them. */
const profileCache = new WeakMap();
/** Last sort result, memoised on its inputs — re-sorting 50k rows per keystroke is wasteful. */
let sortMemo = { key: null, value: [] };

export function dataExplorerComponent(store) {
  return {
    // upload
    dragging: false,
    busy: false,

    // selection
    selectedLayerId: null,
    selectedFeature: null,
    hoverFeature: null,

    // table
    sort: { field: null, direction: 'asc' },
    page: 1,

    // sections
    open: { upload: true, summary: true, symbology: false, table: true, export: false },

    // export feedback
    lastExport: null,

    maxLabel: formatBytes(MAX_FILE_BYTES),
    rasterMaxLabel: formatBytes(MAX_RASTER_BYTES),
    acceptList: [...SUPPORTED_EXTENSIONS, ...RASTER_EXTENSIONS].join(','),
    extensionHint: SUPPORTED_EXTENSIONS.join(' · '),
    rasterHint: RASTER_EXTENSIONS.join(' · '),
    palette: CATEGORY_PALETTE,

    // ── lifecycle ───────────────────────────────────────────────────
    init() {
      if (!this.selectedLayerId && store.layers.length) {
        this.selectedLayerId = store.layers[store.layers.length - 1].id;
      }

      this.$watch('$store.app.layers.length', () => {
        const layers = store.layers;
        if (!layers.length) {
          this.selectedLayerId = null;
          this.clearSelection();
          return;
        }
        if (!layers.some((l) => l.id === this.selectedLayerId)) {
          this.selectLayer(layers[layers.length - 1].id);
        }
      });

      this.$watch('$store.app.activePanel', (panel) => {
        if (panel !== 'data') {
          mapManager.clearEmphasis();
          this.hoverFeature = null;
        }
      });

      // Map → table. Returning false lets the map fall back to its own popup.
      mapManager.onFeatureSelect = (hit) => (
        store.activePanel === 'data' ? this.onMapSelect(hit) : false
      );
    },

    // ── derived state ───────────────────────────────────────────────
    get layer() {
      return this.selectedLayerId ? store.getLayer(this.selectedLayerId) : null;
    },
    get isVector() {
      const layer = this.layer;
      return !!layer && layer.type === 'vector';
    },

    get data() {
      return this.selectedLayerId ? store.layerData(this.selectedLayerId) : null;
    },
    get features() {
      const data = this.data;
      return (data && data.features) || [];
    },
    get profile() {
      if (!this.isVector) return { featureCount: 0, fieldCount: 0, fields: [] };
      const data = this.data;
      if (!data) return null;
      if (!profileCache.has(data)) profileCache.set(data, profileAttributes(data));
      return profileCache.get(data);
    },
    get fields() {
      return this.profile ? this.profile.fields : [];
    },
    get style() {
      return this.layer ? this.layer.style : null;
    },
    get fillOpacityLabel() {
      const style = this.style;
      if (!style) return '0.00';
      return (style.fillEnabled === false ? 0 : (style.opacity ?? 0.8) * FILL_OPACITY_RATIO).toFixed(2);
    },

    get orderedIndices() {
      const data = this.data;
      if (!data) return [];
      const field = this.sort.field;
      const fieldInfo = field ? this.fields.find((f) => f.name === field) : null;
      const key = `${this.selectedLayerId}|${this.features.length}|${field}|${this.sort.direction}`;
      if (sortMemo.key === key) return sortMemo.value;

      const value = field
        ? sortedIndices(this.features, field, this.sort.direction, !!(fieldInfo && fieldInfo.numeric))
        : this.features.map((_, i) => i);
      sortMemo = { key, value };
      return value;
    },
    get paginated() {
      return this.features.length > PAGINATE_ABOVE;
    },
    get pageCount() {
      return this.paginated ? Math.max(1, Math.ceil(this.orderedIndices.length / PAGE_SIZE)) : 1;
    },
    get pageIndices() {
      const ordered = this.orderedIndices;
      if (!this.paginated) return ordered;
      const start = (this.page - 1) * PAGE_SIZE;
      return ordered.slice(start, start + PAGE_SIZE);
    },
    get rangeLabel() {
      const total = this.orderedIndices.length;
      if (!this.paginated) return `${total.toLocaleString()} rows`;
      const start = (this.page - 1) * PAGE_SIZE + 1;
      const end = Math.min(this.page * PAGE_SIZE, total);
      return `${start.toLocaleString()}–${end.toLocaleString()} of ${total.toLocaleString()}`;
    },

    // ── presentation helpers ────────────────────────────────────────
    bytes(n) { return formatBytes(n); },
    bbox(b) { return formatBbox(b); },
    formatLabel(file) { return FORMAT_LABELS[detectFormat(file)] || 'Unknown'; },
    num(value) { return (value ?? 0).toLocaleString(); },

    /** Cell text: numbers right-aligned in mono, blanks as an em dash. */
    cell(featureIndex, fieldName) {
      const feature = this.features[featureIndex];
      const properties = (feature && feature.properties) || {};
      const value = properties[fieldName];
      if (value === null || value === undefined || value === '') return '—';
      if (typeof value === 'object') return JSON.stringify(value);
      return String(value);
    },
    isNumericField(fieldName) {
      const field = this.fields.find((f) => f.name === fieldName);
      return !!(field && field.numeric);
    },
    isMissing(featureIndex, fieldName) {
      const feature = this.features[featureIndex];
      const properties = (feature && feature.properties) || {};
      const value = properties[fieldName];
      return value === null || value === undefined || value === '';
    },
    geometryTypeOf(featureIndex) {
      const feature = this.features[featureIndex];
      return feature && feature.geometry ? feature.geometry.type : 'none';
    },
    typeClass(type) {
      if (type === 'number' || type === 'number (text)') return 'text-sky-300';
      if (type === 'boolean') return 'text-violet-300';
      if (type === 'mixed') return 'text-amber-300';
      if (type === 'empty') return 'text-slate-600';
      return 'text-slate-400';
    },
    sortGlyph(fieldName) {
      if (this.sort.field !== fieldName) return '';
      return this.sort.direction === 'asc' ? '▴' : '▾';
    },

    // ── drag and drop ───────────────────────────────────────────────
    onDragOver(event) {
      event.preventDefault();
      this.dragging = true;
    },
    onDragLeave() { this.dragging = false; },
    onDrop(event) {
      event.preventDefault();
      this.dragging = false;
      const files = event.dataTransfer && event.dataTransfer.files;
      if (files && files.length) this.handleFiles(files);
    },
    onPick(event) {
      const files = event.target.files;
      if (files && files.length) this.handleFiles(files);
      event.target.value = '';            // allow re-picking the same file
    },

    /**
     * Validate then parse each selected file, one at a time.
     * Validation (including the size cap) runs before anything is read.
     */
    async handleFiles(fileList) {
      this.busy = true;
      await ingestFiles(store, fileList, {
        onLayer: (layer) => {
          mapManager.fitToLayer(layer.id);
          this.selectLayer(layer.id);
          // A raster has nothing to show here; the EO Explorer owns it.
          if (layer.type === 'raster') store.setActivePanel('eo');
        },
      });
      this.busy = false;
    },

    // ── layer list ──────────────────────────────────────────────────
    selectLayer(id) {
      this.selectedLayerId = id;
      this.sort = { field: null, direction: 'asc' };
      this.page = 1;
      this.lastExport = null;
      this.clearSelection();
    },
    zoomTo(id) { mapManager.fitToLayer(id); },
    zoomToAll() { mapManager.fitToAll(); },
    remove(id) {
      if (store.uploadStatus.detail && store.uploadStatus.detail.layerId === id) {
        store.resetUploadStatus();
      }
      store.removeLayer(id);
    },

    // ── table ↔ map ─────────────────────────────────────────────────
    toggleSort(fieldName) {
      if (this.sort.field === fieldName) {
        this.sort = {
          field: this.sort.direction === 'asc' ? fieldName : null,
          direction: this.sort.direction === 'asc' ? 'desc' : 'asc',
        };
      } else {
        this.sort = { field: fieldName, direction: 'asc' };
      }
      this.page = 1;
    },

    gotoPage(page) {
      this.page = Math.min(Math.max(1, page), this.pageCount);
    },

    hoverRow(featureIndex) {
      this.hoverFeature = featureIndex;
      mapManager.emphasizeFeature(this.selectedLayerId, featureIndex);
    },
    leaveRow() {
      this.hoverFeature = null;
      if (this.selectedFeature === null) mapManager.clearEmphasis();
      else mapManager.emphasizeFeature(this.selectedLayerId, this.selectedFeature);
    },

    /** Table → map: emphasise and fit. */
    selectRow(featureIndex) {
      if (this.selectedFeature === featureIndex) {
        this.clearSelection();
        return;
      }
      this.selectedFeature = featureIndex;
      mapManager.emphasizeFeature(this.selectedLayerId, featureIndex, { fit: true, maxZoom: 16 });
    },

    clearSelection() {
      this.selectedFeature = null;
      this.hoverFeature = null;
      mapManager.clearEmphasis();
    },

    /** Map → table: select the layer, page to the row, scroll it into view. */
    onMapSelect(hit) {
      if (!hit || hit.featureIndex === null || hit.featureIndex === undefined) return false;
      if (hit.layerId !== this.selectedLayerId) this.selectLayer(hit.layerId);

      this.selectedFeature = hit.featureIndex;
      this.open.table = true;

      if (this.paginated) {
        const position = this.orderedIndices.indexOf(hit.featureIndex);
        if (position >= 0) this.page = Math.floor(position / PAGE_SIZE) + 1;
      }

      mapManager.emphasizeFeature(hit.layerId, hit.featureIndex);
      this.$nextTick(() => {
        const row = document.querySelector(`[data-feature-row="${hit.featureIndex}"]`);
        if (row && row.scrollIntoView) row.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
      return true;
    },

    // ── symbology ───────────────────────────────────────────────────
    setStyle(patch) {
      if (this.selectedLayerId) store.updateLayerStyle(this.selectedLayerId, patch);
    },
    setMode(mode) {
      if (mode === 'categorical') {
        const field = this.style.categoryField || this.firstCategoricalField();
        if (!field) return;
        this.setCategoryField(field);
        return;
      }
      this.setStyle({ mode: 'single' });
    },
    /**
     * The field most likely to be worth colouring by: more than one value,
     * few enough to tell apart, not one value per feature (an id), and as
     * complete as possible. Best coverage wins, then fewest categories.
     */
    firstCategoricalField() {
      const total = this.profile ? this.profile.featureCount : 0;
      const usable = this.fields.filter((f) => (
        f.uniqueCount > 1 && f.uniqueCount <= 24 && f.uniqueCount < total
      ));
      const ranked = (usable.length ? usable : this.fields.filter((f) => f.uniqueCount > 1))
        .slice()
        .sort((a, b) => (a.nullCount - b.nullCount) || (a.uniqueCount - b.uniqueCount));
      const candidate = ranked[0] || this.fields[0];
      return candidate ? candidate.name : null;
    },
    setCategoryField(field) {
      const data = this.data;
      if (!data || !field) return;
      const built = buildCategories(data, field, this.palette);
      this.setStyle({
        mode: 'categorical',
        categoryField: field,
        categories: built.categories,
        categoryMeta: {
          distinct: built.distinct,
          capped: built.capped,
          otherCount: built.otherCount,
          nullCount: built.nullCount,
        },
      });
    },
    setCategoryColor(index, color) {
      const categories = (this.style.categories || []).map((c, i) => (
        i === index ? { ...c, color } : c
      ));
      this.setStyle({ categories });
    },
    categoryCount(value) {
      const category = (this.style.categories || []).find((c) => String(c.value) === String(value));
      return category ? category.count : 0;
    },

    // ── export ──────────────────────────────────────────────────────
    exportGeoJson() {
      const layer = this.layer;
      const data = this.data;
      if (!layer || !data) return;
      const name = exportFileName(layer.metadata.fileName || layer.name, 'geojson');
      downloadText(name, toGeoJsonText(data), 'application/geo+json');
      this.lastExport = {
        name,
        rows: this.features.length,
        note: 'Geometry and properties as currently held in the layer.',
      };
    },
    exportCsv() {
      const layer = this.layer;
      const data = this.data;
      if (!layer || !data) return;
      const name = exportFileName(layer.metadata.fileName || layer.name, 'csv');
      downloadText(name, toCsv(data, { fields: this.fields.map((f) => f.name) }), 'text/csv');
      this.lastExport = {
        name,
        rows: this.features.length,
        note: 'Properties plus centroid_lon / centroid_lat and geometry_type.',
      };
    },

    toggleWide() {
      store.setPanelWide(!store.panelWide);
      this.$nextTick(() => mapManager.resize());
    },
  };
}

export function template() {
  return `
<div x-data="dataExplorerPanel" class="flex flex-col">

  <!-- ══ upload ═══════════════════════════════════════════════ -->
  <button type="button" @click="open.upload = !open.upload"
          class="flex w-full items-center gap-2 border-b border-ink-600 bg-ink-900/40 px-4 py-1.5 hover:bg-ink-900/70">
    <span class="font-mono text-[9px] uppercase tracking-[0.22em] text-slate-500">add vector data</span>
    <span class="h-px flex-1 bg-ink-600"></span>
    <span class="font-mono text-[10px] leading-none text-slate-600" x-text="open.upload ? '–' : '+'"></span>
  </button>

  <section x-show="open.upload" class="px-4 py-3">
    <div
      @dragover="onDragOver($event)"
      @dragleave="onDragLeave()"
      @drop="onDrop($event)"
      :class="dragging ? 'border-accent-500 bg-accent-500/10' : 'border-ink-500 hover:border-ink-500/80 hover:bg-ink-700/40'"
      class="flex flex-col items-center gap-1.5 border border-dashed px-4 py-5 text-center transition-colors">
      <svg class="h-6 w-6 text-slate-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
        <path d="M12 16V4m0 0L8 8m4-4 4 4" stroke-linecap="round" stroke-linejoin="round" />
        <path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" stroke-linecap="round" />
      </svg>
      <p class="text-xs text-slate-300">
        Drop files here, or
        <label class="cursor-pointer font-medium text-accent-400 underline decoration-dotted hover:text-accent-300">
          browse
          <input type="file" class="hidden" multiple :accept="acceptList" @change="onPick($event)" />
        </label>
      </p>
      <p class="font-mono text-[9px] leading-relaxed text-slate-600">
        <span x-text="extensionHint"></span> · max <span x-text="maxLabel"></span>
      </p>
      <p class="font-mono text-[9px] leading-relaxed text-slate-600">
        <span x-text="rasterHint"></span> · max <span x-text="rasterMaxLabel"></span> · opens in EO Explorer
      </p>
    </div>

    <!-- upload feedback -->
    <div x-show="$store.app.uploadStatus.state === 'loading'"
         class="mt-2 flex items-center gap-2 border border-accent-500/30 bg-accent-500/10 px-3 py-2 text-xs text-accent-300">
      <svg class="h-3.5 w-3.5 shrink-0 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
        <path d="M12 3a9 9 0 1 0 9 9" stroke-linecap="round" />
      </svg>
      <span class="truncate" x-text="$store.app.uploadStatus.message"></span>
    </div>

    <div x-show="$store.app.uploadStatus.state === 'success'"
         class="mt-2 border-l-2 border-emerald-500/70 bg-emerald-500/[0.07] py-1.5 pl-2 pr-2">
      <p class="font-mono text-[9px] uppercase tracking-[0.16em] text-emerald-300" x-text="$store.app.uploadStatus.message"></p>
      <p class="mt-0.5 font-mono text-[10px] text-slate-400">
        <span x-text="$store.app.uploadStatus.detail?.formatLabel"></span> ·
        <span x-text="bytes($store.app.uploadStatus.detail?.fileSize)"></span> ·
        <span x-text="num($store.app.uploadStatus.detail?.featureCount)"></span> features
      </p>
      <ul x-show="($store.app.uploadStatus.detail?.warnings || []).length" class="mt-1 space-y-0.5">
        <template x-for="warning in ($store.app.uploadStatus.detail?.warnings || [])" :key="warning">
          <li class="text-[10px] leading-snug text-amber-300/90" x-text="'! ' + warning"></li>
        </template>
      </ul>
    </div>

    <div x-show="$store.app.uploadStatus.state === 'error'"
         class="mt-2 border-l-2 border-rose-500 bg-rose-500/[0.08] py-1.5 pl-2 pr-2">
      <div class="flex items-start justify-between gap-2">
        <p class="text-[11px] font-medium leading-snug text-rose-200" x-text="$store.app.uploadStatus.message"></p>
        <button type="button" @click="$store.app.resetUploadStatus()"
                class="shrink-0 font-mono text-[9px] uppercase tracking-[0.14em] text-rose-300/60 hover:text-rose-200">dismiss</button>
      </div>
      <p x-show="$store.app.uploadStatus.detail?.hint" class="mt-0.5 text-[10px] leading-relaxed text-rose-200/70"
         x-text="$store.app.uploadStatus.detail?.hint"></p>
      <p class="mt-1 font-mono text-[9px] uppercase tracking-[0.16em] text-rose-300/50" x-text="$store.app.uploadStatus.errorCode"></p>
    </div>
  </section>

  <!-- ══ layers ═══════════════════════════════════════════════ -->
  <div class="flex w-full items-center gap-2 border-y border-ink-600 bg-ink-900/40 px-4 py-1.5">
    <span class="font-mono text-[9px] uppercase tracking-[0.22em] text-slate-500">layers</span>
    <span class="h-px flex-1 bg-ink-600"></span>
    <button type="button" x-show="$store.app.layers.length > 1" @click="zoomToAll()"
            class="font-mono text-[9px] uppercase tracking-[0.14em] text-slate-500 hover:text-accent-400">zoom all</button>
    <span class="font-mono text-[9px] text-slate-600" x-text="$store.app.layers.length"></span>
  </div>

  <p x-show="!$store.app.layers.length" class="px-4 py-5 text-center font-mono text-[10px] uppercase tracking-[0.2em] text-slate-600">
    no layers yet
  </p>

  <ul>
    <template x-for="l in $store.app.layers" :key="l.id">
      <li class="relative border-b border-ink-700/70">
        <span class="absolute inset-y-0 left-0 w-[2px]" :class="l.id === selectedLayerId ? 'bg-accent-500' : 'bg-transparent'"></span>
        <div class="flex items-center gap-1.5 py-1.5 pl-3 pr-2"
             :class="l.id === selectedLayerId ? 'bg-ink-700/60' : ''">
          <button type="button" @click="$store.app.toggleVisibility(l.id)"
                  :title="l.visible ? 'Hide layer' : 'Show layer'" :aria-pressed="l.visible"
                  class="shrink-0 p-1 text-slate-500 hover:text-white">
            <svg x-show="l.visible" class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
              <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="2.8" />
            </svg>
            <svg x-show="!l.visible" class="h-3.5 w-3.5 text-slate-700" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
              <path d="M4 4l16 16" stroke-linecap="round" />
              <path d="M9.9 5.8A9.7 9.7 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.6 3.3M6.6 7.8A17.4 17.4 0 0 0 2.5 12S6 18.5 12 18.5c.9 0 1.7-.1 2.5-.4" />
            </svg>
          </button>

          <span class="h-2.5 w-2.5 shrink-0 ring-1 ring-black/40"
                :style="l.type === 'raster'
                  ? 'background:linear-gradient(135deg,#440154,#21918c,#fde725)'
                  : 'background:' + (l.style.mode === 'categorical' ? 'linear-gradient(135deg,' + (l.style.categories[0]?.color || l.style.color) + ' 50%,' + (l.style.categories[1]?.color || l.style.color) + ' 50%)' : l.style.color)"></span>

          <button type="button" @click="selectLayer(l.id)" class="min-w-0 flex-1 text-left">
            <span class="block truncate text-[11px] font-medium"
                  :class="l.id === selectedLayerId ? 'text-slate-50' : 'text-slate-300'" x-text="l.name"></span>
            <span class="block truncate font-mono text-[9px] text-slate-600">
              <template x-if="l.type === 'raster'">
                <span>
                  <span x-text="l.metadata.width + '×' + l.metadata.height"></span> ·
                  <span x-text="l.metadata.bandCount + 'b'"></span> · raster
                </span>
              </template>
              <template x-if="l.type !== 'raster'">
                <span>
                  <span x-text="num(l.metadata.featureCount)"></span> ·
                  <span x-text="(l.metadata.geometryTypes || []).join('/') || 'none'"></span>
                </span>
              </template>
            </span>
          </button>

          <button type="button" @click="zoomTo(l.id)" title="Zoom to layer"
                  class="shrink-0 p-1 text-slate-500 hover:text-accent-400">
            <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
              <circle cx="11" cy="11" r="6" /><path d="m15.5 15.5 4 4" stroke-linecap="round" /><path d="M11 8.5v5M8.5 11h5" stroke-linecap="round" />
            </svg>
          </button>
          <button type="button" @click="remove(l.id)" title="Remove layer"
                  class="shrink-0 p-1 text-slate-600 hover:text-rose-300">
            <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <path d="M5 7h14M10 7V5h4v2m-7 0 .7 12a1 1 0 0 0 1 .9h6.6a1 1 0 0 0 1-.9L17 7" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
        </div>
      </li>
    </template>
  </ul>

  <!-- a raster has no attributes to explore; it belongs to the EO Explorer -->
  <template x-if="layer && layer.type === 'raster'">
    <section class="border-y border-ink-600 px-4 py-3">
      <p class="font-mono text-[9px] uppercase tracking-[0.22em] text-slate-500">raster layer</p>
      <p class="mt-1.5 font-mono text-[10px] leading-relaxed text-slate-400">
        <span x-text="layer.metadata.width + ' × ' + layer.metadata.height + ' px'"></span> ·
        <span x-text="layer.metadata.bandCount + ' band' + (layer.metadata.bandCount === 1 ? '' : 's')"></span> ·
        <span x-text="layer.metadata.crs"></span>
      </p>
      <p class="mt-1 text-[10px] leading-relaxed text-slate-500">
        Band selection and contrast live in the EO Explorer.
      </p>
      <button type="button" @click="$store.app.setActivePanel('eo')"
              class="mt-2 border border-accent-500/50 bg-accent-500/10 px-2 py-1 font-mono text-[10px] uppercase tracking-[0.14em] text-accent-200 hover:bg-accent-500/20">
        open eo explorer
      </button>
    </section>
  </template>

  <template x-if="layer && layer.type === 'vector'">
    <div>

      <!-- ══ summary ════════════════════════════════════════════ -->
      <button type="button" @click="open.summary = !open.summary"
              class="flex w-full items-center gap-2 border-y border-ink-600 bg-ink-900/40 px-4 py-1.5 hover:bg-ink-900/70">
        <span class="font-mono text-[9px] uppercase tracking-[0.22em] text-slate-500">layer summary</span>
        <span class="h-px flex-1 bg-ink-600"></span>
        <span class="font-mono text-[10px] leading-none text-slate-600" x-text="open.summary ? '–' : '+'"></span>
      </button>

      <section x-show="open.summary" class="relative border-b border-ink-600 px-4 py-3.5">
        <span class="pointer-events-none absolute left-1.5 top-1.5 h-2 w-2 border-l border-t border-ink-500"></span>
        <span class="pointer-events-none absolute right-1.5 top-1.5 h-2 w-2 border-r border-t border-ink-500"></span>
        <span class="pointer-events-none absolute bottom-1.5 left-1.5 h-2 w-2 border-b border-l border-ink-500"></span>
        <span class="pointer-events-none absolute bottom-1.5 right-1.5 h-2 w-2 border-b border-r border-ink-500"></span>

        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0">
            <p class="font-mono text-[9px] uppercase tracking-[0.22em] text-slate-500">features</p>
            <p class="mt-1.5 font-mono text-[19px] leading-none tracking-tight text-slate-50"
               x-text="num(profile.featureCount)"></p>
          </div>
          <div class="shrink-0 text-right">
            <p class="font-mono text-[9px] uppercase tracking-[0.22em] text-slate-500">fields</p>
            <p class="mt-1.5 font-mono text-[19px] leading-none tracking-tight text-slate-50" x-text="profile.fieldCount"></p>
          </div>
        </div>

        <dl class="mt-3 grid grid-cols-[4.75rem_1fr] gap-x-3 gap-y-[3px] font-mono text-[10px]">
          <dt class="uppercase tracking-[0.12em] text-slate-600">geometry</dt>
          <dd class="text-slate-300" x-text="(layer.metadata.geometryTypes || []).join(', ') || 'none'"></dd>
          <dt class="uppercase tracking-[0.12em] text-slate-600">crs</dt>
          <dd class="text-slate-300" x-text="layer.metadata.crs || '—'"></dd>
          <dt class="uppercase tracking-[0.12em] text-slate-600">extent x</dt>
          <dd class="text-slate-300" x-text="layer.metadata.bbox ? layer.metadata.bbox[0].toFixed(5) + ' … ' + layer.metadata.bbox[2].toFixed(5) : '—'"></dd>
          <dt class="uppercase tracking-[0.12em] text-slate-600">extent y</dt>
          <dd class="text-slate-300" x-text="layer.metadata.bbox ? layer.metadata.bbox[1].toFixed(5) + ' … ' + layer.metadata.bbox[3].toFixed(5) : '—'"></dd>
          <dt class="uppercase tracking-[0.12em] text-slate-600">source</dt>
          <dd class="truncate text-slate-300" x-text="(layer.metadata.formatLabel || '—') + ' · ' + bytes(layer.metadata.fileSize)"></dd>
        </dl>

        <!-- per-attribute profile -->
        <div class="mt-3" x-show="fields.length">
          <div class="flex items-center gap-2 pb-1">
            <span class="font-mono text-[9px] uppercase tracking-[0.18em] text-slate-600">attributes</span>
            <span class="h-px flex-1 bg-ink-600"></span>
            <span class="font-mono text-[9px] uppercase tracking-[0.12em] text-slate-700">type · null · uniq</span>
          </div>
          <ul class="divide-y divide-ink-700/70 border-y border-ink-700/70">
            <template x-for="f in fields" :key="f.name">
              <li class="flex items-baseline gap-2 py-[3px] font-mono text-[10px]">
                <span class="min-w-0 flex-1 truncate text-slate-300" x-text="f.name"></span>
                <span class="shrink-0 uppercase tracking-[0.08em]" :class="typeClass(f.type)" x-text="f.type"></span>
                <span class="w-8 shrink-0 text-right" :class="f.nullCount ? 'text-amber-400' : 'text-slate-700'" x-text="f.nullCount"></span>
                <span class="w-10 shrink-0 text-right text-slate-500" x-text="(f.uniqueCapped ? '>' : '') + num(f.uniqueCount)"></span>
              </li>
            </template>
          </ul>
          <p class="mt-1.5 font-mono text-[9px] leading-relaxed text-slate-600">
            null counts include features missing the field entirely.
          </p>
        </div>
      </section>

      <!-- ══ symbology ══════════════════════════════════════════ -->
      <button type="button" @click="open.symbology = !open.symbology"
              class="flex w-full items-center gap-2 border-b border-ink-600 bg-ink-900/40 px-4 py-1.5 hover:bg-ink-900/70">
        <span class="font-mono text-[9px] uppercase tracking-[0.22em] text-slate-500">symbology</span>
        <span class="h-px flex-1 bg-ink-600"></span>
        <span class="font-mono text-[9px] uppercase tracking-[0.12em] text-slate-600" x-text="style.mode"></span>
        <span class="font-mono text-[10px] leading-none text-slate-600" x-text="open.symbology ? '–' : '+'"></span>
      </button>

      <section x-show="open.symbology" class="border-b border-ink-600 px-4 py-3">

        <div class="grid grid-cols-2 gap-px bg-ink-600">
          <button type="button" @click="setMode('single')"
                  :class="style.mode === 'single' ? 'bg-ink-700 text-accent-300' : 'bg-ink-800 text-slate-500 hover:text-slate-300'"
                  class="px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.14em]">single</button>
          <button type="button" @click="setMode('categorical')" :disabled="!fields.length"
                  :class="style.mode === 'categorical' ? 'bg-ink-700 text-accent-300' : (fields.length ? 'bg-ink-800 text-slate-500 hover:text-slate-300' : 'bg-ink-800 text-slate-700 cursor-not-allowed')"
                  class="px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.14em]">categorical</button>
        </div>

        <!-- single colour -->
        <div x-show="style.mode === 'single'" class="mt-3 flex items-center gap-2">
          <span class="w-[4.75rem] shrink-0 font-mono text-[10px] uppercase tracking-[0.12em] text-slate-600">colour</span>
          <input type="color" :value="style.color" @input="setStyle({ color: $event.target.value })"
                 class="h-6 w-10 cursor-pointer border border-ink-500 bg-ink-800 p-0.5" />
          <span class="font-mono text-[10px] uppercase text-slate-400" x-text="style.color"></span>
        </div>

        <!-- categorical -->
        <div x-show="style.mode === 'categorical'" class="mt-3">
          <div class="flex items-center gap-2">
            <span class="w-[4.75rem] shrink-0 font-mono text-[10px] uppercase tracking-[0.12em] text-slate-600">field</span>
            <select @change="setCategoryField($event.target.value)"
                    class="min-w-0 flex-1 border border-ink-500 bg-ink-800 px-1.5 py-1 font-mono text-[10px] text-slate-200 focus:border-accent-500 focus:outline-none">
              <template x-for="f in fields" :key="f.name">
                <option :value="f.name" :selected="f.name === style.categoryField"
                        x-text="f.name + '  (' + f.uniqueCount + ')'"></option>
              </template>
            </select>
          </div>

          <ul class="mt-2 max-h-40 space-y-px overflow-y-auto scroll-slim">
            <template x-for="(c, i) in (style.categories || [])" :key="c.value">
              <li class="flex items-center gap-2 bg-ink-800/60 px-1.5 py-[3px]">
                <input type="color" :value="c.color" @input="setCategoryColor(i, $event.target.value)"
                       class="h-3.5 w-5 shrink-0 cursor-pointer border border-ink-600 bg-ink-800 p-0" />
                <span class="min-w-0 flex-1 truncate font-mono text-[10px] text-slate-300" x-text="c.value"></span>
                <span class="shrink-0 font-mono text-[9px] text-slate-600" x-text="num(c.count)"></span>
              </li>
            </template>
          </ul>

          <p x-show="style.categoryMeta && style.categoryMeta.capped"
             class="mt-1 font-mono text-[9px] leading-relaxed text-amber-400/80">
            <span x-text="style.categoryMeta?.distinct"></span> distinct values —
            showing the top <span x-text="(style.categories || []).length"></span>,
            <span x-text="num(style.categoryMeta?.otherCount)"></span> features fall to "other".
          </p>
          <p x-show="style.categoryMeta && style.categoryMeta.nullCount"
             class="mt-0.5 font-mono text-[9px] text-slate-600">
            <span x-text="num(style.categoryMeta?.nullCount)"></span> null — drawn in
            <span x-text="style.otherColor"></span>.
          </p>
        </div>

        <!-- numeric controls -->
        <div class="mt-3 space-y-2">
          <label class="flex items-center gap-2">
            <span class="w-[4.75rem] shrink-0 font-mono text-[10px] uppercase tracking-[0.12em] text-slate-600">opacity</span>
            <input type="range" min="0" max="1" step="0.05" :value="style.opacity"
                   @input="setStyle({ opacity: Number($event.target.value) })"
                   class="h-1 min-w-0 flex-1 cursor-pointer accent-[#0ea5e9]" />
            <span class="w-16 shrink-0 text-right font-mono text-[10px] text-slate-400">
              <span x-text="Number(style.opacity).toFixed(2)"></span><span class="text-slate-600" x-text="' / ' + fillOpacityLabel"></span>
            </span>
          </label>

          <label class="flex items-center gap-2">
            <span class="w-[4.75rem] shrink-0 font-mono text-[10px] uppercase tracking-[0.12em] text-slate-600">stroke</span>
            <input type="range" min="0" max="8" step="0.2" :value="style.strokeWidth"
                   @input="setStyle({ strokeWidth: Number($event.target.value) })"
                   class="h-1 min-w-0 flex-1 cursor-pointer accent-[#0ea5e9]" />
            <span class="w-16 shrink-0 text-right font-mono text-[10px] text-slate-400"
                  x-text="Number(style.strokeWidth).toFixed(1) + ' px'"></span>
          </label>

          <label class="flex items-center gap-2">
            <span class="w-[4.75rem] shrink-0 font-mono text-[10px] uppercase tracking-[0.12em] text-slate-600">radius</span>
            <input type="range" min="1" max="20" step="0.5" :value="style.pointRadius"
                   @input="setStyle({ pointRadius: Number($event.target.value) })"
                   class="h-1 min-w-0 flex-1 cursor-pointer accent-[#0ea5e9]" />
            <span class="w-16 shrink-0 text-right font-mono text-[10px] text-slate-400"
                  x-text="Number(style.pointRadius).toFixed(1) + ' px'"></span>
          </label>

          <div class="flex items-center gap-2">
            <span class="w-[4.75rem] shrink-0 font-mono text-[10px] uppercase tracking-[0.12em] text-slate-600">fill</span>
            <button type="button" @click="setStyle({ fillEnabled: !style.fillEnabled })"
                    :class="style.fillEnabled ? 'border-accent-500/60 bg-accent-500/10 text-accent-300' : 'border-ink-500 text-slate-500'"
                    class="border px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.14em]"
                    x-text="style.fillEnabled ? 'on' : 'off'"></button>
            <span class="font-mono text-[9px] text-slate-600">polygons only</span>
          </div>
        </div>
      </section>

      <!-- ══ attribute table ════════════════════════════════════ -->
      <div class="flex w-full items-center gap-2 border-b border-ink-600 bg-ink-900/40 px-4 py-1.5">
        <button type="button" @click="open.table = !open.table" class="font-mono text-[9px] uppercase tracking-[0.22em] text-slate-500 hover:text-slate-300">attributes</button>
        <span class="h-px flex-1 bg-ink-600"></span>
        <button type="button" x-show="sort.field" @click="sort = { field: null, direction: 'asc' }"
                class="font-mono text-[9px] uppercase tracking-[0.12em] text-slate-500 hover:text-accent-400">clear sort</button>
        <button type="button" @click="toggleWide()"
                :title="$store.app.panelWide ? 'Narrow the panel' : 'Widen the panel for the table'"
                class="font-mono text-[9px] uppercase tracking-[0.12em] text-slate-500 hover:text-accent-400"
                x-text="$store.app.panelWide ? 'narrow' : 'widen'"></button>
        <span class="font-mono text-[9px] text-slate-600" x-text="rangeLabel"></span>
      </div>

      <section x-show="open.table">
        <p x-show="!fields.length" class="px-4 py-5 text-center font-mono text-[10px] uppercase tracking-[0.2em] text-slate-600">
          no attributes on this layer
        </p>

        <div x-show="fields.length" class="max-h-[26rem] overflow-auto scroll-slim">
          <table class="w-full border-collapse text-[10px]">
            <thead class="sticky top-0 z-20">
              <tr>
                <th class="sticky left-0 z-30 border-b border-ink-600 bg-ink-800 px-2 py-1 text-left font-mono text-[9px] uppercase tracking-[0.12em] text-slate-600">#</th>
                <template x-for="f in fields" :key="f.name">
                  <th class="border-b border-ink-600 bg-ink-800 p-0 text-left">
                    <button type="button" @click="toggleSort(f.name)"
                            class="flex w-full items-baseline gap-1 whitespace-nowrap px-2 py-1 hover:bg-ink-700"
                            :class="sort.field === f.name ? 'text-accent-300' : 'text-slate-400'">
                      <span class="font-mono text-[9px] uppercase tracking-[0.1em]" x-text="f.name"></span>
                      <span class="font-mono text-[9px] text-accent-400" x-text="sortGlyph(f.name)"></span>
                    </button>
                  </th>
                </template>
              </tr>
            </thead>
            <tbody>
              <template x-for="i in pageIndices" :key="i">
                <tr :data-feature-row="i"
                    @mouseenter="hoverRow(i)" @mouseleave="leaveRow()" @click="selectRow(i)"
                    :class="selectedFeature === i ? 'bg-accent-500/15' : (hoverFeature === i ? 'bg-ink-700/60' : 'hover:bg-ink-700/40')"
                    class="cursor-pointer border-b border-ink-700/60">
                  <td class="sticky left-0 z-10 whitespace-nowrap border-r border-ink-700/60 px-2 py-1 font-mono text-[9px]"
                      :class="selectedFeature === i ? 'bg-[#13202c] text-accent-300' : 'bg-ink-800 text-slate-600'"
                      :title="geometryTypeOf(i)"
                      x-text="'F' + i"></td>
                  <template x-for="f in fields" :key="f.name">
                    <td class="max-w-[12rem] truncate whitespace-nowrap px-2 py-1"
                        :class="(isNumericField(f.name) ? 'text-right font-mono tabular-nums ' : '') + (isMissing(i, f.name) ? 'text-slate-700' : 'text-slate-300')"
                        :title="cell(i, f.name)"
                        x-text="cell(i, f.name)"></td>
                  </template>
                </tr>
              </template>
            </tbody>
          </table>
        </div>

        <!-- pagination -->
        <div x-show="paginated" class="flex items-center gap-2 border-t border-ink-600 px-4 py-1.5">
          <button type="button" @click="gotoPage(1)" :disabled="page === 1"
                  :class="page === 1 ? 'text-slate-700' : 'text-slate-400 hover:text-accent-400'"
                  class="font-mono text-[10px]">&laquo;</button>
          <button type="button" @click="gotoPage(page - 1)" :disabled="page === 1"
                  :class="page === 1 ? 'text-slate-700' : 'text-slate-400 hover:text-accent-400'"
                  class="font-mono text-[10px]">&lsaquo;</button>
          <span class="flex-1 text-center font-mono text-[9px] uppercase tracking-[0.14em] text-slate-500">
            page <span class="text-slate-300" x-text="page"></span> / <span x-text="pageCount"></span>
          </span>
          <button type="button" @click="gotoPage(page + 1)" :disabled="page === pageCount"
                  :class="page === pageCount ? 'text-slate-700' : 'text-slate-400 hover:text-accent-400'"
                  class="font-mono text-[10px]">&rsaquo;</button>
          <button type="button" @click="gotoPage(pageCount)" :disabled="page === pageCount"
                  :class="page === pageCount ? 'text-slate-700' : 'text-slate-400 hover:text-accent-400'"
                  class="font-mono text-[10px]">&raquo;</button>
        </div>

        <div x-show="selectedFeature !== null" class="flex items-center gap-2 border-t border-ink-600 bg-ink-900/50 px-4 py-1.5">
          <span class="font-mono text-[9px] uppercase tracking-[0.16em] text-accent-400">selected</span>
          <span class="font-mono text-[10px] text-slate-200" x-text="'F' + selectedFeature"></span>
          <span class="font-mono text-[9px] text-slate-500" x-text="selectedFeature !== null ? geometryTypeOf(selectedFeature) : ''"></span>
          <span class="flex-1"></span>
          <button type="button" @click="clearSelection()"
                  class="font-mono text-[9px] uppercase tracking-[0.14em] text-slate-500 hover:text-slate-300">clear</button>
        </div>
      </section>

      <!-- ══ export ═════════════════════════════════════════════ -->
      <button type="button" @click="open.export = !open.export"
              class="flex w-full items-center gap-2 border-y border-ink-600 bg-ink-900/40 px-4 py-1.5 hover:bg-ink-900/70">
        <span class="font-mono text-[9px] uppercase tracking-[0.22em] text-slate-500">export</span>
        <span class="h-px flex-1 bg-ink-600"></span>
        <span class="font-mono text-[10px] leading-none text-slate-600" x-text="open.export ? '–' : '+'"></span>
      </button>

      <section x-show="open.export" class="px-4 py-3">
        <div class="flex gap-1.5">
          <button type="button" @click="exportGeoJson()"
                  class="flex-1 border border-accent-500/50 bg-accent-500/10 px-2 py-1.5 text-left text-accent-200 hover:bg-accent-500/20">
            <span class="block font-mono text-[10px] uppercase tracking-[0.14em]">geojson</span>
            <span class="mt-0.5 block font-mono text-[9px] text-slate-500">geometry + properties</span>
          </button>
          <button type="button" @click="exportCsv()"
                  class="flex-1 border border-ink-500 px-2 py-1.5 text-left text-slate-300 hover:bg-ink-700">
            <span class="block font-mono text-[10px] uppercase tracking-[0.14em]">csv</span>
            <span class="mt-0.5 block font-mono text-[9px] text-slate-500">properties + centroid</span>
          </button>
        </div>

        <p class="mt-2 font-mono text-[9px] leading-relaxed text-slate-600">
          Exports the layer as it stands now, including any Integrity repairs or axis swap.
        </p>

        <div x-show="lastExport" class="mt-2 border-l-2 border-emerald-500/70 bg-emerald-500/[0.07] py-1.5 pl-2 pr-2">
          <p class="font-mono text-[9px] uppercase tracking-[0.16em] text-emerald-300">written</p>
          <p class="mt-0.5 break-all font-mono text-[10px] text-slate-300" x-text="lastExport ? lastExport.name : ''"></p>
          <p class="font-mono text-[9px] text-slate-500">
            <span x-text="lastExport ? num(lastExport.rows) : ''"></span> rows ·
            <span x-text="lastExport ? lastExport.note : ''"></span>
          </p>
        </div>
      </section>

    </div>
  </template>
</div>`;
}

export function register(Alpine, store) {
  Alpine.data('dataExplorerPanel', () => dataExplorerComponent(store));
}

export default { template, register, id: 'data' };
