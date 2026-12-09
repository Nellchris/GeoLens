/**
 * panel-integrity.js — automatic CRS and geometry validation.
 *
 * The runner subscribes to the layer registry, so every layer is diagnosed as
 * it arrives whether or not this panel is on screen; reports live in
 * $store.app.diagnostics, keyed by layer id.
 *
 * The readout is deliberately instrument-like: hairline rules instead of
 * cards, monospace for anything a GIS user would copy (EPSG codes,
 * coordinates, counts), proportional type for prose, and severity carried by
 * glyph, bar weight and density as well as hue.
 */

import { detectCRS, swapAxes, bboxFromGeoJson, formatBbox } from '../core/crs-utils.js';
import { validateGeometry, fixGeometry, describeFixes, ISSUE_TYPES } from '../core/geometry-validator.js';
import { downloadText, toGeoJsonText, exportFileName } from '../core/attributes.js';
import { mapManager } from '../map/map-manager.js';

/** Run both analyses over one layer and store the report. */
export function runDiagnostics(store, layer) {
  const data = store.layerData(layer.id);
  if (!data) return null;

  const started = performance.now();
  const crs = detectCRS(data);
  const geometry = validateGeometry(data);
  const durationMs = Math.round((performance.now() - started) * 10) / 10;

  const report = {
    layerId: layer.id,
    layerName: layer.name,
    crs,
    geometry,
    ranAt: new Date().toISOString(),
    durationMs,
    counts: {
      error: geometry.summary.errorCount + crs.issues.filter((i) => i.severity === 'error').length,
      warning: geometry.summary.warningCount + crs.issues.filter((i) => i.severity === 'warning').length,
      info: geometry.summary.infoCount + crs.issues.filter((i) => i.severity === 'info').length,
    },
  };

  store.setDiagnostic(layer.id, report);
  return report;
}

/** CRS findings presented in the same shape as geometry issues. */
function crsIssueRows(report) {
  if (!report || !report.crs) return [];
  return report.crs.issues.map((issue, index) => ({
    id: `crs:${issue.type}:${index}`,
    scope: 'crs',
    featureIndex: null,
    geometryType: null,
    type: issue.type,
    label: (ISSUE_TYPES[issue.type] && ISSUE_TYPES[issue.type].label) || issue.type.replace(/_/g, ' '),
    severity: issue.severity,
    fixable: false,
    description: issue.description,
    coordinates: issue.coordinates || null,
    count: issue.coordinates ? issue.coordinates.length : null,
  }));
}

function geometryIssueRows(report) {
  if (!report || !report.geometry) return [];
  return report.geometry.issues.map((issue) => ({ ...issue, scope: 'geometry' }));
}

export function integrityComponent(store) {
  return {
    selectedLayerId: null,
    activeIssueId: null,
    severityFilter: 'all',
    selectedFeature: null,
    lastFix: null,
    swap: { previewing: false, backup: null, backupBbox: null, layerId: null },
    busy: false,
    notice: null,

    // ── lifecycle ───────────────────────────────────────────────────
    init() {
      if (!this.selectedLayerId && store.layers.length) {
        this.selectedLayerId = store.layers[store.layers.length - 1].id;
      }

      // Follow the newest layer, and never point at one that has gone.
      this.$watch('$store.app.layers.length', () => {
        const layers = store.layers;
        if (!layers.length) {
          this.selectedLayerId = null;
          this.resetSelection();
          return;
        }
        if (!layers.some((l) => l.id === this.selectedLayerId)) {
          this.selectLayer(layers[layers.length - 1].id);
        }
      });

      // Diagnostic overlay follows the panel.
      this.$watch('$store.app.activePanel', (panel) => {
        mapManager.setDiagnosticMode(panel === 'integrity');
        if (panel !== 'integrity') this.resetSelection();
      });
      mapManager.setDiagnosticMode(store.activePanel === 'integrity');

      // Clicking a feature on the map reports its findings here.
      mapManager.onDiagnosticSelect = (hit) => this.onMapSelect(hit);
    },

    // ── derived state ───────────────────────────────────────────────
    get layer() {
      return this.selectedLayerId ? store.getLayer(this.selectedLayerId) : null;
    },
    get report() {
      return this.selectedLayerId ? store.diagnostics[this.selectedLayerId] || null : null;
    },
    get crs() {
      return this.report ? this.report.crs : null;
    },
    get summary() {
      return this.report ? this.report.geometry.summary : null;
    },
    get allRows() {
      const report = this.report;
      if (!report) return [];
      return [...crsIssueRows(report), ...geometryIssueRows(report)];
    },
    get rows() {
      const rows = this.allRows;
      return this.severityFilter === 'all'
        ? rows
        : rows.filter((r) => r.severity === this.severityFilter);
    },
    get groups() {
      const rows = this.rows;
      return ['error', 'warning', 'info']
        .map((severity) => ({ severity, items: rows.filter((r) => r.severity === severity) }))
        .filter((group) => group.items.length);
    },
    get counts() {
      const rows = this.allRows;
      return {
        error: rows.filter((r) => r.severity === 'error').length,
        warning: rows.filter((r) => r.severity === 'warning').length,
        info: rows.filter((r) => r.severity === 'info').length,
      };
    },
    get fixes() {
      return this.report ? describeFixes(this.report.geometry) : { fixable: 0, text: 'Nothing to fix' };
    },
    get axisSwap() {
      return this.crs ? this.crs.axisSwap : null;
    },
    get confidenceCells() {
      return Math.max(1, Math.round((this.crs ? this.crs.confidenceScore : 0) * 10));
    },

    // ── presentation helpers ────────────────────────────────────────
    glyph(severity) {
      return severity === 'error' ? '■' : severity === 'warning' ? '▲' : '○';
    },
    severityText(severity) {
      return severity === 'error' ? 'text-rose-400'
        : severity === 'warning' ? 'text-amber-400' : 'text-sky-400';
    },
    severityBar(severity) {
      return severity === 'error' ? 'bg-rose-500 w-[3px]'
        : severity === 'warning' ? 'bg-amber-500 w-[2px]' : 'bg-sky-500/70 w-px';
    },
    severityLabel(severity) {
      return severity === 'error' ? 'ERRORS' : severity === 'warning' ? 'WARNINGS' : 'NOTES';
    },
    confidenceClass() {
      const c = this.crs ? this.crs.confidence : 'unknown';
      if (c === 'declared' || c === 'high') return 'bg-emerald-400';
      if (c === 'medium') return 'bg-amber-400';
      return 'bg-rose-400';
    },
    num(value) {
      return (value ?? 0).toLocaleString();
    },
    coord(position) {
      if (!Array.isArray(position)) return '--';
      const fmt = (v) => (Math.abs(v) >= 1000 ? v.toFixed(2) : v.toFixed(5));
      return fmt(position[0]) + ', ' + fmt(position[1]);
    },
    extent(bbox, axis) {
      if (!bbox) return '--';
      const fmt = (v) => (Math.abs(v) >= 1000 ? v.toFixed(2) : v.toFixed(5));
      return axis === 'x' ? fmt(bbox[0]) + ' … ' + fmt(bbox[2]) : fmt(bbox[1]) + ' … ' + fmt(bbox[3]);
    },
    layerGlyph(layerId) {
      const report = store.diagnostics[layerId];
      if (!report) return '·';
      if (report.counts.error) return '■';
      if (report.counts.warning) return '▲';
      return '○';
    },
    layerGlyphClass(layerId) {
      const report = store.diagnostics[layerId];
      if (!report) return 'text-slate-600';
      if (report.counts.error) return 'text-rose-400';
      if (report.counts.warning) return 'text-amber-400';
      return 'text-emerald-400';
    },

    // ── interaction ─────────────────────────────────────────────────
    selectLayer(id) {
      this.selectedLayerId = id;
      this.resetSelection();
      this.lastFix = null;
    },

    resetSelection() {
      this.activeIssueId = null;
      this.selectedFeature = null;
      mapManager.clearHighlight();
    },

    /** Click an issue: zoom the map to the feature and mark it. */
    selectIssue(row) {
      if (this.activeIssueId === row.id) {
        this.resetSelection();
        return;
      }
      this.activeIssueId = row.id;
      this.selectedFeature = null;

      if (row.featureIndex === null || row.featureIndex === undefined || row.featureIndex < 0) {
        // Collection-level or CRS finding: show the whole layer instead.
        mapManager.clearHighlight();
        if (row.coordinates && row.coordinates.length) {
          mapManager.highlightFeature(this.selectedLayerId, null, {});
        }
        mapManager.fitToLayer(this.selectedLayerId);
        return;
      }

      mapManager.highlightFeature(this.selectedLayerId, row.featureIndex, {
        severity: row.severity,
        coordinates: row.coordinates || [],
      });
    },

    /** A feature was clicked on the map while diagnostics are active. */
    onMapSelect(hit) {
      if (!hit || hit.featureIndex === null) return;
      if (hit.layerId !== this.selectedLayerId) this.selectLayer(hit.layerId);

      const rows = this.allRows.filter((r) => r.featureIndex === hit.featureIndex);
      const severity = rows.some((r) => r.severity === 'error') ? 'error'
        : rows.some((r) => r.severity === 'warning') ? 'warning' : 'info';

      this.selectedFeature = {
        featureIndex: hit.featureIndex,
        geometryType: hit.geometryType,
        rows,
      };
      this.activeIssueId = rows.length ? rows[0].id : null;

      mapManager.highlightFeature(hit.layerId, hit.featureIndex, {
        severity: rows.length ? severity : 'info',
        coordinates: rows.flatMap((r) => r.coordinates || []),
        zoom: false,
      });
    },

    rerun() {
      const layer = this.layer;
      if (!layer) return;
      this.busy = true;
      runDiagnostics(store, layer);
      this.resetSelection();
      this.busy = false;
      this.flash('Re-ran diagnostics on ' + layer.name + '.');
    },

    flash(message) {
      this.notice = message;
      setTimeout(() => { if (this.notice === message) this.notice = null; }, 6000);
    },

    // ── repair ──────────────────────────────────────────────────────

    /** Repair in memory and re-validate, without touching the file system. */
    buildFix() {
      const layer = this.layer;
      if (!layer) return null;
      const source = store.layerData(layer.id);
      const { geojson, applied, log } = fixGeometry(source);
      const revalidation = validateGeometry(geojson);
      return { layer, geojson, applied, log, revalidation };
    },

    /**
     * Repair, keep, and write out. The repaired geometry replaces the layer in
     * the registry as well as being downloaded — otherwise the map, the
     * Data Explorer's export and this download would disagree about what the
     * layer is.
     */
    fixAndExport() {
      const result = this.buildFix();
      if (!result) return;

      store.replaceLayerData(result.layer.id, result.geojson, {
        bbox: bboxFromGeoJson(result.geojson),
        repairedAt: new Date().toISOString(),
      });

      const fileName = exportFileName(result.layer.metadata.fileName || result.layer.name, 'geojson')
        .replace('_export.', '_fixed.');
      downloadText(fileName, toGeoJsonText(result.geojson), 'application/geo+json');

      this.lastFix = {
        applied: result.applied,
        log: result.log,
        fileName,
        remainingErrors: result.revalidation.summary.errorCount,
        remainingWarnings: result.revalidation.summary.warningCount,
      };
      this.resetSelection();
    },

    // ── axis swap ───────────────────────────────────────────────────

    swapPreview() {
      const layer = this.layer;
      if (!layer || this.swap.previewing) return;

      const original = store.layerData(layer.id);
      const swapped = swapAxes(original);
      const bbox = bboxFromGeoJson(swapped);

      this.swap = {
        previewing: true,
        backup: original,
        backupBbox: layer.metadata.bbox,
        layerId: layer.id,
      };

      store.replaceLayerData(layer.id, swapped, { bbox, axisSwapped: true });
      this.resetSelection();
      mapManager.fitToLayer(layer.id);
      this.flash('Previewing swapped axes — nothing is committed yet.');
    },

    commitSwap() {
      const layer = this.layer;
      this.swap = { previewing: false, backup: null, backupBbox: null, layerId: null };
      this.flash('Axis swap kept' + (layer ? ' for ' + layer.name : '') + '. Export it from Fix & Export.');
    },

    revertSwap() {
      if (!this.swap.previewing || !this.swap.layerId) return;
      const layer = store.getLayer(this.swap.layerId);
      if (layer) {
        store.replaceLayerData(layer.id, this.swap.backup, {
          bbox: this.swap.backupBbox,
          axisSwapped: false,
        });
        mapManager.fitToLayer(layer.id);
      }
      this.swap = { previewing: false, backup: null, backupBbox: null, layerId: null };
      this.resetSelection();
      this.flash('Reverted to the original coordinate order.');
    },

    bboxText(bbox) {
      return formatBbox(bbox);
    },
  };
}

export function template() {
  return `
<div x-data="integrityPanel" class="flex flex-col">

  <!-- ── nothing loaded ─────────────────────────────────────── -->
  <div x-show="!$store.app.layers.length" class="p-4">
    <div class="border border-dashed border-ink-500 bg-ink-900/40 px-3 py-7 text-center">
      <p class="font-mono text-[10px] uppercase tracking-[0.22em] text-slate-500">no layer loaded</p>
      <p class="mx-auto mt-2 max-w-[16rem] text-[11px] leading-relaxed text-slate-500">
        Add vector data in the Data Explorer. Every layer is validated the moment it arrives.
      </p>
    </div>
  </div>

  <template x-if="$store.app.layers.length">
    <div>

      <!-- ── layer selector ───────────────────────────────────── -->
      <div x-show="$store.app.layers.length > 1"
           class="flex items-stretch gap-px border-b border-ink-600 bg-ink-600/60">
        <template x-for="l in $store.app.layers" :key="l.id">
          <button type="button" @click="selectLayer(l.id)"
                  :class="l.id === selectedLayerId ? 'bg-ink-700' : 'bg-ink-800 hover:bg-ink-700/60'"
                  class="min-w-0 flex-1 px-2 py-1.5 text-left">
            <span class="flex items-center gap-1.5">
              <span class="font-mono text-[10px]" :class="layerGlyphClass(l.id)" x-text="layerGlyph(l.id)"></span>
              <span class="truncate font-mono text-[10px]"
                    :class="l.id === selectedLayerId ? 'text-slate-100' : 'text-slate-500'"
                    x-text="l.name"></span>
            </span>
          </button>
        </template>
      </div>

      <div x-show="!report" class="px-4 py-6 text-center font-mono text-[10px] uppercase tracking-[0.2em] text-slate-600">
        awaiting diagnostics
      </div>

      <template x-if="report">
        <div>

          <!-- ══ CRS instrument ══════════════════════════════════ -->
          <section class="relative border-b border-ink-600 px-4 py-3.5">
            <span class="pointer-events-none absolute left-1.5 top-1.5 h-2 w-2 border-l border-t border-ink-500"></span>
            <span class="pointer-events-none absolute right-1.5 top-1.5 h-2 w-2 border-r border-t border-ink-500"></span>
            <span class="pointer-events-none absolute bottom-1.5 left-1.5 h-2 w-2 border-b border-l border-ink-500"></span>
            <span class="pointer-events-none absolute bottom-1.5 right-1.5 h-2 w-2 border-b border-r border-ink-500"></span>

            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0">
                <p class="font-mono text-[9px] uppercase tracking-[0.22em] text-slate-500">reference system</p>
                <p class="mt-1.5 truncate font-mono text-[19px] leading-none tracking-tight"
                   :class="crs.detectedCRS ? 'text-slate-50' : 'text-rose-300'"
                   x-text="crs.detectedCRS || 'UNRESOLVED'"></p>
              </div>
              <span class="shrink-0 border px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.16em]"
                    :class="crs.confidence === 'declared' || crs.confidence === 'high'
                      ? 'border-emerald-500/40 text-emerald-300'
                      : crs.confidence === 'medium'
                        ? 'border-amber-500/40 text-amber-300'
                        : 'border-rose-500/40 text-rose-300'"
                    x-text="crs.confidence"></span>
            </div>

            <div class="mt-3 flex items-center gap-2">
              <div class="flex gap-px" aria-hidden="true">
                <template x-for="i in 10" :key="i">
                  <span class="h-2.5 w-[5px]" :class="i <= confidenceCells ? confidenceClass() : 'bg-ink-600'"></span>
                </template>
              </div>
              <span class="font-mono text-[10px] text-slate-500"
                    x-text="crs.confidenceScore.toFixed(2) + ' · ' + crs.source"></span>
            </div>

            <dl class="mt-3 grid grid-cols-[4.75rem_1fr] gap-x-3 gap-y-[3px] font-mono text-[10px]">
              <dt class="uppercase tracking-[0.12em] text-slate-600">extent x</dt>
              <dd class="text-slate-300" x-text="extent(crs.bbox, 'x')"></dd>
              <dt class="uppercase tracking-[0.12em] text-slate-600">extent y</dt>
              <dd class="text-slate-300" x-text="extent(crs.bbox, 'y')"></dd>
              <dt class="uppercase tracking-[0.12em] text-slate-600">vertices</dt>
              <dd class="text-slate-300" x-text="num(crs.stats.count)"></dd>
              <dt class="uppercase tracking-[0.12em] text-slate-600">axis order</dt>
              <dd :class="axisSwap.suspected ? 'text-amber-300' : axisSwap.ambiguous ? 'text-slate-400' : 'text-slate-300'"
                  x-text="axisSwap.suspected ? 'lat,lon — SWAP SUSPECTED'
                          : axisSwap.ambiguous ? 'lon,lat — unverifiable' : 'lon,lat'"></dd>
            </dl>

            <p class="mt-2.5 border-l border-ink-500 pl-2 text-[11px] leading-relaxed text-slate-400"
               x-text="crs.evidence || axisSwap.reason"></p>

            <!-- axis-swap action -->
            <div x-show="axisSwap.suspected || swap.previewing" class="mt-3 border border-amber-500/30 bg-amber-500/[0.07] p-2.5">
              <p class="font-mono text-[9px] uppercase tracking-[0.18em] text-amber-300"
                 x-text="swap.previewing ? 'previewing swapped axes' : 'axis swap available'"></p>
              <p class="mt-1 text-[11px] leading-relaxed text-slate-300" x-text="axisSwap.reason"></p>
              <p x-show="!swap.previewing && crs.bbox && Math.abs(crs.bbox[3]) > 90"
                 class="mt-1 text-[11px] leading-relaxed text-amber-200/80">
                Nothing can draw on the map at these coordinates — latitude beyond ±90°.
              </p>
              <p x-show="axisSwap.swappedBbox" class="mt-1.5 font-mono text-[10px] text-slate-500">
                <span x-text="swap.previewing ? 'restores to' : 'becomes'"></span>
                <span class="text-slate-400" x-text="bboxText(axisSwap.swappedBbox)"></span>
              </p>
              <div class="mt-2 flex gap-1.5">
                <button type="button" x-show="!swap.previewing" @click="swapPreview()"
                        class="border border-amber-500/50 bg-amber-500/10 px-2 py-1 font-mono text-[10px] uppercase tracking-[0.12em] text-amber-200 hover:bg-amber-500/20">
                  swap &amp; preview
                </button>
                <button type="button" x-show="swap.previewing" @click="commitSwap()"
                        class="border border-emerald-500/50 bg-emerald-500/10 px-2 py-1 font-mono text-[10px] uppercase tracking-[0.12em] text-emerald-200 hover:bg-emerald-500/20">
                  keep swap
                </button>
                <button type="button" x-show="swap.previewing" @click="revertSwap()"
                        class="border border-ink-500 px-2 py-1 font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400 hover:bg-ink-700">
                  revert
                </button>
              </div>
            </div>
          </section>

          <!-- ══ severity ledger (also the filter) ══════════════ -->
          <section class="grid grid-cols-3 gap-px border-b border-ink-600 bg-ink-600/60">
            <template x-for="sev in ['error','warning','info']" :key="sev">
              <button type="button" @click="severityFilter = (severityFilter === sev ? 'all' : sev)"
                      :title="'Filter to ' + severityLabel(sev).toLowerCase()"
                      :class="severityFilter === sev ? 'bg-ink-700' : 'bg-ink-800 hover:bg-ink-700/50'"
                      class="relative px-3 py-2 text-left">
                <span class="absolute inset-y-0 left-0" :class="severityBar(sev)"></span>
                <span class="flex items-baseline gap-1.5">
                  <span class="font-mono text-[11px]" :class="severityText(sev)" x-text="glyph(sev)"></span>
                  <span class="font-mono text-[21px] leading-none"
                        :class="counts[sev] ? 'text-slate-100' : 'text-slate-600'"
                        x-text="counts[sev]"></span>
                </span>
                <span class="mt-1.5 block font-mono text-[9px] uppercase tracking-[0.14em] text-slate-500"
                      x-text="severityLabel(sev)"></span>
              </button>
            </template>
          </section>

          <p class="flex items-center gap-1.5 border-b border-ink-600 px-4 py-1.5 font-mono text-[9px] uppercase tracking-[0.14em] text-slate-600">
            <span x-text="num(summary.totalFeatures)" class="text-slate-400"></span><span>features</span>
            <span class="text-ink-500">/</span>
            <span x-text="num(summary.validCount)" class="text-slate-400"></span><span>clean</span>
            <span class="text-ink-500">/</span>
            <span x-text="report.durationMs" class="text-slate-400"></span><span>ms</span>
            <span x-show="severityFilter !== 'all'" class="ml-auto normal-case tracking-normal text-accent-400">
              <button type="button" @click="severityFilter = 'all'" class="hover:text-accent-300">clear filter</button>
            </span>
          </p>

          <!-- ══ map-click detail ═══════════════════════════════ -->
          <div x-show="selectedFeature" class="border-b border-ink-600 bg-ink-900/50 px-4 py-2">
            <div class="flex items-baseline justify-between">
              <span class="font-mono text-[9px] uppercase tracking-[0.18em] text-accent-400">selected on map</span>
              <button type="button" @click="resetSelection()" class="font-mono text-[9px] uppercase tracking-[0.14em] text-slate-500 hover:text-slate-300">clear</button>
            </div>
            <p class="mt-1 font-mono text-[11px] text-slate-200">
              <span x-text="'F' + (selectedFeature ? selectedFeature.featureIndex : '')"></span>
              <span class="text-slate-500" x-text="selectedFeature ? (selectedFeature.geometryType || '') : ''"></span>
            </p>
            <p class="mt-0.5 text-[11px] text-slate-400"
               x-text="selectedFeature && selectedFeature.rows.length
                 ? selectedFeature.rows.length + ' finding(s) on this feature'
                 : 'No findings on this feature.'"></p>
          </div>

          <!-- ══ findings ══════════════════════════════════════ -->
          <section>
            <template x-for="group in groups" :key="group.severity">
              <div>
                <div class="flex items-center gap-2 bg-ink-900/60 px-4 py-1">
                  <span class="font-mono text-[9px] uppercase tracking-[0.2em]"
                        :class="severityText(group.severity)" x-text="severityLabel(group.severity)"></span>
                  <span class="h-px flex-1 bg-ink-600"></span>
                  <span class="font-mono text-[9px] text-slate-600" x-text="group.items.length"></span>
                </div>

                <ul>
                  <template x-for="row in group.items" :key="row.id">
                    <li class="relative border-b border-ink-700/70">
                      <span class="absolute inset-y-0 left-0" :class="severityBar(row.severity)"></span>
                      <button type="button" @click="selectIssue(row)"
                              :class="activeIssueId === row.id ? 'bg-ink-700/80' : 'hover:bg-ink-700/40'"
                              class="block w-full py-2 pl-4 pr-3 text-left transition-colors">
                        <div class="flex items-baseline justify-between gap-2">
                          <span class="truncate font-mono text-[10px] uppercase tracking-[0.1em]"
                                :class="severityText(row.severity)"
                                x-text="row.type.replace(/_/g, ' ')"></span>
                          <span class="shrink-0 font-mono text-[9px] text-slate-600"
                                x-text="(row.featureIndex !== null && row.featureIndex >= 0) ? 'F' + row.featureIndex : row.scope"></span>
                        </div>
                        <p class="mt-0.5 text-[11px] leading-snug text-slate-300" x-text="row.description"></p>
                        <p x-show="row.coordinates && row.coordinates.length"
                           class="mt-1 font-mono text-[10px] text-slate-500">
                          <span x-text="coord(row.coordinates ? row.coordinates[0] : null)"></span><span
                             x-show="row.coordinates && row.coordinates.length > 1"
                             x-text="'  +' + ((row.coordinates ? row.coordinates.length : 1) - 1)"></span>
                        </p>
                        <p x-show="activeIssueId === row.id && row.hint"
                           class="mt-1.5 border-l border-ink-500 pl-2 text-[10px] leading-relaxed text-slate-500"
                           x-text="row.hint"></p>
                      </button>
                    </li>
                  </template>
                </ul>
              </div>
            </template>

            <div x-show="!rows.length" class="px-4 py-7 text-center">
              <p class="font-mono text-[10px] uppercase tracking-[0.2em] text-emerald-400">no findings</p>
              <p class="mx-auto mt-1.5 max-w-[15rem] text-[11px] leading-relaxed text-slate-500"
                 x-text="severityFilter === 'all'
                   ? 'Every feature passed geometry and CRS validation.'
                   : 'Nothing at this severity. Clear the filter to see the rest.'"></p>
            </div>
          </section>

          <!-- ══ actions ═══════════════════════════════════════ -->
          <section class="border-t border-ink-600 bg-ink-800/95 px-4 py-3">
            <div class="flex gap-1.5">
              <button type="button" @click="fixAndExport()" :disabled="!fixes.fixable"
                      :class="fixes.fixable
                        ? 'border-accent-500/60 bg-accent-500/10 text-accent-200 hover:bg-accent-500/20'
                        : 'border-ink-600 text-slate-600 cursor-not-allowed'"
                      class="min-w-0 flex-1 border px-2 py-1.5 text-left">
                <span class="block font-mono text-[10px] uppercase tracking-[0.14em]">fix &amp; export</span>
                <span class="mt-0.5 block truncate font-mono text-[9px] text-slate-500" x-text="fixes.text"></span>
              </button>
              <button type="button" @click="rerun()" title="Re-run diagnostics"
                      class="shrink-0 border border-ink-600 px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-slate-400 hover:bg-ink-700 hover:text-slate-200">
                re-run
              </button>
            </div>

            <div x-show="lastFix" class="mt-2 border-l-2 border-emerald-500/60 bg-emerald-500/[0.07] py-1.5 pl-2 pr-2">
              <p class="font-mono text-[9px] uppercase tracking-[0.16em] text-emerald-300">applied to layer &amp; exported</p>
              <p class="mt-0.5 break-all font-mono text-[10px] text-slate-300" x-text="lastFix ? lastFix.fileName : ''"></p>
              <template x-for="line in (lastFix ? lastFix.log : [])" :key="line">
                <p class="text-[10px] leading-snug text-slate-400" x-text="line"></p>
              </template>
              <p class="mt-1 font-mono text-[10px]"
                 :class="lastFix && lastFix.remainingErrors ? 'text-amber-300' : 'text-emerald-300'"
                 x-text="lastFix ? ('re-validated: ' + lastFix.remainingErrors + ' errors, ' + lastFix.remainingWarnings + ' warnings remain') : ''"></p>
            </div>

            <p x-show="notice" x-transition.opacity class="mt-2 font-mono text-[10px] leading-relaxed text-accent-300" x-text="notice"></p>
          </section>

        </div>
      </template>
    </div>
  </template>
</div>`;
}

export function register(Alpine, store) {
  Alpine.data('integrityPanel', () => integrityComponent(store));

  // Diagnostics are a property of the registry, not of this panel being open.
  store.subscribe((event, layer) => {
    if (event === 'layer:add' || event === 'layer:data') runDiagnostics(store, layer);
  });
  for (const layer of store.layers) runDiagnostics(store, layer);
}

export default { template, register, id: 'integrity' };
