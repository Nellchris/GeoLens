/**
 * spatial-ops.js — PLACEHOLDER (Phase 4: Spatial Analysis).
 *
 * Will wrap Turf.js operations (buffer, dissolve, intersect, difference,
 * clip, centroid, voronoi, nearest-neighbour, zonal stats) behind a uniform
 * signature that takes layer ids from the app-state registry and returns a new
 * derived layer payload — so results flow back into the same registry rather
 * than a side channel.
 *
 * Nothing here is called in Phase 1. Turf is already loaded in index.html.
 */

export const OPERATIONS = ['buffer', 'dissolve', 'intersect', 'difference', 'clip', 'centroid'];

/** @returns {never} */
export function runOperation() {
  throw new Error('spatial-ops: not implemented until Phase 4 (Spatial Analysis).');
}
