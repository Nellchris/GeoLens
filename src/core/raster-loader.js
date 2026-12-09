/**
 * raster-loader.js — PLACEHOLDER (Phase 3: EO Explorer).
 *
 * Will load COG / GeoTIFF sources (geotiff.js) and hand the app-state registry
 * a layer of type 'raster' with the same metadata contract as the vector
 * loader: { crs, bbox, bandCount, resolution, noData }.
 *
 * Nothing here is called in Phase 1. The 25 MB upload cap in vector-loader.js
 * is shared policy and will apply to local raster uploads too; remote COGs are
 * range-requested instead of uploaded, so the cap will not apply to them.
 */

export const RASTER_EXTENSIONS = ['.tif', '.tiff'];

/** @returns {Promise<never>} */
export async function loadRasterFile() {
  throw new Error('raster-loader: not implemented until Phase 3 (EO Explorer).');
}
