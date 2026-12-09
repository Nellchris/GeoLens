/**
 * spectral-indices.js — PLACEHOLDER (Phase 3: EO Explorer).
 *
 * Will hold band-maths definitions (NDVI, NDWI, NDBI, EVI, SAVI…) as pure
 * functions over typed arrays, plus the band-role mapping per sensor
 * (Sentinel-2, Landsat 8/9) so an index can be computed from a raster layer
 * without hard-coding band numbers at the call site.
 *
 * Nothing here is called in Phase 1.
 */

export const INDEX_DEFINITIONS = {
  ndvi: { label: 'NDVI', bands: ['nir', 'red'],   formula: '(nir - red) / (nir + red)' },
  ndwi: { label: 'NDWI', bands: ['green', 'nir'], formula: '(green - nir) / (green + nir)' },
  ndbi: { label: 'NDBI', bands: ['swir', 'nir'],  formula: '(swir - nir) / (swir + nir)' },
};

/** @returns {never} */
export function computeIndex() {
  throw new Error('spectral-indices: not implemented until Phase 3 (EO Explorer).');
}
