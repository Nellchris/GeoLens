/**
 * panel-spatial-analysis.js — Phase 7: the analysis console.
 *
 * Inputs, an operation, a result. No wizards: every operation is one row of
 * controls and a run button, and what comes back says how it was computed —
 * which pixels counted, how many pairs were measured, what could not be done
 * and why. An answer without its method is not much of an answer.
 *
 * Geometry results go into the registry as ordinary layers, drawn dashed in a
 * colour the palette never issues, so a buffer is never mistaken for
 * something that was surveyed.
 */

import { mapManager } from '../map/map-manager.js';
import { resultStyle } from '../app-state.js';
import * as ops from '../core/spatial-ops.js';
import { panelEmpty } from './parts.js';

const OPERATIONS = [
  {
    id: 'buffer',
    group: 'vector',
    label: 'Buffer',
    needs: 'one vector layer',
    blurb: 'A zone of a fixed distance around every feature.',
  },
  {
    id: 'intersect',
    group: 'vector',
    label: 'Intersect',
    needs: 'two polygon layers',
    blurb: 'Only the ground both layers cover, pair by pair.',
  },
  {
    id: 'centroid',
    group: 'vector',
    label: 'Centroid',
    needs: 'one vector layer',
    blurb: 'The area centroid of each feature, carrying its attributes.',
  },
  {
    id: 'distance',
    group: 'vector',
    label: 'Distance',
    needs: 'two points on the map, or two point layers',
    blurb: 'Great-circle distance between two points, or each point to its nearest.',
  },
  {
    id: 'zonal',
    group: 'raster',
    label: 'Zonal stats',
    needs: 'a raster and a polygon layer',
    blurb: 'Raster values summarised inside each polygon.',
  },
];

/**
 * Operations are grouped by what they need, because "zonal stats" sitting in
 * a list under "buffer" tells a newcomer nothing about why it is greyed out
 * while the others are live.
 */
const GROUPS = [
  { id: 'vector', label: 'Vector operations', needs: 'a vector layer' },
  { id: 'raster', label: 'Raster × vector', needs: 'a raster and a polygon layer' },
];

const POLYGONAL = ['Polygon', 'MultiPolygon'];
const PUNCTUAL = ['Point', 'MultiPoint'];

function typesOf(layer) {
  return (layer && layer.metadata && layer.metadata.geometryTypes) || [];
}

export function spatialAnalysisComponent(store) {
  return {
    op: 'buffer',
    busy: false,
    status: { state: 'idle', message: '' },
    outcome: null,

    bufferLayerId: null,
    bufferDistance: 1,
    bufferUnits: 'kilometers',

    intersectAId: null,
    intersectBId: null,

    centroidLayerId: null,

    distanceMode: 'map',
    distanceUnits: 'kilometers',
    picks: [],
    picking: false,
    distanceAId: null,
    distanceBId: null,
    distanceRows: [],
    pairDistance: null,

    zonalRasterId: null,
    zonalBand: '0',
    zonalVectorId: null,
    zonalRows: [],
    zonalNote: null,

    units: ops.UNITS,
    operations: OPERATIONS,
    groups: GROUPS,

    init() {
      this.$watch('$store.app.layers.length', () => this.refreshSelections());
      this.refreshSelections();
    },

    // ── what can run ──

    get vectors() { return store.vectorLayers; },
    get rasters() { return store.rasterLayers; },
    get polygonLayers() { return this.vectors.filter((l) => typesOf(l).some((t) => POLYGONAL.includes(t))); },
    get pointLayers() { return this.vectors.filter((l) => typesOf(l).some((t) => PUNCTUAL.includes(t))); },

    /** The operations of one group, and whether the group can do anything. */
    groupOperations(groupId) {
      return OPERATIONS.filter((operation) => operation.group === groupId);
    },

    groupAvailability(groupId) {
      const live = this.groupOperations(groupId).some((operation) => this.availability(operation.id).ok);
      if (live) return { ok: true };
      const group = GROUPS.find((g) => g.id === groupId);
      return { ok: false, reason: `needs ${group ? group.needs : 'more data'}` };
    },

    /** Whether an operation can run now, and if not, what is missing. */
    availability(id) {
      const vectors = this.vectors.length;
      const polygons = this.polygonLayers.length;
      const rasters = this.rasters.length;
      if (id === 'buffer' || id === 'centroid') {
        return vectors ? { ok: true } : { ok: false, reason: 'needs a vector layer' };
      }
      if (id === 'intersect') {
        return polygons >= 2
          ? { ok: true }
          : { ok: false, reason: `needs 2 polygon layers — ${polygons} loaded` };
      }
      if (id === 'zonal') {
        if (!rasters) return { ok: false, reason: 'needs a raster' };
        if (!polygons) return { ok: false, reason: 'needs a polygon layer' };
        return { ok: true };
      }
      return { ok: true };            // distance can always measure on the map
    },

    get current() { return OPERATIONS.find((o) => o.id === this.op); },

    selectOp(id) {
      if (!this.availability(id).ok) return;
      this.op = id;
      this.status = { state: 'idle', message: '' };
      if (id !== 'distance') this.stopPicking();
    },

    /** Keep every selector pointing at a layer that still exists. */
    refreshSelections() {
      const first = (list, current) => (
        list.some((l) => l.id === current) ? current : (list[0] ? list[0].id : null)
      );
      this.bufferLayerId = first(this.vectors, this.bufferLayerId);
      this.centroidLayerId = first(this.vectors, this.centroidLayerId);
      this.intersectAId = first(this.polygonLayers, this.intersectAId);
      const others = this.polygonLayers.filter((l) => l.id !== this.intersectAId);
      this.intersectBId = others.some((l) => l.id === this.intersectBId)
        ? this.intersectBId
        : (others[0] ? others[0].id : null);
      this.distanceAId = first(this.pointLayers, this.distanceAId);
      this.distanceBId = first(this.pointLayers, this.distanceBId);
      this.zonalVectorId = first(this.polygonLayers, this.zonalVectorId);
      const raster = first(this.rasters, this.zonalRasterId);
      if (raster !== this.zonalRasterId) {
        this.zonalRasterId = raster;
        this.zonalBand = this.defaultBandFor(raster);
      }
    },

    // ── zonal source bands ──

    layerName(id) {
      const layer = store.getLayer(id);
      return layer ? layer.name : '—';
    },

    get zonalRaster() { return store.getLayer(this.zonalRasterId); },

    /**
     * Band and index choices for the chosen raster. Indices appear once they
     * have been computed in the EO Explorer: this panel does not guess which
     * band is NIR, and will not compute one behind the user's back.
     */
    get zonalSources() {
      const raster = this.zonalRaster;
      if (!raster || !raster.metadata) return [];
      const bands = (raster.metadata.bands || []).map((b) => ({
        value: String(b.index),
        label: `Band ${b.index + 1}`,
        detail: `${this.num(b.min)} – ${this.num(b.max)}`,
      }));
      const indices = Object.keys(raster.metadata.indices || {}).map((key) => ({
        value: key,
        label: key.toUpperCase(),
        detail: 'computed index',
      }));
      return [...bands, ...indices];
    },

    defaultBandFor(rasterId) {
      const raster = store.getLayer(rasterId);
      if (!raster) return '0';
      // If an index is on display, that is almost certainly the question.
      if (raster.render && raster.render.mode === 'index' && raster.render.index) {
        return raster.render.index;
      }
      return '0';
    },

    // ── running ──

    /** Let the busy state paint before an operation blocks the thread. */
    async yieldToPaint() {
      await new Promise((resolve) => setTimeout(resolve, 16));
    },

    async run(fn, label) {
      if (this.busy) return;
      this.busy = true;
      this.status = { state: 'running', message: `${label}…` };
      this.outcome = null;
      await this.yieldToPaint();
      const started = performance.now();
      try {
        const outcome = await fn();
        outcome.elapsed = Math.round(performance.now() - started);
        this.outcome = outcome;
        this.status = { state: 'success', message: outcome.headline };
      } catch (err) {
        this.status = { state: 'error', message: err.message || String(err) };
      } finally {
        this.busy = false;
      }
    },

    /** Put a result into the registry as a layer of its own. */
    addResult(name, geojson, derived) {
      const layer = store.addLayer({
        name,
        type: 'vector',
        data: geojson,
        metadata: ops.describeResult(geojson, { derived }),
        style: resultStyle(),
      });
      mapManager.fitToLayer(layer.id, { padding: 56 });
      return layer;
    },

    runBuffer() {
      return this.run(async () => {
        const source = store.getLayer(this.bufferLayerId);
        if (!source) throw new Error('Choose a layer to buffer');
        const distance = Number(this.bufferDistance);
        const unit = ops.UNITS.find((u) => u.key === this.bufferUnits);
        const result = ops.bufferLayer(store.layerData(source.id), distance, this.bufferUnits);
        const layer = this.addResult(
          `${source.name}_buffer_${distance}${unit.label}`,
          result.geojson,
          { op: 'buffer', inputs: [source.name], distance, units: this.bufferUnits },
        );
        return {
          headline: `${result.buffered} buffered`,
          layerId: layer.id,
          lines: [
            ['input', source.name],
            ['distance', `${distance} ${unit.long}`],
            ['features', `${result.buffered} of ${source.metadata.featureCount}`],
            ...(result.skipped.length
              ? [['skipped', `${result.skipped.length} (${result.skipped[0].reason})`]]
              : []),
          ],
          notes: ['Turf buffers in degrees converted at each feature’s latitude, so the radius is right locally and drifts over very large extents.'],
        };
      }, 'Buffering');
    },

    runIntersect() {
      return this.run(async () => {
        const a = store.getLayer(this.intersectAId);
        const b = store.getLayer(this.intersectBId);
        if (!a || !b) throw new Error('Choose two polygon layers');
        if (a.id === b.id) throw new Error('Choose two different layers');
        const result = ops.intersectLayers(
          store.layerData(a.id), store.layerData(b.id), { nameA: a.name, nameB: b.name },
        );
        if (!result.overlaps) {
          return {
            headline: 'no overlap',
            lines: [
              ['tested', `${result.pairs} polygon pairs`],
              ['overlaps', '0 — these two layers do not cover any common ground'],
            ],
          };
        }
        const layer = this.addResult(
          `${a.name}_∩_${b.name}`,
          result.geojson,
          { op: 'intersect', inputs: [a.name, b.name] },
        );
        const area = result.geojson.features.reduce(
          (sum, f) => sum + (f.properties.intersect_area_m2 || 0), 0,
        );
        return {
          headline: `${result.overlaps} overlap${result.overlaps === 1 ? '' : 's'}`,
          layerId: layer.id,
          lines: [
            ['inputs', `${a.name} ∩ ${b.name}`],
            ['tested', `${result.pairs} polygon pairs`],
            ['overlaps', String(result.overlaps)],
            ['total area', `${this.num(area / 1e6, 4)} km²`],
            ...(result.failed ? [['failed', `${result.failed} pairs could not be intersected`]] : []),
          ],
        };
      }, 'Intersecting');
    },

    runCentroid() {
      return this.run(async () => {
        const source = store.getLayer(this.centroidLayerId);
        if (!source) throw new Error('Choose a layer');
        const result = ops.centroidLayer(store.layerData(source.id));
        const layer = this.addResult(
          `${source.name}_centroids`,
          result.geojson,
          { op: 'centroid', inputs: [source.name] },
        );
        return {
          headline: `${result.centroids} centroids`,
          layerId: layer.id,
          lines: [
            ['input', source.name],
            ['points', `${result.centroids} of ${source.metadata.featureCount}`],
            ['outside their polygon', String(result.outside)],
          ],
          notes: result.outside
            ? [`${result.outside} centroid${result.outside === 1 ? '' : 's'} fell outside the polygon it belongs to. That is what an area centroid does with a crescent or a horseshoe; each point carries centroid_inside so you can tell which.`]
            : [],
        };
      }, 'Finding centroids');
    },

    // ── distance ──

    startPicking() {
      this.picks = [];
      this.pairDistance = null;
      this.picking = true;
      mapManager.setMeasure([]);
      mapManager.beginPick((position) => {
        this.picks = [...this.picks, position].slice(-2);
        mapManager.setMeasure(this.picks);
        if (this.picks.length === 2) {
          this.stopPicking();
          this.measurePicks();
        }
      });
    },

    stopPicking() {
      this.picking = false;
      mapManager.endPick();
    },

    clearPicks() {
      this.stopPicking();
      this.picks = [];
      this.pairDistance = null;
      mapManager.clearMeasure();
    },

    measurePicks() {
      if (this.picks.length < 2) return;
      this.pairDistance = ops.distanceBetween(this.picks[0], this.picks[1], this.distanceUnits);
      this.status = { state: 'success', message: 'measured' };
    },

    runNearest() {
      return this.run(async () => {
        const a = store.getLayer(this.distanceAId);
        const b = store.getLayer(this.distanceBId);
        if (!a || !b) throw new Error('Choose two point layers');
        const result = ops.nearestNeighbours(
          store.layerData(a.id), store.layerData(b.id), this.distanceUnits,
        );
        this.distanceRows = result.rows;
        const total = result.rows.reduce((sum, r) => sum + r.distance, 0);
        return {
          headline: `${result.rows.length} nearest pairs`,
          lines: [
            ['from', a.name],
            ['to', b.name],
            ['measured', `${result.pairs.toLocaleString()} pairs`],
            ['mean nearest', `${this.num(total / result.rows.length, 3)} ${this.unitLabel}`],
          ],
          notes: result.warnings,
        };
      }, 'Measuring');
    },

    get unitLabel() {
      const unit = ops.UNITS.find((u) => u.key === this.distanceUnits);
      return unit ? unit.label : '';
    },

    // ── zonal statistics ──

    runZonal() {
      return this.run(async () => {
        const raster = store.getLayer(this.zonalRasterId);
        const zones = store.getLayer(this.zonalVectorId);
        if (!raster || !zones) throw new Error('Choose a raster and a polygon layer');

        const data = store.layerData(raster.id);
        const band = /^\d+$/.test(this.zonalBand) ? Number(this.zonalBand) : this.zonalBand;
        const label = typeof band === 'string' ? band.toUpperCase() : `B${band + 1}`;
        const result = ops.zonalStats(data, raster.metadata, store.layerData(zones.id), band);

        this.zonalRows = result.rows;
        this.zonalNote = {
          raster: raster.name,
          source: label,
          zones: zones.name,
          rule: result.rule,
          tests: result.tests,
        };

        // The numbers belong on the features, where every other panel can
        // read them: the attribute table, the export, the symbology.
        const attached = ops.attachZonalStats(
          store.layerData(zones.id), result, `${raster.name} ${label}`,
        );
        store.replaceLayerData(zones.id, attached, {});

        const counted = result.rows.filter((r) => r.stats.count).length;
        return {
          headline: `${counted} of ${result.rows.length} zones measured`,
          lines: [
            ['raster', `${raster.name} · ${label}`],
            ['zones', zones.name],
            ['rule', result.rule],
            ['pixels tested', result.tests.toLocaleString()],
          ],
          notes: [
            ...result.warnings,
            'zonal_mean, zonal_count, zonal_min, zonal_max and zonal_std are now attributes of the zones layer.',
          ],
        };
      }, 'Sampling');
    },

    // ── formatting ──

    num(value, places = 2) {
      if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
      const n = Number(value);
      if (Math.abs(n) >= 1e5) return n.toExponential(2);
      return n.toLocaleString(undefined, { minimumFractionDigits: places, maximumFractionDigits: places });
    },

    coord(position) {
      if (!position) return '—';
      return `${position[0].toFixed(5)}, ${position[1].toFixed(5)}`;
    },

    showLayer(id) {
      if (!id) return;
      store.setActivePanel('data');
      mapManager.fitToLayer(id, { padding: 56 });
    },
  };
}

export function template() {
  return `
<div x-data="spatialAnalysisPanel" class="flex h-full flex-col overflow-y-auto">

  <template x-if="!$store.app.layers.length">
    <div>${panelEmpty({
      icon: 'spatial',
      title: 'Buffer, intersect & zonal stats',
      needs: 'Load a layer to buffer it, intersect two of them, take centroids, measure distances, or summarise raster values inside polygons.',
    })}</div>
  </template>

  <template x-if="$store.app.layers.length">
   <div>

  <!-- ══ operation ═════════════════════════════════════════════ -->
  <div class="gl-section-head border-b border-ink-600 px-4 py-1.5">
    <span class="font-mono text-[12px] uppercase tracking-[0.1em] text-slate-500">operation</span>
  </div>

  <div class="border-b border-ink-600 p-2">
    <template x-for="(group, gi) in groups" :key="group.id">
      <div :class="gi && 'mt-2.5'">

        <!-- the group's own header, and why it is dark when it is -->
        <div class="mb-1 flex items-baseline gap-2 px-0.5">
          <span class="font-mono text-[12px] uppercase tracking-[0.08em]"
                :class="groupAvailability(group.id).ok ? 'text-slate-400' : 'text-slate-700'"
                x-text="group.label"></span>
          <span class="h-px flex-1"
                :class="groupAvailability(group.id).ok ? 'bg-ink-600' : 'bg-ink-700'"></span>
          <span x-show="!groupAvailability(group.id).ok"
                class="font-mono text-[11px] uppercase tracking-[0.1em] text-slate-700"
                x-text="groupAvailability(group.id).reason"></span>
        </div>

        <div class="space-y-px" :class="!groupAvailability(group.id).ok && 'opacity-55'">
    <template x-for="operation in groupOperations(group.id)" :key="operation.id">
      <button type="button" @click="selectOp(operation.id)"
              :disabled="!availability(operation.id).ok"
              :title="availability(operation.id).ok ? operation.blurb : availability(operation.id).reason"
              :class="op === operation.id ? 'border-accent-500/60 bg-accent-500/10'
                : (availability(operation.id).ok ? 'border-ink-600 bg-ink-800/60 hover:border-ink-500'
                                                 : 'border-ink-700 bg-ink-800/30 cursor-not-allowed')"
              class="flex w-full items-baseline gap-2 border px-2 py-1 text-left">
        <span class="w-20 shrink-0 font-mono text-[14px] uppercase tracking-[0.08em]"
              :class="op === operation.id ? 'text-accent-300' : (availability(operation.id).ok ? 'text-slate-300' : 'text-slate-700')"
              x-text="operation.label"></span>
        <span class="min-w-0 flex-1 truncate text-[14px]"
              :class="availability(operation.id).ok ? 'text-slate-500' : 'text-slate-700'"
              x-text="availability(operation.id).ok ? operation.blurb : availability(operation.id).reason"></span>
      </button>
    </template>
        </div>
      </div>
    </template>
  </div>

  <!-- ══ controls ══════════════════════════════════════════════ -->
  <div class="border-b border-ink-600 px-4 py-3">

    <!-- buffer -->
    <div x-show="op === 'buffer'" class="space-y-2">
      <label class="block">
        <span class="font-mono text-[12px] uppercase tracking-[0.07em] text-slate-600">layer</span>
        <select x-model="bufferLayerId"
                class="mt-1 w-full border border-ink-500 bg-ink-800 px-1.5 py-1 font-mono text-[14px] text-slate-200 focus:border-accent-500 focus:outline-none">
          <template x-for="l in vectors" :key="l.id">
            <option :value="l.id" x-text="l.name"></option>
          </template>
        </select>
      </label>
      <div class="flex items-end gap-2">
        <label class="min-w-0 flex-1">
          <span class="font-mono text-[12px] uppercase tracking-[0.07em] text-slate-600">distance</span>
          <input type="number" x-model.number="bufferDistance" step="any"
                 class="mt-1 w-full border border-ink-500 bg-ink-800 px-1.5 py-1 font-mono text-[14px] text-slate-200 focus:border-accent-500 focus:outline-none" />
        </label>
        <label class="w-24 shrink-0">
          <span class="font-mono text-[12px] uppercase tracking-[0.07em] text-slate-600">units</span>
          <select x-model="bufferUnits"
                  class="mt-1 w-full border border-ink-500 bg-ink-800 px-1.5 py-1 font-mono text-[14px] text-slate-200 focus:border-accent-500 focus:outline-none">
            <template x-for="u in units" :key="u.key">
              <option :value="u.key" x-text="u.long"></option>
            </template>
          </select>
        </label>
      </div>
      <button type="button" @click="runBuffer()" :disabled="busy"
              class="w-full border border-accent-500/50 bg-accent-500/10 px-2 py-1.5 font-mono text-[14px] uppercase tracking-[0.08em] text-accent-200 hover:bg-accent-500/20 disabled:cursor-not-allowed disabled:opacity-50">
        run buffer
      </button>
    </div>

    <!-- intersect -->
    <div x-show="op === 'intersect'" class="space-y-2">
      <div class="flex items-center gap-2">
        <span class="w-4 shrink-0 bg-slate-200 text-center font-mono text-[12px] font-semibold text-ink-900">A</span>
        <select x-model="intersectAId"
                class="min-w-0 flex-1 border border-ink-500 bg-ink-800 px-1.5 py-1 font-mono text-[14px] text-slate-200 focus:border-accent-500 focus:outline-none">
          <template x-for="l in polygonLayers" :key="l.id">
            <option :value="l.id" x-text="l.name"></option>
          </template>
        </select>
      </div>
      <div class="flex items-center gap-2">
        <span class="w-4 shrink-0 bg-slate-200 text-center font-mono text-[12px] font-semibold text-ink-900">B</span>
        <select x-model="intersectBId"
                class="min-w-0 flex-1 border border-ink-500 bg-ink-800 px-1.5 py-1 font-mono text-[14px] text-slate-200 focus:border-accent-500 focus:outline-none">
          <template x-for="l in polygonLayers" :key="l.id">
            <option :value="l.id" x-text="l.name"></option>
          </template>
        </select>
      </div>
      <button type="button" @click="runIntersect()" :disabled="busy"
              class="w-full border border-accent-500/50 bg-accent-500/10 px-2 py-1.5 font-mono text-[14px] uppercase tracking-[0.08em] text-accent-200 hover:bg-accent-500/20 disabled:cursor-not-allowed disabled:opacity-50">
        run intersect
      </button>
    </div>

    <!-- centroid -->
    <div x-show="op === 'centroid'" class="space-y-2">
      <label class="block">
        <span class="font-mono text-[12px] uppercase tracking-[0.07em] text-slate-600">layer</span>
        <select x-model="centroidLayerId"
                class="mt-1 w-full border border-ink-500 bg-ink-800 px-1.5 py-1 font-mono text-[14px] text-slate-200 focus:border-accent-500 focus:outline-none">
          <template x-for="l in vectors" :key="l.id">
            <option :value="l.id" x-text="l.name"></option>
          </template>
        </select>
      </label>
      <button type="button" @click="runCentroid()" :disabled="busy"
              class="w-full border border-accent-500/50 bg-accent-500/10 px-2 py-1.5 font-mono text-[14px] uppercase tracking-[0.08em] text-accent-200 hover:bg-accent-500/20 disabled:cursor-not-allowed disabled:opacity-50">
        run centroid
      </button>
    </div>

    <!-- distance -->
    <div x-show="op === 'distance'" class="space-y-2">
      <div class="grid grid-cols-2 gap-px bg-ink-600">
        <button type="button" @click="distanceMode = 'map'; stopPicking()"
                :class="distanceMode === 'map' ? 'bg-ink-700 text-accent-300 shadow-[inset_0_-2px_0_0_rgb(var(--gl-accent-500))]' : 'bg-ink-800 text-slate-500 hover:text-slate-300'"
                class="px-1 py-1.5 font-mono text-[14px] uppercase tracking-[0.1em]">two points</button>
        <button type="button" @click="distanceMode = 'layers'; stopPicking()"
                :disabled="pointLayers.length < 2"
                :class="distanceMode === 'layers' ? 'bg-ink-700 text-accent-300 shadow-[inset_0_-2px_0_0_rgb(var(--gl-accent-500))]' : (pointLayers.length >= 2 ? 'bg-ink-800 text-slate-500 hover:text-slate-300' : 'bg-ink-800 text-slate-700 cursor-not-allowed')"
                class="px-1 py-1.5 font-mono text-[14px] uppercase tracking-[0.1em]">point layers</button>
      </div>

      <label class="flex items-center gap-2">
        <span class="font-mono text-[12px] uppercase tracking-[0.07em] text-slate-600">units</span>
        <select x-model="distanceUnits" @change="measurePicks()"
                class="min-w-0 flex-1 border border-ink-500 bg-ink-800 px-1.5 py-1 font-mono text-[14px] text-slate-200 focus:border-accent-500 focus:outline-none">
          <template x-for="u in units" :key="u.key">
            <option :value="u.key" x-text="u.long"></option>
          </template>
        </select>
      </label>

      <div x-show="distanceMode === 'map'" class="space-y-2">
        <button type="button" @click="picking ? stopPicking() : startPicking()"
                :class="picking ? 'border-accent-500/60 bg-accent-500/10 text-accent-200' : 'border-ink-500 text-slate-300 hover:border-ink-400'"
                class="w-full border px-2 py-1.5 font-mono text-[14px] uppercase tracking-[0.08em]"
                x-text="picking ? 'click two points on the map…' : 'pick two points'"></button>
        <template x-if="picks.length">
          <div class="space-y-0.5 font-mono text-[14px] text-slate-400">
            <template x-for="(p, i) in picks" :key="i">
              <div class="flex gap-2">
                <span class="text-slate-600" x-text="i === 0 ? 'from' : 'to'"></span>
                <span x-text="coord(p)"></span>
              </div>
            </template>
            <button type="button" @click="clearPicks()" class="pt-1 text-slate-500 underline hover:text-slate-300">clear</button>
          </div>
        </template>
      </div>

      <div x-show="distanceMode === 'layers'" class="space-y-2">
        <div class="flex items-center gap-2">
          <span class="w-4 shrink-0 bg-slate-200 text-center font-mono text-[12px] font-semibold text-ink-900">A</span>
          <select x-model="distanceAId"
                  class="min-w-0 flex-1 border border-ink-500 bg-ink-800 px-1.5 py-1 font-mono text-[14px] text-slate-200 focus:border-accent-500 focus:outline-none">
            <template x-for="l in pointLayers" :key="l.id">
              <option :value="l.id" x-text="l.name"></option>
            </template>
          </select>
        </div>
        <div class="flex items-center gap-2">
          <span class="w-4 shrink-0 bg-slate-200 text-center font-mono text-[12px] font-semibold text-ink-900">B</span>
          <select x-model="distanceBId"
                  class="min-w-0 flex-1 border border-ink-500 bg-ink-800 px-1.5 py-1 font-mono text-[14px] text-slate-200 focus:border-accent-500 focus:outline-none">
            <template x-for="l in pointLayers" :key="l.id">
              <option :value="l.id" x-text="l.name"></option>
            </template>
          </select>
        </div>
        <button type="button" @click="runNearest()" :disabled="busy"
                class="w-full border border-accent-500/50 bg-accent-500/10 px-2 py-1.5 font-mono text-[14px] uppercase tracking-[0.08em] text-accent-200 hover:bg-accent-500/20 disabled:cursor-not-allowed disabled:opacity-50">
          nearest neighbours
        </button>
      </div>
    </div>

    <!-- zonal stats -->
    <div x-show="op === 'zonal'" class="space-y-2">
      <label class="block">
        <span class="font-mono text-[12px] uppercase tracking-[0.07em] text-slate-600">raster</span>
        <select x-model="zonalRasterId" @change="zonalBand = defaultBandFor($event.target.value)"
                class="mt-1 w-full border border-ink-500 bg-ink-800 px-1.5 py-1 font-mono text-[14px] text-slate-200 focus:border-accent-500 focus:outline-none">
          <template x-for="l in rasters" :key="l.id">
            <option :value="l.id" x-text="l.name"></option>
          </template>
        </select>
      </label>
      <label class="block">
        <span class="font-mono text-[12px] uppercase tracking-[0.07em] text-slate-600">values</span>
        <select x-model="zonalBand"
                class="mt-1 w-full border border-ink-500 bg-ink-800 px-1.5 py-1 font-mono text-[14px] text-slate-200 focus:border-accent-500 focus:outline-none">
          <template x-for="s in zonalSources" :key="s.value">
            <option :value="s.value" x-text="s.label + '   ' + s.detail"></option>
          </template>
        </select>
      </label>
      <label class="block">
        <span class="font-mono text-[12px] uppercase tracking-[0.07em] text-slate-600">zones</span>
        <select x-model="zonalVectorId"
                class="mt-1 w-full border border-ink-500 bg-ink-800 px-1.5 py-1 font-mono text-[14px] text-slate-200 focus:border-accent-500 focus:outline-none">
          <template x-for="l in polygonLayers" :key="l.id">
            <option :value="l.id" x-text="l.name"></option>
          </template>
        </select>
      </label>
      <p class="font-mono text-[12px] leading-relaxed text-slate-600">
        Point and line layers are not offered: a zone has to enclose pixels.
        Indices appear in the values list once they have been computed in the EO Explorer.
      </p>
      <button type="button" @click="runZonal()" :disabled="busy"
              class="w-full border border-accent-500/50 bg-accent-500/10 px-2 py-1.5 font-mono text-[14px] uppercase tracking-[0.08em] text-accent-200 hover:bg-accent-500/20 disabled:cursor-not-allowed disabled:opacity-50">
        run zonal stats
      </button>
    </div>
  </div>

  <!-- ══ status ════════════════════════════════════════════════ -->
  <template x-if="status.state !== 'idle'">
    <div class="border-b border-ink-600 px-4 py-2">
      <div class="flex items-start gap-2">
        <span class="mt-[3px] h-1.5 w-1.5 shrink-0"
              :class="status.state === 'error' ? 'bg-rose-400' : (status.state === 'running' ? 'animate-pulse bg-amber-400' : 'bg-emerald-400')"></span>
        <p class="font-mono text-[14px] leading-relaxed"
           :class="status.state === 'error' ? 'text-rose-300' : 'text-slate-300'"
           x-text="status.message"></p>
      </div>
      <div x-show="status.state === 'running'" class="gl-working mt-2 h-px bg-ink-600"></div>
    </div>
  </template>

  <!-- ══ result ════════════════════════════════════════════════ -->
  <template x-if="outcome">
    <section class="gl-instrument-bleed relative border-b border-ink-600 px-4 py-3.5">
      <span class="pointer-events-none absolute left-1.5 top-1.5 h-2 w-2 border-l border-t border-ink-500"></span>
      <span class="pointer-events-none absolute right-1.5 top-1.5 h-2 w-2 border-r border-t border-ink-500"></span>
      <span class="pointer-events-none absolute bottom-1.5 left-1.5 h-2 w-2 border-b border-l border-ink-500"></span>
      <span class="pointer-events-none absolute bottom-1.5 right-1.5 h-2 w-2 border-b border-r border-ink-500"></span>

      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <p class="font-mono text-[12px] uppercase tracking-[0.1em] text-slate-500" x-text="current.label"></p>
          <p class="mt-1.5 font-mono text-[20px] leading-none tracking-tight text-slate-50" x-text="outcome.headline"></p>
        </div>
        <div class="flex shrink-0 items-start gap-3">
          <div class="text-right">
            <p class="font-mono text-[12px] uppercase tracking-[0.1em] text-slate-500">took</p>
            <p class="mt-1.5 font-mono text-[20px] leading-none tracking-tight text-slate-50" x-text="outcome.elapsed + ' ms'"></p>
          </div>
          <button type="button" @click="outcome = null; status = { state: 'idle', message: '' }"
                  title="Dismiss this result — any layer it made stays in the list"
                  class="-mr-1 -mt-1 p-1 text-slate-600 transition-colors hover:text-slate-200">
            <svg class="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="m6 6 12 12M18 6 6 18" stroke-linecap="round" />
            </svg>
          </button>
        </div>
      </div>

      <dl class="mt-2.5 grid grid-cols-[7.5rem_1fr] gap-x-3 gap-y-[3px] font-mono text-[14px]">
        <template x-for="line in outcome.lines" :key="line[0]">
          <div class="contents">
            <dt class="uppercase tracking-[0.07em] text-slate-600" x-text="line[0]"></dt>
            <dd class="break-words text-slate-300" x-text="line[1]"></dd>
          </div>
        </template>
      </dl>

      <template x-if="outcome.notes && outcome.notes.length">
        <div class="mt-2 space-y-1">
          <template x-for="(note, i) in outcome.notes" :key="i">
            <p class="text-[14px] leading-relaxed text-slate-500" x-text="note"></p>
          </template>
        </div>
      </template>

      <template x-if="outcome.layerId">
        <button type="button" @click="showLayer(outcome.layerId)"
                class="mt-2.5 border border-ink-500 px-1.5 py-0.5 font-mono text-[14px] text-slate-400 hover:text-slate-200">
          open in data explorer
        </button>
      </template>
    </section>
  </template>

  <!-- ══ measured distance ═════════════════════════════════════ -->
  <template x-if="op === 'distance' && distanceMode === 'map' && pairDistance !== null">
    <section class="border-b border-ink-600 px-4 py-3">
      <p class="font-mono text-[12px] uppercase tracking-[0.1em] text-slate-500">distance</p>
      <p class="mt-1.5 font-mono text-[24px] leading-none tracking-tight text-slate-50">
        <span x-text="num(pairDistance, 3)"></span>
        <span class="text-[14px] text-slate-500" x-text="unitLabel"></span>
      </p>
      <p class="mt-1.5 font-mono text-[12px] leading-relaxed text-slate-600">
        Great-circle distance on a sphere — the figure a map measures, not a route.
      </p>
    </section>
  </template>

  <!-- ══ nearest-neighbour table ═══════════════════════════════ -->
  <template x-if="op === 'distance' && distanceMode === 'layers' && distanceRows.length">
    <section class="border-b border-ink-600">
      <div class="flex items-center gap-2 border-b border-ink-700 px-4 py-1.5">
        <span class="font-mono text-[12px] uppercase tracking-[0.1em] text-slate-500">nearest</span>
        <span class="h-px flex-1 bg-ink-700"></span>
        <span class="font-mono text-[12px] text-slate-600" x-text="distanceRows.length + ' rows'"></span>
      </div>
      <div class="max-h-64 overflow-y-auto">
        <table class="w-full border-collapse font-mono text-[14px]">
          <tbody>
            <template x-for="(row, i) in distanceRows" :key="i">
              <tr class="border-b border-ink-700/60">
                <td class="truncate px-4 py-1 text-slate-300" x-text="row.from"></td>
                <td class="truncate px-1 py-1 text-slate-500" x-text="row.to"></td>
                <td class="whitespace-nowrap px-4 py-1 text-right tabular-nums text-slate-200"
                    x-text="num(row.distance, 3) + ' ' + unitLabel"></td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
    </section>
  </template>

  <!-- ══ zonal table ═══════════════════════════════════════════ -->
  <template x-if="zonalRows.length && op === 'zonal'">
    <section class="border-b border-ink-600">
      <div class="flex items-center gap-2 border-b border-ink-700 px-4 py-1.5">
        <span class="font-mono text-[12px] uppercase tracking-[0.1em] text-slate-500">zonal statistics</span>
        <span class="h-px flex-1 bg-ink-700"></span>
        <span class="font-mono text-[12px] text-slate-600" x-text="zonalNote ? zonalNote.source : ''"></span>
      </div>
      <div class="max-h-72 overflow-y-auto">
        <table class="w-full border-collapse font-mono text-[14px]">
          <thead class="sticky top-0 bg-ink-900/95">
            <tr class="border-b border-ink-600 text-[12px] uppercase tracking-[0.1em] text-slate-600">
              <th class="px-4 py-1 text-left font-normal">zone</th>
              <th class="px-1 py-1 text-right font-normal">mean</th>
              <th class="px-1 py-1 text-right font-normal">count</th>
              <th class="px-1 py-1 text-right font-normal">min</th>
              <th class="px-1 py-1 text-right font-normal">max</th>
              <th class="px-4 py-1 text-right font-normal">std</th>
            </tr>
          </thead>
          <tbody>
            <template x-for="row in zonalRows" :key="row.featureIndex">
              <tr class="border-b border-ink-700/60" :class="row.stats.count ? '' : 'text-slate-700'">
                <td class="truncate px-4 py-1 text-slate-300" x-text="row.label"></td>
                <td class="px-1 py-1 text-right tabular-nums text-slate-100" x-text="num(row.stats.mean, 3)"></td>
                <td class="px-1 py-1 text-right tabular-nums text-slate-400" x-text="row.stats.count.toLocaleString()"></td>
                <td class="px-1 py-1 text-right tabular-nums text-slate-400" x-text="num(row.stats.min, 2)"></td>
                <td class="px-1 py-1 text-right tabular-nums text-slate-400" x-text="num(row.stats.max, 2)"></td>
                <td class="px-4 py-1 text-right tabular-nums text-slate-400" x-text="num(row.stats.std, 3)"></td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
      <template x-if="zonalNote">
        <p class="px-4 py-2 font-mono text-[12px] leading-relaxed text-slate-600">
          <span x-text="zonalNote.raster + ' · ' + zonalNote.source"></span> over
          <span x-text="zonalNote.zones"></span> —
          <span x-text="zonalNote.rule"></span>, nodata excluded.
          <span x-text="zonalNote.tests.toLocaleString() + ' pixels tested.'"></span>
        </p>
      </template>
    </section>
  </template>

  <div class="flex-1"></div>
  <p class="border-t border-ink-600 px-4 py-2 font-mono text-[12px] leading-relaxed text-slate-600">
    Results are layers like any other: inspect them in the Data Explorer, check them in Integrity, export them.
  </p>
   </div>
  </template>
</div>`;
}

export function register(Alpine, store) {
  Alpine.data('spatialAnalysisPanel', () => spatialAnalysisComponent(store));
}

export default { template, register, id: 'spatial' };
