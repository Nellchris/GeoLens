/**
 * raster-loader.js — turn a user-selected GeoTIFF into a standardised layer
 * payload, the raster counterpart of vector-loader.js.
 *
 * Resolves to:
 *   { raster, metadata: { width, height, bandCount, crs, bbox, bands, ... } }
 *
 * `raster.bands` holds one typed array per band. Those arrays are megabytes
 * each and must never reach Alpine's reactive proxy — they travel through the
 * registry's raw-data map, the same route the vector GeoJSON takes.
 *
 * Two limits, deliberately different in kind:
 *   - 50 MB of file, enforced by `validateRasterFile()` at file-select time,
 *     before a byte is read. Over it, the file is refused.
 *   - ~4000x4000 pixels, a soft limit. Over it the raster still loads, but it
 *     is read downsampled (geotiff.js resamples on read, so the full-size
 *     arrays are never allocated) and the UI says so. A canvas composite of
 *     16 megapixels is already 64 MB of RGBA; past that the browser, not the
 *     code, is the constraint.
 */

import { WGS84, ensureProjection, reprojectPosition } from './crs-utils.js';

/** Hard ceiling for a single raster upload: 50 MB. */
export const MAX_RASTER_BYTES = 50 * 1024 * 1024;

/** Above this many pixels the raster is read downsampled, with a warning. */
export const SOFT_PIXEL_LIMIT = 4000 * 4000;

/** Longest edge of a downsampled read. */
export const PREVIEW_MAX_EDGE = 4000;

export const RASTER_EXTENSIONS = ['.tif', '.tiff', '.geotiff'];

/** Values per band fed to the statistics pass; the rest are skipped. */
const STATS_SAMPLE_TARGET = 50000;

export class RasterLoadError extends Error {
  constructor(code, message, hint = null) {
    super(message);
    this.name = 'RasterLoadError';
    this.code = code;
    this.hint = hint;
  }
}

export function isRasterFile(name = '') {
  const lower = String(name).toLowerCase();
  return RASTER_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Size and extension check, run before the file is read.
 * Throws RasterLoadError; returns a small descriptor when the file passes.
 */
export function validateRasterFile(file) {
  if (!file) throw new RasterLoadError('NO_FILE', 'No file was provided.');

  if (file.size > MAX_RASTER_BYTES) {
    throw new RasterLoadError(
      'FILE_TOO_LARGE',
      `"${file.name}" is ${formatBytes(file.size)} — over the ${formatBytes(MAX_RASTER_BYTES)} raster limit.`,
      'Nothing was read. Clip to your area of interest or downsample before uploading.',
    );
  }

  if (file.size === 0) {
    throw new RasterLoadError('EMPTY_FILE', `"${file.name}" is empty (0 bytes).`);
  }

  if (!isRasterFile(file.name)) {
    throw new RasterLoadError(
      'UNSUPPORTED_FORMAT',
      `"${file.name}" is not a GeoTIFF.`,
      `Raster formats this phase: ${RASTER_EXTENSIONS.join(', ')}.`,
    );
  }

  return { format: 'geotiff', size: file.size, name: file.name };
}

// ── CRS ───────────────────────────────────────────────────────────────────

/**
 * GeoTIFF stores its CRS in geo keys rather than a WKT string: a projected
 * file carries ProjectedCSTypeGeoKey, a geographic one GeographicTypeGeoKey.
 * Either is an EPSG code; anything else we report as unknown rather than
 * guess, because guessing puts the image in the wrong hemisphere.
 */
export function crsFromGeoKeys(geoKeys = {}) {
  const projected = geoKeys.ProjectedCSTypeGeoKey;
  if (projected && projected !== 32767) {
    return { code: `EPSG:${projected}`, kind: 'projected', confidence: 1 };
  }
  const geographic = geoKeys.GeographicTypeGeoKey;
  if (geographic && geographic !== 32767) {
    return { code: `EPSG:${geographic}`, kind: 'geographic', confidence: 1 };
  }
  return { code: null, kind: 'unknown', confidence: 0 };
}

function looksGeographic(bbox) {
  if (!bbox) return false;
  const [minX, minY, maxX, maxY] = bbox;
  return minX >= -180.5 && maxX <= 180.5 && minY >= -90.5 && maxY <= 90.5;
}

/**
 * The map needs lon/lat corners. A projected raster's pixel grid is not
 * axis-aligned in WGS 84, so reprojecting the corner box is an approximation —
 * good at small extents, visibly wrong across a UTM zone. We do it, and say so
 * in the warnings rather than pretending the placement is exact.
 */
export function bboxToWgs84(bbox, crsCode) {
  if (!bbox) return { bbox: null, approximate: false, note: null };
  if (!crsCode || crsCode === WGS84) {
    return { bbox: bbox.slice(), approximate: false, note: null };
  }
  if (!ensureProjection(crsCode)) {
    return {
      bbox: looksGeographic(bbox) ? bbox.slice() : null,
      approximate: false,
      note: `No projection definition for ${crsCode} — the raster cannot be placed reliably.`,
    };
  }
  try {
    const [minX, minY, maxX, maxY] = bbox;
    const corners = [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]]
      .map((p) => reprojectPosition(p, crsCode, WGS84));
    const lons = corners.map((p) => p[0]);
    const lats = corners.map((p) => p[1]);
    return {
      bbox: [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)],
      approximate: true,
      note: `Placed by reprojecting its corners from ${crsCode}; at this extent the fit is approximate.`,
    };
  } catch (err) {
    return { bbox: null, approximate: false, note: `Could not reproject from ${crsCode}: ${err.message}` };
  }
}

// ── Band statistics ───────────────────────────────────────────────────────

/**
 * Min, max, mean and the 2nd/98th percentiles from a strided sample.
 *
 * The percentiles are what auto-stretch uses. A full-raster pass would be
 * exact but pointless: display scaling only needs the shape of the
 * distribution, and every Nth pixel describes that just as well for a
 * fraction of the work.
 */
export function bandStatistics(values, options = {}) {
  const nodata = options.nodata;
  const hasNodata = nodata !== null && nodata !== undefined && Number.isFinite(nodata);
  const total = values.length;
  const stride = Math.max(1, Math.floor(total / (options.sampleTarget || STATS_SAMPLE_TARGET)));

  const sample = [];
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let counted = 0;
  let nodataSeen = 0;

  for (let i = 0; i < total; i += stride) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (hasNodata && v === nodata) { nodataSeen += 1; continue; }
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
    counted += 1;
    sample.push(v);
  }

  if (!counted) {
    return { min: 0, max: 0, mean: 0, p2: 0, p98: 0, sampled: 0, stride, allNodata: true };
  }

  sample.sort((a, b) => a - b);
  const at = (q) => sample[Math.min(sample.length - 1, Math.max(0, Math.round(q * (sample.length - 1))))];

  return {
    min,
    max,
    mean: sum / counted,
    p2: at(0.02),
    p98: at(0.98),
    sampled: counted,
    nodataSampled: nodataSeen,
    stride,
    allNodata: false,
  };
}

// ── Load ──────────────────────────────────────────────────────────────────

/**
 * Parse a GeoTIFF into band arrays plus metadata.
 * @param {File} file
 * @param {{onStage?: (stage: string) => void}} [options]
 */
export async function loadRasterFile(file, options = {}) {
  const onStage = options.onStage || (() => {});
  validateRasterFile(file);

  const GeoTIFF = typeof window !== 'undefined' ? window.GeoTIFF : null;
  if (!GeoTIFF || typeof GeoTIFF.fromArrayBuffer !== 'function') {
    throw new RasterLoadError(
      'LIBRARY_MISSING',
      'The GeoTIFF reader did not load.',
      'geotiff.js is served from a CDN — check the network tab and reload.',
    );
  }

  onStage(`Reading ${file.name}…`);
  let buffer;
  try {
    buffer = await file.arrayBuffer();
  } catch (err) {
    throw new RasterLoadError('READ_FAILED', `Could not read "${file.name}": ${err.message}`);
  }

  onStage('Opening GeoTIFF…');
  let image;
  try {
    const tiff = await GeoTIFF.fromArrayBuffer(buffer);
    image = await tiff.getImage();
  } catch (err) {
    throw new RasterLoadError(
      'PARSE_FAILED',
      `"${file.name}" could not be read as a GeoTIFF: ${err.message}`,
      'A plain TIFF without geo tags will not place on the map. Check the file opens in QGIS or gdalinfo.',
    );
  }

  const width = image.getWidth();
  const height = image.getHeight();
  const bandCount = image.getSamplesPerPixel();
  if (!width || !height || !bandCount) {
    throw new RasterLoadError('EMPTY_RASTER', `"${file.name}" reports no pixels (${width}×${height}, ${bandCount} band(s)).`);
  }

  const warnings = [];
  const totalPixels = width * height;

  // Soft limit: load anyway, but read it downsampled.
  let readWidth = width;
  let readHeight = height;
  let downsampled = false;
  if (totalPixels > SOFT_PIXEL_LIMIT) {
    const scale = PREVIEW_MAX_EDGE / Math.max(width, height);
    readWidth = Math.max(1, Math.round(width * scale));
    readHeight = Math.max(1, Math.round(height * scale));
    downsampled = true;
    warnings.push(
      `${width.toLocaleString()}×${height.toLocaleString()} px (${(totalPixels / 1e6).toFixed(1)} megapixels, ` +
      `~${formatBytes(totalPixels * 4)} as RGBA) is past the ${PREVIEW_MAX_EDGE}×${PREVIEW_MAX_EDGE} the canvas renderer handles well.`,
    );
    warnings.push(
      `Showing a ${readWidth}×${readHeight} preview. Statistics come from the preview, not the full raster — ` +
      'pre-clip or downsample the file for exact values.',
    );
  }

  onStage(`Reading ${bandCount} band(s)…`);
  let rasters;
  try {
    rasters = await image.readRasters(downsampled ? { width: readWidth, height: readHeight } : {});
  } catch (err) {
    throw new RasterLoadError('READ_FAILED', `Could not read pixel data from "${file.name}": ${err.message}`);
  }

  const bandArrays = Array.from({ length: bandCount }, (_, i) => rasters[i]).filter(Boolean);
  if (!bandArrays.length) {
    throw new RasterLoadError('EMPTY_RASTER', `"${file.name}" has no readable band data.`);
  }

  // ── georeferencing ──
  const geoKeys = (typeof image.getGeoKeys === 'function' ? image.getGeoKeys() : null) || {};
  const crsInfo = crsFromGeoKeys(geoKeys);
  let nativeBbox = null;
  try {
    nativeBbox = image.getBoundingBox();
  } catch (err) {
    nativeBbox = null;
  }

  let resolution = null;
  try {
    resolution = image.getResolution();
  } catch (err) {
    resolution = null;
  }

  if (!nativeBbox) {
    warnings.push('No geotransform found — the file carries pixels but no position, so it cannot be placed on the map.');
  }

  let crs = crsInfo.code;
  if (!crs && nativeBbox) {
    if (looksGeographic(nativeBbox)) {
      crs = WGS84;
      warnings.push('No CRS geo key; the extent is within lon/lat bounds, so it is being treated as WGS 84.');
    } else {
      warnings.push('No CRS geo key and the extent is outside lon/lat bounds — the raster cannot be placed reliably.');
    }
  }

  const placement = bboxToWgs84(nativeBbox, crs);
  if (placement.note) warnings.push(placement.note);
  if (!placement.bbox && nativeBbox) {
    warnings.push('The raster loaded, but without usable lon/lat corners it will not be drawn.');
  }

  // ── nodata ──
  let nodata = null;
  if (typeof image.getGDALNoData === 'function') {
    const raw = image.getGDALNoData();
    if (raw !== null && raw !== undefined && Number.isFinite(Number(raw))) nodata = Number(raw);
  }

  onStage('Computing band statistics…');
  const bands = bandArrays.map((values, index) => {
    const stats = bandStatistics(values, { nodata });
    if (stats.allNodata) {
      warnings.push(`Band ${index + 1} is entirely nodata — it will render blank.`);
    }
    return {
      index,
      label: `Band ${index + 1}`,
      min: stats.min,
      max: stats.max,
      mean: stats.mean,
      p2: stats.p2,
      p98: stats.p98,
      sampled: stats.sampled,
      stride: stats.stride,
      nodata,
      allNodata: stats.allNodata,
    };
  });

  const fd = (typeof image.getFileDirectory === 'function' ? image.getFileDirectory() : null) || {};
  const bits = Array.isArray(fd.BitsPerSample) ? fd.BitsPerSample[0] : fd.BitsPerSample;
  const sampleFormat = Array.isArray(fd.SampleFormat) ? fd.SampleFormat[0] : fd.SampleFormat;
  const dataType = describeDataType(bits, sampleFormat, bandArrays[0]);

  const raster = {
    width: readWidth,
    height: readHeight,
    bandCount: bandArrays.length,
    bands: bandArrays,
    nodata,
    bbox: placement.bbox,
    nativeBbox,
  };

  const metadata = {
    type: 'raster',
    width: readWidth,
    height: readHeight,
    sourceWidth: width,
    sourceHeight: height,
    downsampled,
    bandCount: bandArrays.length,
    crs: crs || 'UNRESOLVED',
    crsKind: crsInfo.kind,
    bbox: placement.bbox,
    nativeBbox,
    bboxApproximate: placement.approximate,
    pixelSize: resolution ? [Math.abs(resolution[0]), Math.abs(resolution[1])] : null,
    pixelUnits: crsInfo.kind === 'geographic' || crs === WGS84 ? 'deg' : 'm',
    nodata,
    dataType,
    bands,
    format: 'geotiff',
    formatLabel: 'GeoTIFF',
    fileName: file.name,
    fileSize: file.size,
    warnings,
    loadedAt: new Date().toISOString(),
  };

  return { raster, metadata };
}

function describeDataType(bits, sampleFormat, array) {
  if (array) {
    const ctor = array.constructor ? array.constructor.name : '';
    const map = {
      Uint8Array: 'uint8', Int8Array: 'int8',
      Uint16Array: 'uint16', Int16Array: 'int16',
      Uint32Array: 'uint32', Int32Array: 'int32',
      Float32Array: 'float32', Float64Array: 'float64',
    };
    if (map[ctor]) return map[ctor];
  }
  if (!bits) return 'unknown';
  if (sampleFormat === 3) return `float${bits}`;
  if (sampleFormat === 2) return `int${bits}`;
  return `uint${bits}`;
}

/**
 * The render options a freshly loaded raster starts with.
 *
 * The stretch starts at each band's full range, which is the honest default:
 * every pixel value is on screen and nothing has been clipped away. It is also
 * often a flat, washed-out picture, because a handful of outliers can own most
 * of the range — which is exactly what the panel's auto-stretch is for.
 */
export function defaultRenderOptions(metadata) {
  const count = metadata.bandCount || 1;
  const stretch = metadata.bands.map((b) => ({ min: b.min, max: b.max }));
  if (count >= 3) {
    return {
      mode: 'rgb',
      band: 0,
      bands: [2, 1, 0],   // common ordering for band-1-is-blue stacks
      ramp: 'gray',
      opacity: 1,
      stretch,
      stretchSource: 'minmax',
    };
  }
  return {
    mode: 'single', band: 0, bands: [0, 0, 0], ramp: 'gray', opacity: 1,
    stretch, stretchSource: 'minmax',
  };
}
