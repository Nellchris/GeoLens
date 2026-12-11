/**
 * parts.js — markup every panel shares, so that four panels cannot drift into
 * four dialects of the same thing.
 */

import { icon } from './icons.js';

/**
 * What a panel shows when it has nothing to work on: what the panel is for,
 * and what it needs before it can do it. Never a bare "no data".
 *
 * @param {object} options
 * @param {string} options.icon   a mark from icons.js
 * @param {string} options.title  what this panel does, in a few words
 * @param {string} options.needs  what to do next, in plain language
 * @param {string} [options.hint] an optional second line, dimmer
 */
export function panelEmpty({ icon: iconName, title, needs, hint = '' }) {
  return `
  <div class="px-4 py-5">
    <div class="gl-card gl-ticks px-4 py-8 text-center">
      <span class="inline-flex text-accent-500/60">${icon(iconName, 'h-6 w-6', 1.3)}</span>
      <p class="mt-3 text-[14px] font-medium text-slate-300">${title}</p>
      <p class="mx-auto mt-1.5 max-w-[17rem] gl-caption">${needs}</p>
      ${hint ? `<p class="mx-auto mt-2 max-w-[17rem] font-mono text-[12px] uppercase tracking-[0.08em] text-slate-700">${hint}</p>` : ''}
    </div>
  </div>`;
}
