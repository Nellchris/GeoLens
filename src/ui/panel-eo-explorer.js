/**
 * panel-eo-explorer.js — Phase 4: raster upload and band view.
 *
 * The observation deck. Where the Integrity panel is a lab report and the Data
 * Explorer a bench, this is a signal panel: channels, gain, and a readout of
 * what each band actually contains.
 *
 * Everything it shows comes from the shared registry — the raster's band
 * arrays through store.layerData(id), its statistics from layer.metadata, its
 * band and stretch choices from layer.render. Nothing is cached here, which is
 * why the render survives a trip to another panel and back.
 */

import { RASTER_EXTENSIONS, MAX_RASTER_BYTES } from '../core/raster-loader.js';
import { ingestFiles } from '../core/ingest.js';
import { mapManager, RAMP_NAMES, rampGradient } from '../map/map-manager.js';
import {
  INDICES, INDEX_IDS, availableIndices, defaultRoleBands, calculateIndex, describeIndexValue,
} from '../core/spectral-indices.js';
import { formatBytes } from '../core/vector-loader.js';
import { panelEmpty } from './parts.js';

/** Channel slots for composite mode, in the order the eye expects them. */
// Through custom properties, because a green that reads on a dark panel is
// well under AA on a white one — see theme.css.
const CHANNELS = [
  { slot: 0, label: 'R', color: 'var(--gl-chan-r)' },
  { slot: 1, label: 'G', color: 'var(--gl-chan-g)' },
  { slot: 2, label: 'B', color: 'var(--gl-chan-b)' },
];

/**
 * Composite suggestions. Band *numbers* here are 1-based, as every sensor
 * guide writes them; what they mean depends entirely on the sensor, which is
 * why these are offered as suggestions and labelled with their band numbers
 * rather than as facts about the file.
 */
function presetsFor(bandCount) {
  if (bandCount < 4) return [];
  return [
    { name: 'True colour', bands: [3, 2, 1], note: 'assumes 1=blue, 2=green, 3=red' },
    { name: 'False colour NIR', bands: [4, 3, 2], note: 'assumes 4=NIR — vegetation reads red' },
    { name: 'Agriculture', bands: [5, 4, 3], note: 'assumes 5=SWIR — crops separate from bare soil' },
  ].filter((p) => p.bands.every((b) => b <= bandCount));
}

export function eoExplorerComponent(store) {
  return {
    selectedLayerId: null,
    dragging: false,
    busy: false,
    /** True while index arithmetic is running, so the panel can show it. */
    indexBusy: false,
    // What a first look should show: the upload, the comparison and the
    // channel switch. Per-band statistics and the stretch sliders are for
    // when you have decided what you are looking at.
    open: { upload: false, info: false, compare: true, channels: true, stretch: false },
    /** What each raster's visibility was before compare mode took over. */
    visibilityBefore: {},
    channels: CHANNELS,
    ramps: RAMP_NAMES,
    maxLabel: formatBytes(MAX_RASTER_BYTES),
    acceptList: RASTER_EXTENSIONS.join(','),
    extensionHint: RASTER_EXTENSIONS.join(' · '),

    init() {
      // Only rasters mean anything here, so a vector chosen in the shared
      // layer list is left alone rather than forced into this panel.
      store.subscribe((event, payload) => {
        if (event !== 'ui:select' || !payload || !payload.id) return;
        const layer = store.getLayer(payload.id);
        if (layer && layer.type === 'raster' && payload.id !== this.selectedLayerId) {
          this.selectRaster(payload.id);
        }
      });

      // The divider reports every frame of a drag; the registry is the one
      // place the position lives, so the panel's readout and the map's clip
      // can never disagree.
      mapManager.onCompareSplit = (split) => store.setCompare({ split });

      // Follow the registry: show a raster the moment it arrives, however it
      // was loaded — the Data Explorer's dropzone takes GeoTIFFs too — and let
      // go of one that has been removed.
      this.$watch('$store.app.layers.length', (count, previous) => {
        const rasters = store.rasterLayers;
        if (!rasters.length) { this.selectedLayerId = null; return; }

        const newest = store.layers[store.layers.length - 1];
        if (count > (previous ?? 0) && newest && newest.type === 'raster') {
          this.selectedLayerId = newest.id;
          return;
        }
        if (!rasters.some((l) => l.id === this.selectedLayerId)) {
          this.selectedLayerId = rasters[rasters.length - 1].id;
        }
      });
      const existing = store.rasterLayers;
      if (existing.length) this.selectedLayerId = existing[existing.length - 1].id;
    },

    // ── registry reads ──
    get rasters() { return store.rasterLayers; },
    get layer() { return this.selectedLayerId ? store.getLayer(this.selectedLayerId) : null; },
    get meta() { return this.layer ? this.layer.metadata : null; },
    get render() { return (this.layer && this.layer.render) || {}; },
    get bands() { return (this.meta && this.meta.bands) || []; },
    get bandCount() { return this.bands.length; },
    get presets() { return presetsFor(this.bandCount); },
    get compare() { return store.compare; },
    get comparing() { return store.compare.active; },
    get canCompare() { return store.canCompare; },
    get splitPercent() { return Math.round(store.compare.split * 100); },

    /** Which side of the comparison a layer is on, for the selector chips. */
    sideOf(layerId) {
      if (!this.comparing) return '';
      if (store.compare.leftId === layerId) return 'A';
      if (store.compare.rightId === layerId) return 'B';
      return '';
    },

    nameOf(layerId) {
      const layer = store.getLayer(layerId);
      return layer ? layer.name : '—';
    },

    get isRgb() { return this.render.mode === 'rgb'; },
    get isIndex() { return this.render.mode === 'index'; },
    get canComposite() { return this.bandCount >= 2; },

    /** Index mode needs at least one index the raster has the bands for. */
    get canIndex() { return availableIndices(this.bandCount).length > 0; },

    /**
     * Every index, with the ones this raster cannot produce marked rather
     * than hidden — "NDBI needs 5 bands, you have 4" is more use than a
     * missing entry.
     */
    get indexOptions() {
      return INDEX_IDS.map((id) => {
        const def = INDICES[id];
        return {
          id,
          name: def.name,
          title: def.title,
          formula: def.formula,
          minBands: def.minBands,
          available: this.bandCount >= def.minBands,
        };
      });
    },

    get indexDef() { return this.render.index ? INDICES[this.render.index] : null; },

    /** Summary statistics for the index on display, from the registry. */
    get indexStats() {
      const meta = this.meta;
      if (!meta || !meta.indices || !this.render.index) return null;
      return meta.indices[this.render.index] || null;
    },

    /** Which band each of the current index's roles is reading, 1-based. */
    get indexRoleBands() {
      if (!this.indexDef) return [];
      return this.roleBandsFor(this.indexDef.id);
    },

    get indexGradient() {
      return rampGradient(this.indexDef ? this.indexDef.ramp : 'viridis');
    },

    get indexRange() {
      const stats = this.indexStats;
      const stretch = this.render.indexStretch;
      if (stretch && Number.isFinite(stretch.min)) return stretch;
      if (stats) return { min: stats.min, max: stats.max };
      return { min: -1, max: 1 };
    },

    get indexReading() {
      const stats = this.indexStats;
      if (!stats || !this.indexDef) return '';
      return describeIndexValue(this.indexDef.id, stats.mean);
    },

    /** The band slots the stretch controls act on, in channel order. */
    get activeChannels() {
      if (!this.layer) return [];
      if (this.isRgb) {
        return CHANNELS.map((c) => ({
          ...c,
          bandIndex: (this.render.bands || [0, 1, 2])[c.slot] ?? 0,
        }));
      }
      return [{ slot: 0, label: 'V', color: '#8b9aab', bandIndex: this.render.band ?? 0 }];
    },

    bandOf(index) { return this.bands[index] || { min: 0, max: 1, mean: 0, p2: 0, p98: 1 }; },

    stretchFor(bandIndex) {
      const entry = (this.render.stretch || [])[bandIndex];
      if (entry) return entry;
      const band = this.bandOf(bandIndex);
      return { min: band.min, max: band.max };
    },

    // ── formatting ──
    bytes(n) { return formatBytes(n); },
    num(n) { return Number.isFinite(n) ? n.toLocaleString() : '—'; },

    /** Band values span wildly different magnitudes; show what is readable. */
    val(n) {
      if (!Number.isFinite(n)) return '—';
      const abs = Math.abs(n);
      if (abs === 0) return '0';
      if (abs >= 10000 || abs < 0.001) return n.toExponential(2);
      if (Number.isInteger(n)) return String(n);
      return n.toFixed(abs < 1 ? 4 : 2);
    },

    step(bandIndex) {
      const band = this.bandOf(bandIndex);
      const span = band.max - band.min;
      if (!Number.isFinite(span) || span <= 0) return 1;
      return span / 500;
    },

    get pixelLabel() {
      const m = this.meta;
      if (!m || !m.pixelSize) return '—';
      const [x, y] = m.pixelSize;
      const unit = m.pixelUnits === 'deg' ? '°' : ' m';
      const fmt = (v) => (m.pixelUnits === 'deg' ? v.toFixed(6) : v.toFixed(2));
      return `${fmt(x)}${unit} × ${fmt(y)}${unit}`;
    },

    get extentLabel() {
      const b = this.meta && this.meta.bbox;
      if (!b) return null;
      return {
        x: `${b[0].toFixed(5)} … ${b[2].toFixed(5)}`,
        y: `${b[1].toFixed(5)} … ${b[3].toFixed(5)}`,
      };
    },

    get stretchLabel() {
      const source = this.isIndex ? this.render.indexStretchSource : this.render.stretchSource;
      if (source === 'p2p98') return 'auto · 2–98%';
      if (source === 'minmax') return 'full range';
      return 'manual';
    },

    // ── upload ──
    onDragOver(event) { event.preventDefault(); this.dragging = true; },
    onDragLeave() { this.dragging = false; },
    onDrop(event) {
      event.preventDefault();
      this.dragging = false;
      if (event.dataTransfer && event.dataTransfer.files.length) this.handleFiles(event.dataTransfer.files);
    },
    onPick(event) {
      if (event.target.files && event.target.files.length) this.handleFiles(event.target.files);
      event.target.value = '';
    },
    async handleFiles(fileList) {
      this.busy = true;
      await ingestFiles(store, fileList, {
        onLayer: (layer) => {
          mapManager.fitToLayer(layer.id);
          if (layer.type === 'raster') {
            this.selectedLayerId = layer.id;
            this.open.upload = false;
          } else {
            // A vector dropped here still belongs in the Data Explorer.
            store.setActivePanel('data');
          }
        },
      });
      this.busy = false;
    },

    // ── layer actions ──
    selectRaster(id) {
      this.selectedLayerId = id;
      store.selectLayer(id, { silent: true });
    },
    zoomTo() { if (this.layer) mapManager.fitToLayer(this.layer.id, { padding: 40 }); },
    toggleVisibility() { if (this.layer) store.toggleVisibility(this.layer.id); },
    remove() { if (this.layer) store.removeLayer(this.layer.id); },

    // ── render controls ──
    setRender(patch) {
      if (!this.layer) return;
      store.updateLayerRender(this.layer.id, patch);
    },

    // ── swipe comparison ──

    /**
     * Enter or leave the comparison. Entering shows the two chosen rasters
     * and hides the rest, because a third raster stacked under the swipe
     * would be invisible but still change what you see through the gaps.
     * Leaving puts every raster's visibility back as the user had it.
     */
    toggleCompare() {
      if (this.comparing) { this.exitCompare(); return; }
      if (!this.canCompare) return;

      // Default to load order, oldest on the left: for two dates of the same
      // ground that is nearly always the earlier one, and it is predictable
      // when it is not.
      const rasters = this.rasters;
      const known = (id) => id && rasters.some((r) => r.id === id);
      const leftId = known(store.compare.leftId) ? store.compare.leftId : rasters[0].id;
      const rightId = known(store.compare.rightId) && store.compare.rightId !== leftId
        ? store.compare.rightId
        : (rasters.filter((r) => r.id !== leftId).slice(-1)[0] || {}).id;
      if (!rightId) return;

      this.visibilityBefore = {};
      for (const r of rasters) this.visibilityBefore[r.id] = r.visible;
      store.setCompare({ active: true, leftId, rightId });
      this.syncCompareVisibility();
      this.selectedLayerId = leftId;
    },

    exitCompare() {
      store.setCompare({ active: false });
      for (const [id, visible] of Object.entries(this.visibilityBefore)) {
        store.setVisibility(id, visible);
      }
      this.visibilityBefore = {};
    },

    /** Put a layer on one side; choosing the other side's layer swaps them. */
    setSide(side, layerId) {
      const { leftId, rightId } = store.compare;
      if (side === 'left') {
        store.setCompare(layerId === rightId ? { leftId: layerId, rightId: leftId } : { leftId: layerId });
      } else {
        store.setCompare(layerId === leftId ? { rightId: layerId, leftId: rightId } : { rightId: layerId });
      }
      this.syncCompareVisibility();
      this.selectedLayerId = layerId;
    },

    swapSides() {
      store.setCompare({ leftId: store.compare.rightId, rightId: store.compare.leftId });
    },

    syncCompareVisibility() {
      if (!this.comparing) return;
      const { leftId, rightId } = store.compare;
      for (const r of this.rasters) {
        if (!(r.id in this.visibilityBefore)) this.visibilityBefore[r.id] = r.visible;
        store.setVisibility(r.id, r.id === leftId || r.id === rightId);
      }
    },

    setSplit(percent) {
      store.setCompare({ split: Number(percent) / 100 });
    },

    /**
     * Two rasters can be compared whether or not they cover the same ground,
     * but a swipe between non-overlapping extents says nothing, so say so.
     */
    get compareOverlaps() {
      if (!this.comparing) return true;
      const a = (store.getLayer(store.compare.leftId) || {}).metadata;
      const b = (store.getLayer(store.compare.rightId) || {}).metadata;
      if (!a || !b || !a.bbox || !b.bbox) return true;
      return a.bbox[0] <= b.bbox[2] && b.bbox[0] <= a.bbox[2]
        && a.bbox[1] <= b.bbox[3] && b.bbox[1] <= a.bbox[3];
    },

    setMode(mode) {
      if (mode === 'rgb' && !this.canComposite) return;
      if (mode === 'index') {
        if (!this.canIndex) return;
        // Returning to index mode should land on the index you left, already
        // computed; only a first visit has to choose and compute one.
        const current = this.render.index;
        if (current && INDICES[current] && this.bandCount >= INDICES[current].minBands) {
          if (this.ensureIndex(current)) {
            this.setRender({ mode: 'index' });
            return;
          }
        }
        const first = availableIndices(this.bandCount)[0];
        if (first) this.selectIndex(first.id);
        return;
      }
      this.setRender({ mode });
    },

    // ── spectral indices ──

    roleBandsFor(indexName) {
      const stored = this.render.indexRoles && this.render.indexRoles[indexName];
      if (Array.isArray(stored) && stored.length) return [...stored];
      return defaultRoleBands(indexName, this.bandCount);
    },

    /**
     * Compute an index if it is not already on this raster for these bands.
     *
     * The values live on the raster in the raw-data map, beside the band
     * arrays — megabytes of Float32Array have no business in a reactive
     * store — while the summary numbers go to the registry, where the panel
     * can read them.
     *
     * @returns {object|null} the summary, or null if it cannot be computed
     */
    ensureIndex(indexName, roleBands = null) {
      const layer = this.layer;
      const def = INDICES[indexName];
      if (!layer || !def || this.bandCount < def.minBands) return null;

      const raster = store.layerData(layer.id);
      if (!raster || !raster.bands) return null;

      const bands = roleBands || this.roleBandsFor(indexName);
      const existing = raster.indices && raster.indices[indexName];
      const summary = this.indexStatsFor(indexName);
      if (existing && summary && String(summary.roleBands) === String(bands)) return summary;

      const arrays = bands.map((number) => raster.bands[number - 1]);
      if (arrays.some((a) => !a)) return null;

      let result;
      try {
        result = calculateIndex(arrays, indexName, { nodata: raster.nodata });
      } catch (err) {
        store.setUploadStatus('error', `Could not compute ${def.name}: ${err.message}`, {}, 'INDEX_FAILED');
        return null;
      }

      raster.indices = { ...(raster.indices || {}), [indexName]: result };
      return store.recordIndex(layer.id, indexName, {
        ...result,
        roleBands: bands,
        computedAt: new Date().toISOString(),
      });
    },

    indexStatsFor(indexName) {
      const meta = this.meta;
      return meta && meta.indices ? meta.indices[indexName] || null : null;
    },

    /**
     * Index arithmetic walks every pixel on the main thread. On a small scene
     * that is a few milliseconds, on a large one closer to a second, and a
     * frozen panel with no explanation is the worst of the two outcomes. So
     * the flag is set, a frame is yielded, and only then does the work start.
     */
    async computing(fn) {
      if (this.indexBusy) return null;
      this.indexBusy = true;
      try {
        await new Promise((resolve) => setTimeout(resolve, 16));
        return fn();
      } finally {
        this.indexBusy = false;
      }
    },

    /** Switch to an index, computing it if this is its first showing. */
    async selectIndex(indexName) {
      const def = INDICES[indexName];
      if (!def || this.bandCount < def.minBands) return;

      const bands = this.roleBandsFor(indexName);
      const summary = await this.computing(() => this.ensureIndex(indexName, bands));
      if (!summary) return;

      this.setRender({
        mode: 'index',
        index: indexName,
        indexRamp: def.ramp,
        indexRoles: { ...(this.render.indexRoles || {}), [indexName]: bands },
        indexStretch: { min: summary.min, max: summary.max },
        indexStretchSource: 'minmax',
      });
    },

    /** Point one of the index's roles at a different band and recompute. */
    async setIndexRole(roleIndex, bandNumber) {
      const def = this.indexDef;
      if (!def) return;
      const bands = this.roleBandsFor(def.id);
      bands[roleIndex] = Number(bandNumber);

      const raster = store.layerData(this.layer.id);
      if (raster && raster.indices) delete raster.indices[def.id];

      const summary = await this.computing(() => this.ensureIndex(def.id, bands));
      if (!summary) return;
      this.setRender({
        indexRoles: { ...(this.render.indexRoles || {}), [def.id]: bands },
        indexStretch: { min: summary.min, max: summary.max },
        indexStretchSource: 'minmax',
      });
    },

    setIndexStretch(key, value) {
      const current = this.indexRange;
      this.setRender({
        indexStretch: { ...current, [key]: Number(value) },
        indexStretchSource: 'manual',
      });
    },

    indexStep() {
      const stats = this.indexStats;
      if (!stats) return 0.01;
      const span = stats.max - stats.min;
      return span > 0 ? span / 400 : 0.01;
    },

    describeValue(value) {
      return this.indexDef ? describeIndexValue(this.indexDef.id, value) : '';
    },

    setBand(index) { this.setRender({ band: index, mode: 'single' }); },

    setChannel(slot, bandIndex) {
      const bands = [...(this.render.bands || [0, 1, 2])];
      bands[slot] = Number(bandIndex);
      this.setRender({ bands, mode: 'rgb' });
    },

    /** Preset band numbers are 1-based; the render options are 0-based. */
    applyPreset(preset) {
      this.setRender({ mode: 'rgb', bands: preset.bands.map((n) => n - 1) });
    },

    presetActive(preset) {
      if (!this.isRgb) return false;
      const current = this.render.bands || [];
      return preset.bands.every((n, i) => current[i] === n - 1);
    },

    setRamp(name) { this.setRender({ ramp: name }); },
    setOpacity(value) { this.setRender({ opacity: Number(value) }); },

    setStretch(bandIndex, key, value) {
      const stretch = (this.render.stretch || []).map((s) => ({ ...s }));
      while (stretch.length < this.bandCount) {
        const band = this.bandOf(stretch.length);
        stretch.push({ min: band.min, max: band.max });
      }
      stretch[bandIndex] = { ...stretch[bandIndex], [key]: Number(value) };
      this.setRender({ stretch, stretchSource: 'manual' });
    },

    /**
     * Clip to the 2nd–98th percentile — the standard first move in EO display.
     * A few extreme pixels (sensor glint, a cloud, a nodata edge) routinely own
     * most of a band's range, which leaves everything else crowded into a
     * narrow grey band. Dropping the outer 2% at each end spends the whole
     * 0–255 display range on the values that are actually in the scene.
     */
    autoStretch() {
      if (this.isIndex) {
        const stats = this.indexStats;
        if (!stats) return;
        this.setRender({
          indexStretch: { min: stats.p2, max: stats.p98 },
          indexStretchSource: 'p2p98',
        });
        return;
      }
      const stretch = this.bands.map((b) => ({ min: b.p2, max: b.p98 }));
      this.setRender({ stretch, stretchSource: 'p2p98' });
    },

    fullRange() {
      if (this.isIndex) {
        const stats = this.indexStats;
        if (!stats) return;
        this.setRender({
          indexStretch: { min: stats.min, max: stats.max },
          indexStretchSource: 'minmax',
        });
        return;
      }
      const stretch = this.bands.map((b) => ({ min: b.min, max: b.max }));
      this.setRender({ stretch, stretchSource: 'minmax' });
    },
  };
}

export function template() {
  return `
<div x-data="eoExplorerPanel" class="flex flex-col">

  <!-- ══ upload ═══════════════════════════════════════════════ -->
  <button type="button" x-show="$store.app.layers.length" @click="open.upload = !open.upload"
          :class="open.upload && 'is-open'"
          class="gl-section-head flex w-full items-center gap-2 border-b border-ink-600 px-4 py-1.5">
    <span class="font-mono text-[12px] uppercase tracking-[0.1em] text-slate-500">load raster</span>
    <span class="h-px flex-1 bg-ink-600"></span>
    <span class="font-mono text-[14px] leading-none text-slate-600" x-text="open.upload ? '–' : '+'"></span>
  </button>

  <section x-show="open.upload && $store.app.layers.length" class="px-4 py-3">
    <div
      @dragover="onDragOver($event)" @dragleave="onDragLeave()" @drop="onDrop($event)"
      :class="dragging ? 'border-accent-500 bg-accent-500/10' : 'border-ink-500 hover:border-ink-500/80 hover:bg-ink-700/40'"
      class="flex flex-col items-center gap-1.5 border border-dashed px-4 py-4 text-center transition-colors">
      <svg class="h-5 w-5 text-slate-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
        <rect x="3" y="3" width="18" height="18" rx="1" />
        <path d="M3 9h18M3 15h18M9 3v18M15 3v18" stroke-opacity="0.55" />
      </svg>
      <p class="text-xs text-slate-300">
        Drop a GeoTIFF, or
        <label class="cursor-pointer font-medium text-accent-400 underline decoration-dotted hover:text-accent-300">
          browse
          <input type="file" class="hidden" multiple :accept="acceptList" @change="onPick($event)" />
        </label>
      </p>
      <p class="font-mono text-[12px] leading-relaxed text-slate-600">
        <span x-text="extensionHint"></span> · max <span x-text="maxLabel"></span>
      </p>
    </div>

    <div x-show="$store.app.uploadStatus.state === 'loading'"
         class="mt-2 flex items-center gap-2 border border-accent-500/30 bg-accent-500/10 px-3 py-2 text-xs text-accent-300">
      <svg class="h-3.5 w-3.5 shrink-0 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
        <path d="M12 3a9 9 0 1 0 9 9" stroke-linecap="round" />
      </svg>
      <span class="truncate" x-text="$store.app.uploadStatus.message"></span>
    </div>

    <div x-show="$store.app.uploadStatus.state === 'error'"
         class="mt-2 border-l-2 border-rose-500 bg-rose-500/[0.08] py-1.5 pl-2 pr-2">
      <div class="flex items-start justify-between gap-2">
        <p class="text-[14px] font-medium leading-snug text-rose-200" x-text="$store.app.uploadStatus.message"></p>
        <button type="button" @click="$store.app.resetUploadStatus()"
                class="shrink-0 font-mono text-[12px] uppercase tracking-[0.08em] text-rose-300/60 hover:text-rose-200">dismiss</button>
      </div>
      <p x-show="$store.app.uploadStatus.detail?.hint" class="mt-0.5 text-[14px] leading-relaxed text-rose-200/70"
         x-text="$store.app.uploadStatus.detail?.hint"></p>
      <p class="mt-1 font-mono text-[12px] uppercase tracking-[0.08em] text-rose-300/50" x-text="$store.app.uploadStatus.errorCode"></p>
    </div>
  </section>

  <template x-if="!rasters.length">
    <div>${panelEmpty({
      icon: 'eo',
      title: 'Bands, indices & date comparison',
      needs: 'Upload a GeoTIFF to explore its bands, build composites, compute NDVI, NDWI or NDBI, and swipe one date against another.',
      hint: '.tif · .tiff · .geotiff',
    })}</div>
  </template>

  <!-- ══ raster selector (only with more than one) ═════════════ -->
  <div x-show="rasters.length > 1" class="flex flex-wrap gap-1 border-t border-ink-600 px-4 py-2">
    <template x-for="r in rasters" :key="r.id">
      <button type="button" @click="selectRaster(r.id)"
              :class="r.id === selectedLayerId ? 'border-accent-500/60 bg-accent-500/10 text-accent-200' : 'border-ink-500 text-slate-400 hover:text-slate-200'"
              class="flex max-w-[11rem] items-center gap-1 border px-1.5 py-0.5 font-mono text-[14px]">
        <span x-show="sideOf(r.id)" class="shrink-0 bg-slate-200 px-1 text-[12px] font-semibold text-ink-900"
              x-text="sideOf(r.id)"></span>
        <span class="truncate" x-text="r.name"></span>
      </button>
    </template>
  </div>

  <!-- ══ compare ══════════════════════════════════ -->
  <template x-if="rasters.length">
    <div>
      <button type="button" @click="open.compare = !open.compare"
              class="flex w-full items-center gap-2 border-t border-ink-600 bg-ink-900/40 px-4 py-1.5 hover:bg-ink-900/70">
        <span class="font-mono text-[12px] uppercase tracking-[0.1em] text-slate-500">compare</span>
        <span class="h-px flex-1 bg-ink-600"></span>
        <span x-show="comparing" class="font-mono text-[12px] uppercase tracking-[0.07em] text-accent-400"
              x-text="'swipe ' + splitPercent + '%'"></span>
        <span class="font-mono text-[14px] leading-none text-slate-600" x-text="open.compare ? '–' : '+'"></span>
      </button>

      <div x-show="open.compare" x-transition.opacity class="border-t border-ink-700/60 px-4 py-3">
        <button type="button" @click="toggleCompare()" :disabled="!canCompare && !comparing"
                :class="comparing ? 'border-accent-500/60 bg-accent-500/10 text-accent-200'
                  : (canCompare ? 'border-ink-500 text-slate-300 hover:border-ink-400 hover:text-slate-100'
                                : 'border-ink-700 text-slate-700 cursor-not-allowed')"
                class="w-full border px-2 py-1.5 font-mono text-[14px] uppercase tracking-[0.08em]"
                x-text="comparing ? 'exit comparison' : 'swipe compare'"></button>

        <p x-show="!canCompare && !comparing" class="mt-1.5 font-mono text-[12px] leading-relaxed text-slate-600">
          Load a second raster to compare two dates of the same ground.
        </p>

        <template x-if="comparing">
          <div class="mt-3">
            <div class="space-y-1">
              <template x-for="side in [{key:'left', badge:'A', label:'left of divider', id: compare.leftId},
                                        {key:'right', badge:'B', label:'right of divider', id: compare.rightId}]"
                        :key="side.key">
                <div class="flex items-center gap-2">
                  <span class="w-4 shrink-0 bg-slate-200 text-center font-mono text-[12px] font-semibold text-ink-900"
                        x-text="side.badge"></span>
                  <select @change="setSide(side.key, $event.target.value)"
                          class="min-w-0 flex-1 border border-ink-500 bg-ink-800 px-1.5 py-1 font-mono text-[14px] text-slate-200 focus:border-accent-500 focus:outline-none">
                    <template x-for="r in rasters" :key="r.id">
                      <option :value="r.id" :selected="r.id === side.id" x-text="r.name"></option>
                    </template>
                  </select>
                </div>
              </template>
            </div>

            <div class="mt-2 flex items-center gap-2">
              <button type="button" @click="swapSides()"
                      class="border border-ink-500 px-1.5 py-0.5 font-mono text-[14px] text-slate-400 hover:text-slate-200">
                swap sides
              </button>
              <button type="button" @click="setSplit(50)"
                      class="border border-ink-500 px-1.5 py-0.5 font-mono text-[14px] text-slate-400 hover:text-slate-200">
                centre
              </button>
            </div>

            <label class="mt-2.5 flex items-center gap-2">
              <span class="w-10 shrink-0 font-mono text-[12px] uppercase tracking-[0.1em] text-slate-600">swipe</span>
              <input type="range" min="0" max="100" step="0.5" :value="splitPercent"
                     @input="setSplit($event.target.value)"
                     class="h-1 min-w-0 flex-1 cursor-pointer" />
              <span class="w-10 shrink-0 text-right font-mono text-[14px] tabular-nums text-slate-300"
                    x-text="splitPercent + '%'"></span>
            </label>

            <p x-show="!compareOverlaps" class="mt-2 border border-amber-500/40 bg-amber-500/5 px-2 py-1 font-mono text-[12px] leading-relaxed text-amber-300">
              These two cover different ground — the swipe will show one, then the other, not the same place twice.
            </p>

            <p class="mt-2 font-mono text-[12px] leading-relaxed text-slate-600">
              Each side keeps its own bands, index and stretch. Pick a side above, then set it below —
              NDVI against true colour is a fair comparison if that is what you meant.
            </p>
          </div>
        </template>
      </div>
    </div>
  </template>

  <template x-if="layer">
    <div>

      <!-- ══ raster info ════════════════════════════════════════ -->
      <button type="button" @click="open.info = !open.info"
              :class="open.info && 'is-open'"
              class="gl-section-head flex w-full items-center gap-2 border-y border-ink-600 px-4 py-1.5">
        <span class="font-mono text-[12px] uppercase tracking-[0.1em] text-slate-500">raster</span>
        <span class="h-px flex-1 bg-ink-600"></span>
        <span class="font-mono text-[14px] leading-none text-slate-600" x-text="open.info ? '–' : '+'"></span>
      </button>

      <section x-show="open.info" class="gl-instrument-bleed relative border-b border-ink-600 px-4 py-3.5">
        <span class="pointer-events-none absolute left-1.5 top-1.5 h-2 w-2 border-l border-t border-ink-500"></span>
        <span class="pointer-events-none absolute right-1.5 top-1.5 h-2 w-2 border-r border-t border-ink-500"></span>
        <span class="pointer-events-none absolute bottom-1.5 left-1.5 h-2 w-2 border-b border-l border-ink-500"></span>
        <span class="pointer-events-none absolute bottom-1.5 right-1.5 h-2 w-2 border-b border-r border-ink-500"></span>

        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0">
            <p class="font-mono text-[12px] uppercase tracking-[0.1em] text-slate-500">dimensions</p>
            <p class="mt-1.5 font-mono text-[20px] leading-none tracking-tight text-slate-50"
               x-text="num(meta.width) + ' × ' + num(meta.height)"></p>
          </div>
          <div class="shrink-0 text-right">
            <p class="font-mono text-[12px] uppercase tracking-[0.1em] text-slate-500">bands</p>
            <p class="mt-1.5 font-mono text-[20px] leading-none tracking-tight text-slate-50" x-text="meta.bandCount"></p>
          </div>
        </div>

        <dl class="mt-3 grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-[3px] font-mono text-[14px]">
          <dt class="uppercase tracking-[0.07em] text-slate-600">crs</dt>
          <dd :class="meta.crs === 'UNRESOLVED' ? 'text-amber-400' : 'text-slate-300'" x-text="meta.crs"></dd>
          <dt class="uppercase tracking-[0.07em] text-slate-600">pixel</dt>
          <dd class="text-slate-300" x-text="pixelLabel"></dd>
          <dt class="uppercase tracking-[0.07em] text-slate-600">type</dt>
          <dd class="text-slate-300">
            <span x-text="meta.dataType"></span>
            <span class="text-slate-600" x-text="meta.nodata !== null && meta.nodata !== undefined ? ' · nodata ' + meta.nodata : ' · no nodata'"></span>
          </dd>
          <template x-if="extentLabel">
            <dt class="uppercase tracking-[0.07em] text-slate-600">extent x</dt>
          </template>
          <template x-if="extentLabel">
            <dd class="text-slate-300" x-text="extentLabel.x"></dd>
          </template>
          <template x-if="extentLabel">
            <dt class="uppercase tracking-[0.07em] text-slate-600">extent y</dt>
          </template>
          <template x-if="extentLabel">
            <dd class="text-slate-300" x-text="extentLabel.y"></dd>
          </template>
          <dt class="uppercase tracking-[0.07em] text-slate-600">source</dt>
          <dd class="truncate text-slate-300" x-text="meta.formatLabel + ' · ' + bytes(meta.fileSize)"></dd>
        </dl>

        <p x-show="meta.bboxApproximate" class="mt-2 font-mono text-[12px] leading-relaxed text-amber-400/80">
          Placed from reprojected corners — a projected grid is not axis-aligned in lon/lat, so the fit is approximate.
        </p>
        <p x-show="meta.downsampled" class="mt-2 font-mono text-[12px] leading-relaxed text-amber-400/80">
          Preview at <span x-text="num(meta.width) + '×' + num(meta.height)"></span>,
          downsampled from <span x-text="num(meta.sourceWidth) + '×' + num(meta.sourceHeight)"></span>.
        </p>

        <!-- per-band readout -->
        <div class="mt-3">
          <div class="flex items-center gap-2 pb-1">
            <span class="font-mono text-[12px] uppercase tracking-[0.09em] text-slate-600">band statistics</span>
            <span class="h-px flex-1 bg-ink-600"></span>
            <span class="font-mono text-[12px] uppercase tracking-[0.07em] text-slate-500">min · max · mean</span>
          </div>
          <ul class="divide-y divide-ink-700/70 border-y border-ink-700/70">
            <template x-for="b in bands" :key="b.index">
              <li class="flex items-baseline gap-2 py-[3px] font-mono text-[14px]"
                  :class="activeChannels.some(c => c.bandIndex === b.index) ? 'text-slate-200' : 'text-slate-500'">
                <span class="w-6 shrink-0" :class="activeChannels.some(c => c.bandIndex === b.index) ? 'text-accent-400' : 'text-slate-600'"
                      x-text="'B' + (b.index + 1)"></span>
                <span class="flex-1 text-right" x-text="val(b.min)"></span>
                <span class="flex-1 text-right" x-text="val(b.max)"></span>
                <span class="flex-1 text-right text-slate-500" x-text="val(b.mean)"></span>
              </li>
            </template>
          </ul>
          <p class="mt-1.5 font-mono text-[12px] leading-relaxed text-slate-600">
            From every <span x-text="bands[0]?.stride"></span><span x-text="bands[0]?.stride === 1 ? ' pixel' : 'th pixel'"></span>
            (<span x-text="num(bands[0]?.sampled)"></span> samples), nodata excluded.
          </p>
        </div>

        <div x-show="(meta.warnings || []).length" class="mt-2 space-y-0.5">
          <template x-for="w in (meta.warnings || [])" :key="w">
            <p class="border-l-2 border-amber-500/60 py-0.5 pl-2 text-[14px] leading-snug text-amber-300/80" x-text="w"></p>
          </template>
        </div>

        <div class="mt-3 flex gap-1.5">
          <button type="button" @click="zoomTo()"
                  class="border border-ink-500 px-2 py-0.5 font-mono text-[14px] uppercase tracking-[0.08em] text-slate-300 hover:bg-ink-700">zoom to</button>
          <button type="button" @click="toggleVisibility()"
                  class="border border-ink-500 px-2 py-0.5 font-mono text-[14px] uppercase tracking-[0.08em]"
                  :class="layer.visible ? 'text-slate-300 hover:bg-ink-700' : 'border-ink-600 text-slate-600'"
                  x-text="layer.visible ? 'visible' : 'hidden'"></button>
          <span class="flex-1"></span>
          <button type="button" @click="remove()"
                  class="border border-ink-600 px-2 py-0.5 font-mono text-[14px] uppercase tracking-[0.08em] text-slate-600 hover:border-rose-500/50 hover:text-rose-300">remove</button>
        </div>
      </section>

      <!-- ══ channels ═══════════════════════════════════════════ -->
      <button type="button" @click="open.channels = !open.channels"
              :class="open.channels && 'is-open'"
              class="gl-section-head flex w-full items-center gap-2 border-b border-ink-600 px-4 py-1.5">
        <span class="font-mono text-[12px] uppercase tracking-[0.1em] text-slate-500">channels</span>
        <span class="h-px flex-1 bg-ink-600"></span>
        <span class="font-mono text-[12px] uppercase tracking-[0.07em] text-accent-400"
              x-text="isIndex ? (indexDef ? indexDef.name : 'index')
                    : isRgb ? 'rgb ' + render.bands.map(b => b + 1).join('·')
                    : 'band ' + ((render.band ?? 0) + 1)"></span>
        <span class="font-mono text-[14px] leading-none text-slate-600" x-text="open.channels ? '–' : '+'"></span>
      </button>

      <section x-show="open.channels" class="border-b border-ink-600 px-4 py-3">
        <div class="grid grid-cols-3 gap-px bg-ink-600">
          <button type="button" @click="setMode('single')"
                  :class="(!isRgb && !isIndex) ? 'bg-ink-700 text-accent-300 shadow-[inset_0_-2px_0_0_rgb(var(--gl-accent-500))]' : 'bg-ink-800 text-slate-500 hover:text-slate-300'"
                  class="px-1 py-1.5 font-mono text-[14px] uppercase tracking-[0.1em]">single</button>
          <button type="button" @click="setMode('rgb')" :disabled="!canComposite"
                  :class="isRgb ? 'bg-ink-700 text-accent-300 shadow-[inset_0_-2px_0_0_rgb(var(--gl-accent-500))]' : (canComposite ? 'bg-ink-800 text-slate-500 hover:text-slate-300' : 'bg-ink-800 text-slate-700 cursor-not-allowed')"
                  class="px-1 py-1.5 font-mono text-[14px] uppercase tracking-[0.1em]">rgb</button>
          <button type="button" @click="setMode('index')" :disabled="!canIndex"
                  :title="canIndex ? 'Spectral index' : 'Needs at least 4 bands'"
                  :class="isIndex ? 'bg-ink-700 text-accent-300 shadow-[inset_0_-2px_0_0_rgb(var(--gl-accent-500))]' : (canIndex ? 'bg-ink-800 text-slate-500 hover:text-slate-300' : 'bg-ink-800 text-slate-700 cursor-not-allowed')"
                  class="px-1 py-1.5 font-mono text-[14px] uppercase tracking-[0.1em]">index</button>
        </div>

        <!-- single band: a row of channel switches -->
        <div x-show="!isRgb && !isIndex" class="mt-3">
          <p class="font-mono text-[12px] uppercase tracking-[0.07em] text-slate-600">band</p>
          <div class="mt-1 flex flex-wrap gap-px bg-ink-600">
            <template x-for="b in bands" :key="b.index">
              <button type="button" @click="setBand(b.index)"
                      :class="(render.band ?? 0) === b.index ? 'bg-ink-700 text-accent-300 shadow-[inset_0_-2px_0_0_rgb(var(--gl-accent-500))]' : 'bg-ink-800 text-slate-500 hover:text-slate-300'"
                      class="relative min-w-[2.6rem] px-2 py-1.5 font-mono text-[14px]">
                <span x-text="'B' + (b.index + 1)"></span>
                <span class="absolute inset-x-0 bottom-0 h-[2px]"
                      :class="(render.band ?? 0) === b.index ? 'bg-accent-500' : 'bg-transparent'"></span>
              </button>
            </template>
          </div>

          <p class="mt-3 font-mono text-[12px] uppercase tracking-[0.07em] text-slate-600">colour ramp</p>
          <div class="mt-1 flex gap-px bg-ink-600">
            <template x-for="r in ramps" :key="r">
              <button type="button" @click="setRamp(r)"
                      :class="(render.ramp || 'gray') === r ? 'bg-ink-700 text-accent-300 shadow-[inset_0_-2px_0_0_rgb(var(--gl-accent-500))]' : 'bg-ink-800 text-slate-500 hover:text-slate-300'"
                      class="flex-1 px-1 py-1 font-mono text-[12px] uppercase tracking-[0.1em]">
                <span x-text="r"></span>
                <span class="mt-1 block h-1 w-full"
                      :style="r === 'gray' ? 'background:linear-gradient(90deg,#000,#fff)'
                            : r === 'viridis' ? 'background:linear-gradient(90deg,#440154,#31688e,#35b779,#fde725)'
                            : r === 'magma' ? 'background:linear-gradient(90deg,#000004,#51127c,#b73779,#fcfdbf)'
                            : 'background:linear-gradient(90deg,#000004,#781c6d,#ed6925,#fcffa4)'"></span>
              </button>
            </template>
          </div>
        </div>

        <!-- rgb composite: three channel assignments -->
        <div x-show="isRgb" class="mt-3 space-y-1">
          <template x-for="c in channels" :key="c.slot">
            <div class="flex items-center gap-2">
              <span class="w-4 shrink-0 text-center font-mono text-[14px] font-semibold" :style="'color:' + c.color" x-text="c.label"></span>
              <span class="h-3 w-[2px] shrink-0" :style="'background:' + c.color"></span>
              <select @change="setChannel(c.slot, $event.target.value)"
                      class="min-w-0 flex-1 border border-ink-500 bg-ink-800 px-1.5 py-1 font-mono text-[14px] text-slate-200 focus:border-accent-500 focus:outline-none">
                <template x-for="b in bands" :key="b.index">
                  <option :value="b.index" :selected="(render.bands || [])[c.slot] === b.index"
                          x-text="'Band ' + (b.index + 1) + '   ' + val(b.min) + ' – ' + val(b.max)"></option>
                </template>
              </select>
            </div>
          </template>

          <div x-show="presets.length" class="pt-2">
            <p class="font-mono text-[12px] uppercase tracking-[0.07em] text-slate-600">suggested composites</p>
            <div class="mt-1 flex flex-wrap gap-1">
              <template x-for="p in presets" :key="p.name">
                <button type="button" @click="applyPreset(p)" :title="p.note"
                        :class="presetActive(p) ? 'border-accent-500/60 bg-accent-500/10 text-accent-200' : 'border-ink-500 text-slate-400 hover:text-slate-200'"
                        class="border px-1.5 py-0.5 font-mono text-[14px]">
                  <span x-text="p.name"></span>
                  <span class="text-slate-600" x-text="' (' + p.bands.join(',') + ')'"></span>
                </button>
              </template>
            </div>
            <p class="mt-1 font-mono text-[12px] leading-relaxed text-slate-600">
              Suggestions only — band assignments assume Sentinel-2 / Landsat order, and the file does not say.
            </p>
          </div>
        </div>

        <!-- spectral index: pick the index, then say which band is which -->
        <div x-show="isIndex || indexBusy" class="mt-3">
          <div class="flex items-center justify-between">
            <p class="font-mono text-[12px] uppercase tracking-[0.07em] text-slate-600">index</p>
            <p x-show="indexBusy" class="font-mono text-[12px] uppercase tracking-[0.07em] text-accent-400">computing</p>
          </div>
          <div x-show="indexBusy" class="gl-working mt-1 h-px bg-ink-600"></div>
          <div class="mt-1 space-y-px">
            <template x-for="opt in indexOptions" :key="opt.id">
              <button type="button" @click="opt.available && selectIndex(opt.id)"
                      :disabled="!opt.available"
                      :title="opt.available ? opt.title : opt.name + ' needs at least ' + opt.minBands + ' bands'"
                      :class="render.index === opt.id && isIndex
                        ? 'border-accent-500/60 bg-accent-500/10'
                        : (opt.available ? 'border-ink-600 bg-ink-800/60 hover:border-ink-500' : 'border-ink-700 bg-ink-800/30 cursor-not-allowed')"
                      class="flex w-full items-baseline gap-2 border px-1.5 py-1 text-left">
                <span class="w-10 shrink-0 font-mono text-[14px] uppercase tracking-[0.08em]"
                      :class="render.index === opt.id && isIndex ? 'text-accent-300' : (opt.available ? 'text-slate-300' : 'text-slate-700')"
                      x-text="opt.name"></span>
                <span class="min-w-0 flex-1 truncate font-mono text-[12px]"
                      :class="opt.available ? 'text-slate-500' : 'text-slate-700'"
                      x-text="opt.formula"></span>
                <span x-show="!opt.available" class="shrink-0 font-mono text-[12px] text-slate-700"
                      x-text="'needs ' + opt.minBands + 'b'"></span>
              </button>
            </template>
          </div>

          <template x-if="indexDef">
            <div class="mt-3">
              <p class="font-mono text-[12px] uppercase tracking-[0.07em] text-slate-600">band roles</p>
              <div class="mt-1 space-y-1">
                <template x-for="(role, i) in indexDef.roles" :key="role.key">
                  <div class="flex items-center gap-2">
                    <span class="w-10 shrink-0 font-mono text-[14px] uppercase tracking-[0.08em] text-slate-400" x-text="role.label"></span>
                    <select @change="setIndexRole(i, $event.target.value)"
                            class="min-w-0 flex-1 border border-ink-500 bg-ink-800 px-1.5 py-1 font-mono text-[14px] text-slate-200 focus:border-accent-500 focus:outline-none">
                      <template x-for="b in bands" :key="b.index">
                        <option :value="b.index + 1" :selected="indexRoleBands[i] === b.index + 1"
                                x-text="'Band ' + (b.index + 1) + '   ' + val(b.min) + ' – ' + val(b.max)"></option>
                      </template>
                    </select>
                  </div>
                </template>
              </div>
              <p class="mt-1 font-mono text-[12px] leading-relaxed text-slate-600">
                Defaults follow the usual band order. Point a role at another band if your sensor differs —
                the arithmetic cannot tell.
              </p>
            </div>
          </template>
        </div>
      </section>

      <!-- ══ index result ═══════════════════════════════════════ -->
      <template x-if="isIndex && indexDef && indexStats">
        <section class="gl-group gl-instrument-bleed relative border-b border-ink-600 px-4 py-3.5">
          <span class="pointer-events-none absolute left-1.5 top-1.5 h-2 w-2 border-l border-t border-ink-500"></span>
          <span class="pointer-events-none absolute right-1.5 top-1.5 h-2 w-2 border-r border-t border-ink-500"></span>
          <span class="pointer-events-none absolute bottom-1.5 left-1.5 h-2 w-2 border-b border-l border-ink-500"></span>
          <span class="pointer-events-none absolute bottom-1.5 right-1.5 h-2 w-2 border-b border-r border-ink-500"></span>

          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <p class="font-mono text-[22px] leading-none tracking-tight text-slate-50" x-text="indexDef.name"></p>
              <p class="mt-1.5 text-[12px] leading-snug text-slate-500" x-text="indexDef.title"></p>
            </div>
            <div class="shrink-0 text-right">
              <p class="font-mono text-[22px] leading-none tracking-tight text-slate-50" x-text="indexStats.mean.toFixed(3)"></p>
              <p class="mt-1.5 font-mono text-[12px] uppercase tracking-[0.07em] text-slate-500">mean</p>
            </div>
          </div>

          <p class="mt-2 font-mono text-[14px] text-slate-400" x-text="indexDef.formula"></p>

          <dl class="mt-2.5 grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-[3px] font-mono text-[14px]">
            <dt class="uppercase tracking-[0.07em] text-slate-600">bands</dt>
            <dd class="text-slate-300">
              <template x-for="(role, i) in indexDef.roles" :key="role.key">
                <span class="mr-2">
                  <span class="text-slate-500" x-text="role.label + ' '"></span><span x-text="'B' + indexRoleBands[i]"></span>
                </span>
              </template>
            </dd>
            <dt class="uppercase tracking-[0.07em] text-slate-600">range</dt>
            <dd class="text-slate-300" x-text="indexStats.min.toFixed(3) + ' … ' + indexStats.max.toFixed(3)"></dd>
            <dt class="uppercase tracking-[0.07em] text-slate-600">valid px</dt>
            <dd class="text-slate-300" x-text="num(indexStats.validCount)"></dd>
            <dt class="uppercase tracking-[0.07em] text-slate-600">no value</dt>
            <dd :class="indexStats.invalidCount ? 'text-amber-400' : 'text-slate-500'">
              <span x-text="num(indexStats.invalidCount)"></span>
              <span class="text-slate-600"> nodata or ÷0 — drawn transparent</span>
            </dd>
          </dl>

          <!-- legend -->
          <div class="mt-3">
            <div class="h-2.5 w-full ring-1 ring-ink-600" :style="'background:' + indexGradient"></div>
            <div class="mt-1 flex items-baseline justify-between font-mono text-[12px] text-slate-500">
              <span x-text="Number(indexRange.min).toFixed(2)"></span>
              <span class="text-slate-600" x-text="'display range · ' + stretchLabel"></span>
              <span x-text="Number(indexRange.max).toFixed(2)"></span>
            </div>
            <p class="mt-1.5 text-[14px] leading-relaxed text-slate-500">
              <span class="font-mono text-slate-400" x-text="'mean ' + indexStats.mean.toFixed(3)"></span>
              <span x-text="' — ' + indexReading + '.'"></span>
            </p>
            <p class="mt-0.5 text-[14px] leading-relaxed text-slate-600" x-text="indexDef.reads"></p>
          </div>
        </section>
      </template>

      <!-- ══ stretch ════════════════════════════════════════════ -->
      <button type="button" @click="open.stretch = !open.stretch"
              :class="open.stretch && 'is-open'"
              class="gl-group gl-section-head flex w-full items-center gap-2 border-b border-ink-600 px-4 py-1.5">
        <span class="font-mono text-[12px] uppercase tracking-[0.1em] text-slate-500">stretch</span>
        <span class="h-px flex-1 bg-ink-600"></span>
        <span class="font-mono text-[12px] uppercase tracking-[0.07em] text-accent-400" x-text="stretchLabel"></span>
        <span class="font-mono text-[14px] leading-none text-slate-600" x-text="open.stretch ? '–' : '+'"></span>
      </button>

      <section x-show="open.stretch" class="gl-group border-b border-ink-600 px-4 py-3">
        <div class="flex gap-1.5">
          <button type="button" @click="autoStretch()"
                  class="flex-1 border border-accent-500/50 bg-accent-500/10 px-2 py-1 font-mono text-[14px] uppercase tracking-[0.08em] text-accent-200 hover:bg-accent-500/20">
            auto-stretch 2–98%
          </button>
          <button type="button" @click="fullRange()"
                  class="border border-ink-500 px-2 py-1 font-mono text-[14px] uppercase tracking-[0.08em] text-slate-300 hover:bg-ink-700">
            full range
          </button>
        </div>

        <!-- index display range -->
        <template x-if="isIndex && indexStats">
          <div class="mt-3">
            <div class="flex items-baseline gap-2">
              <span class="font-mono text-[14px] font-semibold text-accent-300" x-text="indexDef.name"></span>
              <span class="h-px flex-1 bg-ink-700"></span>
              <span class="font-mono text-[12px] text-slate-500"
                    x-text="'data ' + indexStats.min.toFixed(3) + ' – ' + indexStats.max.toFixed(3)"></span>
            </div>

            <label class="mt-1 flex items-center gap-2">
              <span class="w-6 shrink-0 font-mono text-[12px] uppercase tracking-[0.1em] text-slate-600">min</span>
              <input type="range" :min="indexStats.min" :max="indexStats.max" :step="indexStep()"
                     :value="indexRange.min" @input="setIndexStretch('min', $event.target.value)"
                     class="h-1 min-w-0 flex-1 cursor-pointer" />
              <span class="w-16 shrink-0 text-right font-mono text-[14px] text-slate-300" x-text="Number(indexRange.min).toFixed(3)"></span>
            </label>

            <label class="mt-0.5 flex items-center gap-2">
              <span class="w-6 shrink-0 font-mono text-[12px] uppercase tracking-[0.1em] text-slate-600">max</span>
              <input type="range" :min="indexStats.min" :max="indexStats.max" :step="indexStep()"
                     :value="indexRange.max" @input="setIndexStretch('max', $event.target.value)"
                     class="h-1 min-w-0 flex-1 cursor-pointer" />
              <span class="w-16 shrink-0 text-right font-mono text-[14px] text-slate-300" x-text="Number(indexRange.max).toFixed(3)"></span>
            </label>

            <p class="mt-1.5 font-mono text-[12px] leading-relaxed text-slate-600">
              Narrow the range to spend the whole ramp on the values you care about —
              clipping NDVI to 0 … 0.8 pulls apart the vegetated end.
            </p>
          </div>
        </template>

        <div x-show="!isIndex" class="mt-3 space-y-3">
          <template x-for="c in activeChannels" :key="c.slot">
            <div>
              <div class="flex items-baseline gap-2">
                <span class="font-mono text-[14px] font-semibold" :style="'color:' + c.color" x-text="c.label"></span>
                <span class="font-mono text-[12px] uppercase tracking-[0.07em] text-slate-600" x-text="'band ' + (c.bandIndex + 1)"></span>
                <span class="h-px flex-1 bg-ink-700"></span>
                <span class="font-mono text-[12px] text-slate-500"
                      x-text="'data ' + val(bandOf(c.bandIndex).min) + ' – ' + val(bandOf(c.bandIndex).max)"></span>
              </div>

              <label class="mt-1 flex items-center gap-2">
                <span class="w-6 shrink-0 font-mono text-[12px] uppercase tracking-[0.1em] text-slate-600">min</span>
                <input type="range"
                       :min="bandOf(c.bandIndex).min" :max="bandOf(c.bandIndex).max" :step="step(c.bandIndex)"
                       :value="stretchFor(c.bandIndex).min"
                       @input="setStretch(c.bandIndex, 'min', $event.target.value)"
                       class="h-1 min-w-0 flex-1 cursor-pointer" />
                <span class="w-16 shrink-0 text-right font-mono text-[14px] text-slate-300" x-text="val(stretchFor(c.bandIndex).min)"></span>
              </label>

              <label class="mt-0.5 flex items-center gap-2">
                <span class="w-6 shrink-0 font-mono text-[12px] uppercase tracking-[0.1em] text-slate-600">max</span>
                <input type="range"
                       :min="bandOf(c.bandIndex).min" :max="bandOf(c.bandIndex).max" :step="step(c.bandIndex)"
                       :value="stretchFor(c.bandIndex).max"
                       @input="setStretch(c.bandIndex, 'max', $event.target.value)"
                       class="h-1 min-w-0 flex-1 cursor-pointer" />
                <span class="w-16 shrink-0 text-right font-mono text-[14px] text-slate-300" x-text="val(stretchFor(c.bandIndex).max)"></span>
              </label>
            </div>
          </template>
        </div>

        <label class="mt-3 flex items-center gap-2 border-t border-ink-700 pt-2">
          <span class="w-[4.75rem] shrink-0 font-mono text-[14px] uppercase tracking-[0.07em] text-slate-600">opacity</span>
          <input type="range" min="0" max="1" step="0.05" :value="render.opacity ?? 1"
                 @input="setOpacity($event.target.value)"
                 class="h-1 min-w-0 flex-1 cursor-pointer" />
          <span class="w-16 shrink-0 text-right font-mono text-[14px] text-slate-400" x-text="Number(render.opacity ?? 1).toFixed(2)"></span>
        </label>

        <p class="mt-2 font-mono text-[12px] leading-relaxed text-slate-600">
          Display scaling only — the values themselves are untouched.
          <span x-show="isIndex && indexDef && indexDef.ramp === 'ndvi'">
            NDVI keeps white pinned to zero whatever the range, so the sign of a pixel stays readable.
          </span>
        </p>
      </section>

    </div>
  </template>
</div>`;
}

export function register(Alpine, store) {
  Alpine.data('eoExplorerPanel', () => eoExplorerComponent(store));
}

export default { template, register, id: 'eo' };
