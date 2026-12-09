/**
 * panel-eo-explorer.js — PLACEHOLDER (Phase 3 — EO Explorer).
 *
 * The tab exists and is disabled in Phase 1. When it lands it will read layers
 * from the shared app-state registry ($store.app.layers) — never its own copy.
 */

export function template() {
  return `
<div class="flex flex-col gap-3 p-4">
  <h2 class="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">EO Explorer</h2>
  <div class="rounded-md border border-dashed border-ink-500 bg-ink-900/40 px-3 py-6 text-center">
    <p class="text-xs font-medium text-slate-400">Phase 3 — EO Explorer</p>
    <p class="mt-1 text-[11px] leading-relaxed text-slate-500">Search and load earth-observation imagery, compute spectral indices (NDVI, NDWI, NDBI) and render raster layers.</p>
  </div>
  <p class="text-[11px] text-slate-500">
    Layers in the registry: <span class="font-mono text-slate-300" x-text="$store.app.layers.length"></span>
  </p>
</div>`;
}

export function register() {}

export default { template, register, id: 'eo' };
