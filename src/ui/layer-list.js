/**
 * layer-list.js — the layer list, once, for all four panels.
 *
 * It used to live inside the Data Explorer, which meant the other three
 * panels each had their own narrower picker and no way to hide, zoom to or
 * drop a layer without going back. Now it sits in the shell between the tabs
 * and the panel body, so whichever panel is open, the layers are there.
 *
 * Selection is shared but not imposed: clicking a row tells the store, the
 * store emits `ui:select`, and each panel takes the layer only if it is one
 * it can do something with. The EO Explorer ignores a vector; the Integrity
 * panel ignores a raster. Panels keep their own selection state.
 */

import { ingestFiles } from '../core/ingest.js';
import { mapManager } from '../map/map-manager.js';
import { icon } from './icons.js';

/**
 * Rendered raster thumbnails, keyed by layer id and render signature. Kept
 * out of Alpine: these are data URLs a few kilobytes each, and nothing is
 * served by making them reactive.
 */
const thumbCache = new Map();
const THUMB_W = 42;
const THUMB_H = 30;

export default {
  id: 'layers',

  register(Alpine, store) {
    Alpine.data('layerList', () => ({
      store,

      get layers() { return store.layers; },
      get count() { return store.layers.length; },
      get selectedId() { return store.selectedLayerId; },

      num(value) { return (value ?? 0).toLocaleString(); },

      select(id) { store.selectLayer(id); },
      zoomTo(id) { mapManager.fitToLayer(id); },
      zoomToAll() { mapManager.fitToAll(); },

      confirmingClear: false,

    /** A file picker from the list header, reachable in every panel. */
    add() {
      this.$refs.add.click();
    },

    async onPick(event) {
      const files = event.target.files;
      event.target.value = '';
      if (!files || !files.length) return;
      await ingestFiles(store, files, {
        onLayer: (layer) => {
          mapManager.fitToLayer(layer.id);
          store.selectLayer(layer.id);
        },
      });
    },

    clearAll() {
      this.confirmingClear = false;
      store.clearLayers();
    },

    remove(id) {
        const layer = store.getLayer(id);
        const name = layer ? layer.name : 'layer';
        if (store.uploadStatus.detail && store.uploadStatus.detail.layerId === id) {
          store.resetUploadStatus();
        }
        thumbCache.delete(id);
        store.removeLayer(id);
        store.notify(`Removed ${name}`, 'info');
      },

      /**
       * The Integrity verdict, carried on the row. Validation runs the moment
       * a layer arrives, so this is already known wherever you are: a square
       * for errors, a triangle for warnings, a ring for clean.
       */
      health(layer) {
        const report = store.diagnostics[layer.id];
        if (!report) return { glyph: '', title: '', cls: 'text-slate-700' };
        if (report.counts.error) {
          return { glyph: '■', cls: 'text-rose-400',
            title: `${report.counts.error} error${report.counts.error === 1 ? '' : 's'} — see Integrity` };
        }
        if (report.counts.warning) {
          return { glyph: '▲', cls: 'text-amber-400',
            title: `${report.counts.warning} warning${report.counts.warning === 1 ? '' : 's'} — see Integrity` };
        }
        return { glyph: '○', cls: 'text-emerald-400', title: 'No geometry or CRS issues found' };
      },

      /** What the row's swatch should be for a vector layer. */
      swatch(layer) {
        const style = layer.style || {};
        if (style.mode === 'categorical' && (style.categories || []).length) {
          const a = style.categories[0]?.color || style.color;
          const b = style.categories[1]?.color || style.color;
          return `linear-gradient(135deg, ${a} 50%, ${b} 50%)`;
        }
        return style.color || '#8b9aab';
      },

      /**
       * A raster's row shows what the raster currently looks like. The render
       * canvas already exists — this scales it down and caches the result
       * against the settings that produced it, so a thumbnail is redrawn when
       * the render changes and not once per frame.
       */
      thumb(layer) {
        if (layer.type !== 'raster') return null;
        const r = layer.render || {};
        const key = [
          layer.id, r.mode, r.band, r.index,
          (r.bands || []).join(','),
          r.stretch && `${r.stretch.min}:${r.stretch.max}`,
          r.indexStretch && `${r.indexStretch.min}:${r.indexStretch.max}`,
        ].join('|');

        const hit = thumbCache.get(layer.id);
        if (hit && hit.key === key) return hit.url;

        const source = mapManager.rasterCanvas ? mapManager.rasterCanvas(layer.id) : null;
        if (!source || !source.width) return hit ? hit.url : null;

        try {
          const canvas = document.createElement('canvas');
          canvas.width = THUMB_W;
          canvas.height = THUMB_H;
          const ctx = canvas.getContext('2d');
          // Fit the whole scene in, letterboxed, rather than cropping it.
          const scale = Math.min(THUMB_W / source.width, THUMB_H / source.height);
          const w = Math.max(1, Math.round(source.width * scale));
          const h = Math.max(1, Math.round(source.height * scale));
          ctx.imageSmoothingEnabled = true;
          ctx.drawImage(source, Math.round((THUMB_W - w) / 2), Math.round((THUMB_H - h) / 2), w, h);
          const url = canvas.toDataURL('image/png');
          thumbCache.set(layer.id, { key, url });
          return url;
        } catch (err) {
          // A tainted or zero-sized canvas is not worth an exception here.
          return hit ? hit.url : null;
        }
      },
    }));
  },

  template() {
    return `
<section x-data="layerList" x-show="count" class="shrink-0 border-b border-ink-600">
  <div class="gl-section-head flex w-full items-center gap-2 border-b border-ink-600 px-4 py-1.5">
    <span class="gl-label">layers</span>
    <span class="font-mono text-[12px] tabular-nums text-slate-600" x-text="count"></span>
    <span class="h-px flex-1 bg-ink-600"></span>

    <!-- Add, not "upload": nothing is being sent anywhere. -->
    <button type="button" @click="add()" title="Add a layer from a file"
            class="flex items-center gap-1 border border-accent-500/45 bg-accent-500/10 px-1.5 py-0.5 font-mono text-[12px] uppercase tracking-[0.07em] text-accent-300 transition-colors hover:border-accent-500 hover:bg-accent-500/20">
      <span class="text-[14px] leading-none">+</span> add layer
    </button>

    <button type="button" x-show="count > 1" @click="zoomToAll()" title="Fit every layer in view"
            class="font-mono text-[12px] uppercase tracking-[0.08em] text-slate-500 hover:text-accent-300">
      zoom all
    </button>

    <!-- Two clicks, because it throws away the session's work. -->
    <button type="button" @click="confirmingClear ? clearAll() : (confirmingClear = true)"
            @mouseleave="confirmingClear = false"
            :title="confirmingClear ? 'Click again to remove every layer' : 'Remove every layer'"
            class="font-mono text-[12px] uppercase tracking-[0.08em] transition-colors"
            :class="confirmingClear ? 'text-rose-300' : 'text-slate-600 hover:text-rose-300'"
            x-text="confirmingClear ? 'sure?' : 'clear'"></button>

    <input x-ref="add" type="file" class="hidden" multiple
           accept=".geojson,.json,.zip,.csv,.tif,.tiff" @change="onPick($event)" />
  </div>

  <ul class="max-h-[32vh] overflow-y-auto">
    <template x-for="l in layers" :key="l.id">
      <li class="relative border-b border-ink-700/60 last:border-b-0">
        <span class="absolute inset-y-0 left-0 w-[2px] transition-colors"
              :class="l.id === selectedId ? 'bg-accent-500' : 'bg-transparent'"></span>

        <div class="flex items-center gap-2 py-1.5 pl-3 pr-2 transition-colors"
             :class="l.id === selectedId ? 'bg-ink-700/55' : 'hover:bg-ink-700/25'">

          <button type="button" @click="$store.app.toggleVisibility(l.id)"
                  :title="l.visible ? 'Hide ' + l.name : 'Show ' + l.name" :aria-pressed="l.visible"
                  class="shrink-0 p-1 transition-colors"
                  :class="l.visible ? 'text-slate-400 hover:text-slate-100' : 'text-slate-700 hover:text-slate-500'">
            <span x-show="l.visible" x-html="$store.app.icons.eye"></span>
            <span x-show="!l.visible" x-html="$store.app.icons.eyeOff"></span>
          </button>

          <!-- rasters show what they currently look like; vectors their colour -->
          <template x-if="l.type === 'raster'">
            <span class="relative h-[22px] w-[30px] shrink-0 overflow-hidden border border-ink-500 bg-ink-900">
              <img x-show="thumb(l)" :src="thumb(l)" alt=""
                   class="h-full w-full object-cover" />
              <span x-show="!thumb(l)"
                    class="absolute inset-0"
                    style="background:linear-gradient(135deg,#1b1b3a,#1a7f72,#e8b451)"></span>
            </span>
          </template>
          <template x-if="l.type !== 'raster'">
            <span class="h-2.5 w-2.5 shrink-0 ring-1 ring-black/50" :style="'background:' + swatch(l)"></span>
          </template>

          <button type="button" @click="select(l.id)" class="min-w-0 flex-1 py-0.5 text-left">
            <span class="flex items-center gap-1.5">
              <span class="min-w-0 truncate text-[14px] font-medium transition-colors"
                    :class="l.id === selectedId ? 'text-slate-50' : 'text-slate-200'"
                    x-text="l.name"></span>
              <span class="shrink-0 border px-1 font-mono text-[11px] uppercase leading-[1.5] tracking-[0.1em]"
                    :class="l.type === 'raster'
                      ? 'border-gold-500/40 text-gold-400/90'
                      : 'border-ink-500 text-slate-500'"
                    x-text="l.type === 'raster' ? 'raster' : 'vector'"></span>
              <span class="shrink-0 font-mono text-[12px] leading-none" :class="health(l).cls"
                    :title="health(l).title" x-text="health(l).glyph"></span>
            </span>
            <span class="mt-0.5 block truncate font-mono text-[12px] tabular-nums text-slate-600">
              <template x-if="l.type === 'raster'">
                <span>
                  <span x-text="l.metadata.width + '×' + l.metadata.height"></span> ·
                  <span x-text="l.metadata.bandCount + ' band' + (l.metadata.bandCount === 1 ? '' : 's')"></span>
                </span>
              </template>
              <template x-if="l.type !== 'raster'">
                <span>
                  <span x-text="num(l.metadata.featureCount)"></span> ·
                  <span x-text="(l.metadata.geometryTypes || []).join('/') || 'no geometry'"></span>
                </span>
              </template>
            </span>
          </button>

          <button type="button" @click="zoomTo(l.id)" :title="'Zoom to ' + l.name"
                  class="shrink-0 p-1 text-slate-600 transition-colors hover:text-accent-300"
                  x-html="$store.app.icons.target"></button>
          <button type="button" @click="remove(l.id)" :title="'Remove ' + l.name"
                  class="shrink-0 p-1 text-slate-700 transition-colors hover:text-rose-300"
                  x-html="$store.app.icons.trash"></button>
        </div>
      </li>
    </template>
  </ul>
</section>`;
  },
};
