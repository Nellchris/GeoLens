/**
 * icons.js — the drawn vocabulary.
 *
 * Every mark in the interface comes from here rather than from an icon
 * library, so they share one grid (24), one stroke weight and one set of
 * corners. They are drawn for this app: the EO mark is spectral bands, the
 * analysis mark is two polygons meeting, and the integrity mark is a shield
 * with a tick rather than a generic checkmark.
 *
 * `icon(name, className)` returns an SVG string for x-html or a template
 * literal. Stroke is `currentColor`, so colour is the caller's business.
 */

const PATHS = {
  // ── panels ───────────────────────────────────────────────────────
  // a table: header rule, one column divider
  data: '<rect x="3.2" y="4.2" width="17.6" height="15.6" rx="1.2"/>'
      + '<path d="M3.2 9h17.6M10 9v10.8"/>',
  // a shield with a tick
  integrity: '<path d="M12 3.4 19.2 6v6.1c0 4-3 7.1-7.2 8.5-4.2-1.4-7.2-4.5-7.2-8.5V6Z"/>'
           + '<path d="m8.9 11.9 2.2 2.3 4.1-4.6" stroke-linecap="round" stroke-linejoin="round"/>',
  // spectral bands stacked in a frame
  eo: '<rect x="3.2" y="4.2" width="17.6" height="15.6" rx="1.2"/>'
    + '<path d="M3.2 8.4h17.6M3.2 12h17.6M3.2 15.6h10.4" stroke-linecap="round"/>',
  // two areas meeting — the intersect mark
  spatial: '<circle cx="9.4" cy="12" r="5.6"/><circle cx="14.6" cy="12" r="5.6"/>',

  // ── actions ──────────────────────────────────────────────────────
  upload: '<path d="M12 16.2V4.6m0 0L7.8 8.8M12 4.6l4.2 4.2" stroke-linecap="round" stroke-linejoin="round"/>'
        + '<path d="M4.4 14.6v3.2a1.6 1.6 0 0 0 1.6 1.6h12a1.6 1.6 0 0 0 1.6-1.6v-3.2" stroke-linecap="round"/>',
  download: '<path d="M12 4.4v11.6m0 0 4.2-4.2M12 16l-4.2-4.2" stroke-linecap="round" stroke-linejoin="round"/>'
          + '<path d="M4.4 14.6v3.2a1.6 1.6 0 0 0 1.6 1.6h12a1.6 1.6 0 0 0 1.6-1.6v-3.2" stroke-linecap="round"/>',
  trash: '<path d="M5 7h14M10 7V5h4v2m-7 0 .7 12a1 1 0 0 0 1 .9h6.6a1 1 0 0 0 1-.9L17 7" '
       + 'stroke-linecap="round" stroke-linejoin="round"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/>'
     + '<circle cx="12" cy="12" r="2.8"/>',
  eyeOff: '<path d="M4 4l16 16" stroke-linecap="round"/>'
        + '<path d="M9.9 5.8A9.7 9.7 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.6 3.3M6.6 7.8A17.4 17.4 0 0 0 2.5 12S6 18.5 12 18.5c.9 0 1.7-.1 2.5-.4"/>',
  target: '<circle cx="11" cy="11" r="6"/><path d="m15.5 15.5 4 4" stroke-linecap="round"/>'
        + '<path d="M11 8.5v5M8.5 11h5" stroke-linecap="round"/>',
  chevron: '<path d="m7 10 5 5 5-5" stroke-linecap="round" stroke-linejoin="round"/>',
  alert: '<circle cx="12" cy="12" r="8.4"/><path d="M12 7.8v4.8" stroke-linecap="round"/>'
       + '<circle cx="12" cy="16.1" r=".9" fill="currentColor" stroke="none"/>',
  check: '<circle cx="12" cy="12" r="8.4"/><path d="m8.4 12.2 2.4 2.4 4.8-5.2" stroke-linecap="round" stroke-linejoin="round"/>',
  layers: '<path d="m12 4 8 4.2-8 4.2-8-4.2Z" stroke-linejoin="round"/>'
        + '<path d="m4.6 12.4 7.4 3.9 7.4-3.9M4.6 16.1 12 20l7.4-3.9" stroke-linejoin="round"/>',
};

/** One icon, as an SVG string. */
export function icon(name, className = 'h-3.5 w-3.5', strokeWidth = 1.6) {
  const d = PATHS[name];
  if (!d) return '';
  return `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor"`
       + ` stroke-width="${strokeWidth}" aria-hidden="true">${d}</svg>`;
}

export const ICON_NAMES = Object.keys(PATHS);

/**
 * The wordmark: the name, with a lens in place of the "o".
 *
 * Weight does the work — "Geo" set heavier than "Lens" — so the mark reads as
 * one word rather than two, and the only colour in it is the aperture. It is
 * sized in `em`, so one definition serves the header, the landing and
 * anywhere else it is needed: set font-size on the caller.
 */
export function wordmark(extraClass = '') {
  return `
<span class="gl-wordmark ${extraClass}">
  <span class="gl-wordmark-a">Ge</span><svg class="gl-wordmark-o" viewBox="0 0 24 24" fill="none"
       stroke="currentColor" stroke-width="2.1" aria-hidden="true">
    <circle cx="12" cy="12" r="8.4"/>
    <circle cx="12" cy="12" r="3.1" fill="currentColor" stroke="none"/>
    <path d="M12 1.6v3M12 19.4v3M1.6 12h3M19.4 12h3" stroke-linecap="round" opacity=".55"/>
  </svg><span class="gl-wordmark-b">Lens</span>
  <span class="sr-only">GeoLens</span>
</span>`;
}
