/**
 * landing.js — what a first visitor sees.
 *
 * Before Phase 8b the app opened on a dark sidebar, an empty map and a drop
 * zone folded into a panel section. Someone who had never seen it had to go
 * looking for the first thing to do. Now the first thing to do is the largest
 * thing on screen, the name says what the tool is, and the four capabilities
 * are listed so the scope is legible before anything is loaded.
 *
 * It covers the map while the registry is empty and dissolves on the first
 * layer. Files go through exactly the same ingest path as the Data Explorer's
 * own drop zone — this is a front door, not a second implementation.
 */

import { ingestFiles } from '../core/ingest.js';
import { mapManager } from '../map/map-manager.js';
import { wordmark, icon } from './icons.js';
import { PANELS } from '../app-state.js';

export default {
  id: 'landing',

  register(Alpine, store) {
    Alpine.data('landing', () => ({
      store,
      over: false,
      busy: false,

      get hidden() {
        return store.layers.length > 0;
      },

      get status() { return store.uploadStatus; },

      onDragOver(event) {
        event.preventDefault();
        this.over = true;
      },

      onDragLeave(event) {
        // Leaving for a child element is not leaving.
        if (event.currentTarget.contains(event.relatedTarget)) return;
        this.over = false;
      },

      async onDrop(event) {
        event.preventDefault();
        this.over = false;
        const files = event.dataTransfer && event.dataTransfer.files;
        if (files && files.length) await this.handleFiles(files);
      },

      browse() {
        this.$refs.input.click();
      },

      async onPick(event) {
        const files = event.target.files;
        if (files && files.length) await this.handleFiles(files);
        event.target.value = '';
      },

      async handleFiles(fileList) {
        this.busy = true;
        await ingestFiles(store, fileList, {
          onLayer: (layer) => {
            mapManager.fitToLayer(layer.id);
            store.selectLayer(layer.id);
            store.setActivePanel(layer.type === 'raster' ? 'eo' : 'data');
          },
        });
        this.busy = false;
      },
    }));
  },

  template() {
    const panels = PANELS.map((p) => `
      <li class="flex items-start gap-2.5">
        <span class="mt-px shrink-0 text-accent-500/70">${icon(p.icon, 'h-3.5 w-3.5', 1.5)}</span>
        <span class="min-w-0">
          <span class="block text-[11px] font-medium text-slate-300">${p.label}</span>
          <span class="block text-[10px] leading-snug text-slate-500">${p.blurb}</span>
        </span>
      </li>`).join('');

    return `
<div x-data="landing" x-show="!hidden" x-cloak class="gl-landing">
  <div class="gl-landing-inner w-full max-w-[30rem]">

    <div class="text-center">
      <div class="text-[30px]">${wordmark()}</div>
      <p class="mt-3 text-[13px] leading-relaxed text-slate-400">
        Upload geospatial data to validate, explore and analyse.
      </p>
      <p class="mt-1 font-mono text-[9px] uppercase tracking-[0.22em] text-slate-600">
        nothing leaves your browser
      </p>
    </div>

    <!-- the first thing to do, and so the largest thing here -->
    <div class="gl-dropzone gl-ticks mt-7 px-6 py-9 text-center"
         :class="{ 'is-over': over }"
         @dragover="onDragOver" @dragenter="onDragOver"
         @dragleave="onDragLeave" @drop="onDrop"
         @click="browse()"
         role="button" tabindex="0" @keydown.enter.prevent="browse()" @keydown.space.prevent="browse()"
         aria-label="Upload geospatial data">

      <div class="flex justify-center transition-colors"
           :class="over ? 'text-accent-300' : 'text-slate-500'">
        <span x-show="!busy" x-html="$store.app.icons.uploadLarge"></span>
        <svg x-show="busy" x-cloak class="h-7 w-7 animate-spin" viewBox="0 0 24 24" fill="none"
             stroke="currentColor" stroke-width="2">
          <path d="M12 3a9 9 0 1 0 9 9" stroke-linecap="round" />
        </svg>
      </div>

      <p class="mt-3 text-[13px] text-slate-200">
        <span x-show="!busy">Drop a file here, or <span class="text-accent-300 underline decoration-accent-500/40 underline-offset-4">browse</span></span>
        <span x-show="busy" x-cloak x-text="status.message || 'Parsing…'"></span>
      </p>
      <p class="mt-2 font-mono text-[9px] uppercase leading-relaxed tracking-[0.14em] text-slate-600">
        geojson · shapefile .zip · csv · geotiff
      </p>

      <div x-show="busy" x-cloak class="gl-working mt-4 h-px bg-ink-600"></div>

      <input x-ref="input" type="file" class="hidden" multiple
             accept=".geojson,.json,.zip,.csv,.tsv,.txt,.tif,.tiff,.geotiff"
             @click.stop @change="onPick" />
    </div>

    <!-- an error here, rather than silently back in a panel -->
    <template x-if="status.state === 'error'">
      <div class="mt-4 flex items-start gap-2.5 border border-rose-500/40 bg-rose-500/[0.07] px-3.5 py-2.5">
        <span class="mt-px shrink-0 text-rose-300" x-html="$store.app.icons.alert"></span>
        <div class="min-w-0">
          <p class="font-mono text-[9px] uppercase tracking-[0.18em] text-rose-300">could not load</p>
          <p class="mt-1 text-[11px] leading-snug text-slate-300" x-text="status.message"></p>
        </div>
      </div>
    </template>

    <ul class="mt-8 grid grid-cols-2 gap-x-5 gap-y-3 border-t border-ink-600/70 pt-6">
      ${panels}
    </ul>
  </div>
</div>`;
  },
};
