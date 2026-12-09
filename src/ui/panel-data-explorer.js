/**
 * panel-data-explorer.js — Phase 1's only functional panel.
 *
 * Upload → validate (size cap at file-select) → parse → push into the shared
 * registry → the map manager renders it off the registry event.
 *
 * Panels own their own markup: `template()` is injected into the sidebar mount
 * point by main.js *before* Alpine boots, so Alpine picks up the directives on
 * its first pass.
 */

import {
  loadVectorFile,
  validateFile,
  formatBytes,
  detectFormat,
  FORMAT_LABELS,
  MAX_FILE_BYTES,
  SUPPORTED_EXTENSIONS,
} from '../core/vector-loader.js';
import { formatBbox } from '../core/crs-utils.js';
import { mapManager } from '../map/map-manager.js';

/** Strip the extension for a friendly layer name. */
function baseName(fileName) {
  const dot = fileName.lastIndexOf('.');
  return (dot > 0 ? fileName.slice(0, dot) : fileName).replace(/[_-]+/g, ' ').trim() || fileName;
}

export function dataExplorerComponent() {
  return {
    dragging: false,
    expanded: null,
    busy: false,

    maxLabel: formatBytes(MAX_FILE_BYTES),
    acceptList: SUPPORTED_EXTENSIONS.join(','),
    extensionHint: SUPPORTED_EXTENSIONS.join(' · '),

    // ── helpers used by the template ────────────────────────────────
    bytes(n) { return formatBytes(n); },
    bbox(b) { return formatBbox(b); },
    formatLabel(file) { return FORMAT_LABELS[detectFormat(file)] || 'Unknown'; },
    toggleDetails(id) { this.expanded = this.expanded === id ? null : id; },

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
      const store = this.$store.app;
      const files = Array.from(fileList);
      this.busy = true;

      for (const file of files) {
        const base = { fileName: file.name, fileSize: file.size };

        // ── gate: size cap and format, before any parsing ──
        try {
          validateFile(file);
        } catch (err) {
          store.setUploadStatus(
            'error',
            err.message,
            { ...base, hint: err.hint || null },
            err.code || 'VALIDATION',
          );
          continue;
        }

        store.setUploadStatus('loading', 'Reading ' + file.name + '…', {
          ...base,
          formatLabel: this.formatLabel(file.name),
        });

        try {
          const { geojson, metadata } = await loadVectorFile(file, {
            onStage: (stage) => store.setUploadStatus('loading', stage, {
              ...base,
              formatLabel: this.formatLabel(file.name),
            }),
          });

          const layer = store.addLayer({
            name: baseName(file.name),
            type: 'vector',
            data: geojson,
            metadata,
          });

          mapManager.fitToLayer(layer.id);
          store.setUploadStatus(
            'success',
            'Loaded ' + layer.name,
            { ...metadata, layerId: layer.id, layerName: layer.name },
          );
        } catch (err) {
          store.setUploadStatus(
            'error',
            err && err.message ? err.message : 'Could not read the file.',
            { ...base, hint: (err && err.hint) || null },
            (err && err.code) || 'PARSE_FAILED',
          );
        }
      }

      this.busy = false;
    },

    zoomTo(id) { mapManager.fitToLayer(id); },
    zoomToAll() { mapManager.fitToAll(); },

    remove(id) {
      const store = this.$store.app;
      if (store.uploadStatus.detail && store.uploadStatus.detail.layerId === id) {
        store.resetUploadStatus();
      }
      store.removeLayer(id);
    },
  };
}

export function template() {
  return `
<div x-data="dataExplorerPanel" class="flex flex-col gap-4 p-4">

  <!-- ── Upload ─────────────────────────────────────────────── -->
  <section>
    <h2 class="mb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">Add vector data</h2>

    <div
      @dragover="onDragOver($event)"
      @dragleave="onDragLeave()"
      @drop="onDrop($event)"
      :class="dragging ? 'border-accent-500 bg-accent-500/10' : 'border-ink-500 hover:border-ink-500/80 hover:bg-ink-700/40'"
      class="flex flex-col items-center gap-2 rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors">

      <svg class="h-7 w-7 text-slate-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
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
      <p class="text-[10px] leading-relaxed text-slate-500">
        <span x-text="extensionHint"></span><br />
        max <span x-text="maxLabel"></span> per file
      </p>
    </div>
  </section>

  <!-- ── Upload feedback ────────────────────────────────────── -->
  <section x-show="$store.app.uploadStatus.state !== 'idle'" x-transition.opacity>

    <!-- loading -->
    <div x-show="$store.app.uploadStatus.state === 'loading'"
         class="flex items-center gap-2 rounded-md border border-accent-500/30 bg-accent-500/10 px-3 py-2 text-xs text-accent-300">
      <svg class="h-3.5 w-3.5 shrink-0 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
        <path d="M12 3a9 9 0 1 0 9 9" stroke-linecap="round" />
      </svg>
      <span class="truncate" x-text="$store.app.uploadStatus.message"></span>
    </div>

    <!-- success -->
    <div x-show="$store.app.uploadStatus.state === 'success'"
         class="rounded-md border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs">
      <div class="flex items-start gap-2">
        <svg class="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="m5 13 4 4L19 7" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <div class="min-w-0 flex-1">
          <p class="font-medium text-emerald-300" x-text="$store.app.uploadStatus.message"></p>
          <dl class="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px] text-slate-400">
            <dt>File</dt>
            <dd class="truncate font-mono text-slate-300" x-text="$store.app.uploadStatus.detail?.fileName"></dd>
            <dt>Size</dt>
            <dd class="font-mono text-slate-300" x-text="bytes($store.app.uploadStatus.detail?.fileSize)"></dd>
            <dt>Format</dt>
            <dd class="text-slate-300" x-text="$store.app.uploadStatus.detail?.formatLabel"></dd>
            <dt>Features</dt>
            <dd class="font-mono text-slate-300" x-text="($store.app.uploadStatus.detail?.featureCount ?? 0).toLocaleString()"></dd>
            <dt>Geometry</dt>
            <dd class="text-slate-300" x-text="($store.app.uploadStatus.detail?.geometryTypes || []).join(', ') || '—'"></dd>
            <dt>CRS</dt>
            <dd class="font-mono text-slate-300" x-text="$store.app.uploadStatus.detail?.crs || '—'"></dd>
          </dl>

          <ul x-show="($store.app.uploadStatus.detail?.warnings || []).length"
              class="mt-2 space-y-1 border-t border-emerald-500/20 pt-2 text-[11px] text-amber-300/90">
            <template x-for="warning in ($store.app.uploadStatus.detail?.warnings || [])" :key="warning">
              <li class="flex gap-1.5"><span class="text-amber-400">!</span><span x-text="warning"></span></li>
            </template>
          </ul>
        </div>
      </div>
    </div>

    <!-- error -->
    <div x-show="$store.app.uploadStatus.state === 'error'"
         class="rounded-md border border-rose-500/40 bg-rose-500/10 p-3 text-xs">
      <div class="flex items-start gap-2">
        <svg class="mt-0.5 h-4 w-4 shrink-0 text-rose-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 8v5m0 3v.01" stroke-linecap="round" />
        </svg>
        <div class="min-w-0 flex-1">
          <p class="font-medium text-rose-200" x-text="$store.app.uploadStatus.message"></p>
          <p x-show="$store.app.uploadStatus.detail?.hint"
             class="mt-1 text-[11px] text-rose-200/70" x-text="$store.app.uploadStatus.detail?.hint"></p>
          <p class="mt-2 font-mono text-[10px] uppercase tracking-wider text-rose-300/50"
             x-text="$store.app.uploadStatus.errorCode"></p>
        </div>
        <button type="button" @click="$store.app.resetUploadStatus()"
                class="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-rose-300/70 hover:bg-rose-500/20 hover:text-rose-200">
          Dismiss
        </button>
      </div>
    </div>
  </section>

  <!-- ── Layer list ─────────────────────────────────────────── -->
  <section>
    <div class="mb-2 flex items-center justify-between">
      <h2 class="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">Layers</h2>
      <button type="button" x-show="$store.app.layers.length > 1" @click="zoomToAll()"
              class="text-[11px] text-slate-400 hover:text-accent-400">Zoom to all</button>
    </div>

    <p x-show="$store.app.layers.length === 0" class="rounded-md border border-ink-600 bg-ink-900/40 px-3 py-4 text-center text-[11px] text-slate-500">
      No layers yet.
    </p>

    <ul class="space-y-1.5">
      <template x-for="layer in $store.app.layers" :key="layer.id">
        <li class="rounded-md border border-ink-600 bg-ink-700/40">
          <div class="flex items-center gap-2 px-2 py-2">

            <!-- visibility -->
            <button type="button" @click="$store.app.toggleVisibility(layer.id)"
                    :title="layer.visible ? 'Hide layer' : 'Show layer'"
                    :aria-pressed="layer.visible"
                    class="shrink-0 rounded p-1 text-slate-400 hover:bg-ink-600 hover:text-white">
              <svg x-show="layer.visible" class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
                <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
                <circle cx="12" cy="12" r="2.8" />
              </svg>
              <svg x-show="!layer.visible" class="h-4 w-4 text-slate-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
                <path d="M4 4l16 16" stroke-linecap="round" />
                <path d="M9.9 5.8A9.7 9.7 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.6 3.3M6.6 7.8A17.4 17.4 0 0 0 2.5 12S6 18.5 12 18.5c.9 0 1.7-.1 2.5-.4" />
              </svg>
            </button>

            <!-- swatch + name -->
            <span class="h-3 w-3 shrink-0 rounded-sm ring-1 ring-black/40" :style="'background:' + layer.style.color"></span>
            <button type="button" @click="zoomTo(layer.id)" class="min-w-0 flex-1 text-left" title="Zoom to layer">
              <span class="block truncate text-xs font-medium text-slate-100" x-text="layer.name"></span>
              <span class="block truncate text-[10px] text-slate-500">
                <span x-text="layer.metadata.featureCount.toLocaleString()"></span> features ·
                <span x-text="(layer.metadata.geometryTypes || []).join('/') || 'no geometry'"></span>
              </span>
            </button>

            <!-- details -->
            <button type="button" @click="toggleDetails(layer.id)" title="Layer details"
                    class="shrink-0 rounded p-1 text-slate-500 hover:bg-ink-600 hover:text-white">
              <svg class="h-4 w-4 transition-transform" :class="expanded === layer.id ? 'rotate-180' : ''"
                   viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <path d="m6 9 6 6 6-6" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>

            <!-- remove -->
            <button type="button" @click="remove(layer.id)" title="Remove layer"
                    class="shrink-0 rounded p-1 text-slate-500 hover:bg-rose-500/20 hover:text-rose-300">
              <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <path d="M5 7h14M10 7V5h4v2m-7 0 .7 12a1 1 0 0 0 1 .9h6.6a1 1 0 0 0 1-.9L17 7"
                      stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
          </div>

          <!-- metadata -->
          <div x-show="expanded === layer.id" x-transition.opacity class="border-t border-ink-600 px-3 py-2">
            <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px]">
              <dt class="text-slate-500">Source</dt>
              <dd class="truncate font-mono text-slate-300" x-text="layer.metadata.fileName || '—'"></dd>
              <dt class="text-slate-500">Size</dt>
              <dd class="font-mono text-slate-300" x-text="bytes(layer.metadata.fileSize)"></dd>
              <dt class="text-slate-500">Format</dt>
              <dd class="text-slate-300" x-text="layer.metadata.formatLabel || '—'"></dd>
              <dt class="text-slate-500">CRS</dt>
              <dd class="font-mono text-slate-300" x-text="layer.metadata.crs || '—'"></dd>
              <dt class="text-slate-500">BBox</dt>
              <dd class="break-all font-mono text-[10px] text-slate-300" x-text="bbox(layer.metadata.bbox)"></dd>
              <dt class="text-slate-500">Vertices</dt>
              <dd class="font-mono text-slate-300" x-text="(layer.metadata.positions || 0).toLocaleString()"></dd>
              <dt class="text-slate-500">Fields</dt>
              <dd class="text-slate-300" x-text="(layer.metadata.propertyKeys || []).length"></dd>
            </dl>

            <div x-show="(layer.metadata.propertyKeys || []).length" class="mt-2 flex flex-wrap gap-1">
              <template x-for="key in (layer.metadata.propertyKeys || []).slice(0, 14)" :key="key">
                <span class="rounded bg-ink-600/70 px-1.5 py-0.5 font-mono text-[10px] text-slate-400" x-text="key"></span>
              </template>
            </div>

            <ul x-show="(layer.metadata.warnings || []).length" class="mt-2 space-y-1 text-[10px] text-amber-300/80">
              <template x-for="warning in (layer.metadata.warnings || [])" :key="warning">
                <li class="flex gap-1.5"><span class="text-amber-400">!</span><span x-text="warning"></span></li>
              </template>
            </ul>
          </div>
        </li>
      </template>
    </ul>
  </section>
</div>`;
}

export function register(Alpine) {
  Alpine.data('dataExplorerPanel', dataExplorerComponent);
}

export default { template, register, id: 'data' };
