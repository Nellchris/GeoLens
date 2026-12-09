/**
 * vector-loader.js — turn a user-selected file into a standardised layer payload.
 *
 * Supported: GeoJSON (.geojson/.json), zipped Shapefile (.zip), delimited text
 * with lat/lon columns (.csv/.tsv/.txt).
 *
 * Every loader resolves to the same shape:
 *   { geojson, metadata: { crs, bbox, featureCount, geometryTypes, ... } }
 *
 * The 25 MB cap is enforced by `validateFile()`, which the UI calls at
 * file-select time — before a single byte is parsed. `loadVectorFile()` also
 * re-checks it, so the cap holds however the loader is reached.
 */

import { detectGeoJsonCrs, bboxFromGeoJson, bboxLooksGeographic, WGS84 } from './crs-utils.js';
import { scanGeometries } from './geometry-validator.js';

/** Hard ceiling for a single upload: 25 MB. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

export const SUPPORTED_EXTENSIONS = ['.geojson', '.json', '.zip', '.csv', '.tsv', '.txt'];

/** Column names accepted for coordinates, most specific first. */
const LAT_COLUMNS = ['latitude', 'lat', 'y', 'ycoord', 'y_coord', 'lat_dd', 'latdd'];
const LON_COLUMNS = ['longitude', 'long', 'lon', 'lng', 'x', 'xcoord', 'x_coord', 'lon_dd', 'londd'];

/** An error the UI can show verbatim. `code` lets callers branch on the cause. */
export class VectorLoadError extends Error {
  constructor(code, message, hint = null) {
    super(message);
    this.name = 'VectorLoadError';
    this.code = code;
    this.hint = hint;
  }
}

/** 1.4 MB / 920 KB / 512 B */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** Lower-cased extension including the dot, or '' when there is none. */
export function extensionOf(filename = '') {
  const name = String(filename).toLowerCase();
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot);
}

/**
 * Format from the file extension.
 * @returns {'geojson'|'shapefile'|'csv'|null}
 */
export function detectFormat(filename) {
  switch (extensionOf(filename)) {
    case '.geojson':
    case '.json':
      return 'geojson';
    case '.zip':
      return 'shapefile';
    case '.csv':
    case '.tsv':
    case '.txt':
      return 'csv';
    default:
      return null;
  }
}

export const FORMAT_LABELS = {
  geojson: 'GeoJSON',
  shapefile: 'Shapefile (zipped)',
  csv: 'Delimited text (CSV/TSV)',
};

/**
 * Gate a file before any parsing happens: size cap first, then format.
 * Throws VectorLoadError; returns { format, size, name } when acceptable.
 */
export function validateFile(file) {
  if (!file) {
    throw new VectorLoadError('NO_FILE', 'No file was provided.');
  }

  // Size is checked first and foremost — a 300 MB GeoJSON must never be read.
  if (file.size > MAX_FILE_BYTES) {
    throw new VectorLoadError(
      'FILE_TOO_LARGE',
      `"${file.name}" is ${formatBytes(file.size)} — over the ${formatBytes(MAX_FILE_BYTES)} limit.`,
      'Nothing was read. Clip or simplify the dataset, or split it into smaller files.',
    );
  }

  if (file.size === 0) {
    throw new VectorLoadError('EMPTY_FILE', `"${file.name}" is empty (0 bytes).`);
  }

  const format = detectFormat(file.name);
  if (!format) {
    const ext = extensionOf(file.name) || '(none)';
    throw new VectorLoadError(
      'UNSUPPORTED_FORMAT',
      `Unrecognised format ${ext} for "${file.name}".`,
      `Supported this phase: ${SUPPORTED_EXTENSIONS.join(', ')}. A bare .shp needs zipping with its .dbf/.shx/.prj.`,
    );
  }

  return { format, size: file.size, name: file.name };
}

/**
 * Parse a vector file into GeoJSON plus metadata.
 * @param {File} file
 * @param {{onStage?: (stage: string) => void}} [options]
 * @returns {Promise<{geojson:object, metadata:object}>}
 */
export async function loadVectorFile(file, options = {}) {
  const onStage = options.onStage || (() => {});
  const { format } = validateFile(file);

  onStage(`Reading ${file.name}…`);
  let result;
  switch (format) {
    case 'geojson':   result = await parseGeoJsonFile(file, onStage); break;
    case 'shapefile': result = await parseShapefileZip(file, onStage); break;
    case 'csv':       result = await parseDelimitedFile(file, onStage); break;
    default:
      throw new VectorLoadError('UNSUPPORTED_FORMAT', `No loader for ${format}.`);
  }

  const { geojson, crs, warnings = [], extra = {} } = result;

  onStage('Indexing geometry…');
  const scan = scanGeometries(geojson);
  if (scan.featureCount === 0) {
    throw new VectorLoadError(
      'NO_FEATURES',
      `"${file.name}" parsed cleanly but contains no features.`,
    );
  }

  const bbox = bboxFromGeoJson(geojson);
  const allWarnings = [...warnings];

  if (scan.nullGeometries) {
    allWarnings.push(`${scan.nullGeometries} feature(s) have no geometry and will not be drawn.`);
  }
  if (scan.emptyGeometries) {
    allWarnings.push(`${scan.emptyGeometries} geometry/ies have no coordinates.`);
  }
  if (scan.invalidTypes.length) {
    allWarnings.push(`Unknown geometry type(s): ${scan.invalidTypes.join(', ')}.`);
  }
  if (!bbox) {
    allWarnings.push('No usable coordinates found — nothing to draw on the map.');
  } else if (!bboxLooksGeographic(bbox)) {
    allWarnings.push(
      'Coordinates fall outside lon/lat ranges — the data looks projected, so it may not land where you expect.',
    );
  }

  const metadata = {
    crs,
    bbox,
    featureCount: scan.featureCount,
    geometryTypes: scan.geometryTypes,
    // context the Data Explorer shows; later phases read these too
    format,
    formatLabel: FORMAT_LABELS[format] || format,
    fileName: file.name,
    fileSize: file.size,
    positions: scan.positions,
    nullGeometries: scan.nullGeometries,
    propertyKeys: collectPropertyKeys(geojson),
    warnings: allWarnings,
    loadedAt: new Date().toISOString(),
    ...extra,
  };

  return { geojson, metadata };
}

// ── GeoJSON ───────────────────────────────────────────────────────────────

async function parseGeoJsonFile(file, onStage) {
  let text;
  try {
    text = await file.text();
  } catch (err) {
    throw new VectorLoadError('READ_FAILED', `Could not read "${file.name}": ${err.message}`);
  }

  onStage('Parsing JSON…');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new VectorLoadError(
      'INVALID_JSON',
      `"${file.name}" is not valid JSON: ${err.message}`,
      'Check for a truncated download, a trailing comma, or NaN values.',
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !parsed.type) {
    throw new VectorLoadError(
      'NOT_GEOJSON',
      `"${file.name}" is JSON but not GeoJSON — no "type" member found.`,
      'Expected a FeatureCollection, Feature, or bare geometry.',
    );
  }

  const warnings = [];
  let geojson;

  if (parsed.type === 'FeatureCollection') {
    if (!Array.isArray(parsed.features)) {
      throw new VectorLoadError(
        'NOT_GEOJSON',
        `"${file.name}" is a FeatureCollection with no "features" array.`,
      );
    }
    geojson = parsed;
  } else if (parsed.type === 'Feature') {
    geojson = { type: 'FeatureCollection', features: [parsed] };
    warnings.push('Single Feature wrapped into a FeatureCollection.');
  } else if (parsed.type === 'GeometryCollection' || parsed.coordinates) {
    geojson = {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: {}, geometry: parsed }],
    };
    warnings.push(`Bare ${parsed.type} geometry wrapped into a FeatureCollection.`);
  } else {
    throw new VectorLoadError(
      'NOT_GEOJSON',
      `Unsupported GeoJSON type "${parsed.type}" in "${file.name}".`,
    );
  }

  const crsInfo = detectGeoJsonCrs(parsed);
  if (crsInfo.note && !crsInfo.assumed) warnings.push(crsInfo.note);

  return {
    geojson,
    crs: crsInfo.code,
    warnings,
    extra: { crsAssumed: crsInfo.assumed, crsNote: crsInfo.note },
  };
}

// ── Shapefile ─────────────────────────────────────────────────────────────

async function parseShapefileZip(file, onStage) {
  if (typeof window === 'undefined' || typeof window.shp !== 'function') {
    throw new VectorLoadError('LIB_MISSING', 'The shapefile parser (shpjs) failed to load.');
  }

  let buffer;
  try {
    buffer = await file.arrayBuffer();
  } catch (err) {
    throw new VectorLoadError('READ_FAILED', `Could not read "${file.name}": ${err.message}`);
  }

  onStage('Unzipping and parsing shapefile…');
  let parsed;
  try {
    parsed = await window.shp(buffer);
  } catch (err) {
    throw new VectorLoadError(
      'SHAPEFILE_PARSE',
      `Could not parse "${file.name}" as a shapefile: ${err && err.message ? err.message : err}`,
      'The .zip must contain at least a .shp and .shx (plus .dbf for attributes and .prj for the CRS).',
    );
  }

  const warnings = [];
  const collections = Array.isArray(parsed) ? parsed : [parsed];
  const sourceLayers = collections.map((c, i) => (c && c.fileName) || `layer ${i + 1}`);

  const features = [];
  for (const collection of collections) {
    if (!collection || collection.type !== 'FeatureCollection') continue;
    for (const f of collection.features || []) features.push(f);
  }

  if (collections.length > 1) {
    warnings.push(`The archive held ${collections.length} shapefiles (${sourceLayers.join(', ')}) — merged into one layer.`);
  }

  // shpjs reprojects to WGS 84 when a .prj is present; without one the
  // coordinates come through untouched.
  return {
    geojson: { type: 'FeatureCollection', features },
    crs: WGS84,
    warnings,
    extra: { sourceLayers, crsAssumed: true, crsNote: 'shpjs reprojects to WGS 84 when a .prj is present.' },
  };
}

// ── CSV / delimited text ──────────────────────────────────────────────────

function findColumn(headers, candidates) {
  const normalised = headers.map((h) => ({ raw: h, key: String(h || '').trim().toLowerCase() }));
  for (const candidate of candidates) {
    const hit = normalised.find((h) => h.key === candidate);
    if (hit) return hit.raw;
  }
  return null;
}

async function parseDelimitedFile(file, onStage) {
  if (typeof window === 'undefined' || !window.Papa) {
    throw new VectorLoadError('LIB_MISSING', 'The CSV parser (PapaParse) failed to load.');
  }

  let text;
  try {
    text = await file.text();
  } catch (err) {
    throw new VectorLoadError('READ_FAILED', `Could not read "${file.name}": ${err.message}`);
  }

  onStage('Parsing delimited text…');
  const parsed = window.Papa.parse(text, {
    header: true,
    skipEmptyLines: 'greedy',
    dynamicTyping: false,
    transformHeader: (h) => String(h || '').trim(),
  });

  const headers = parsed.meta && parsed.meta.fields ? parsed.meta.fields : [];
  if (!headers.length) {
    throw new VectorLoadError(
      'CSV_PARSE',
      `"${file.name}" has no header row to read column names from.`,
      'The first row must name the columns, including latitude and longitude.',
    );
  }

  const latColumn = findColumn(headers, LAT_COLUMNS);
  const lonColumn = findColumn(headers, LON_COLUMNS);
  if (!latColumn || !lonColumn) {
    throw new VectorLoadError(
      'CSV_NO_LATLON',
      `"${file.name}" has no latitude/longitude columns.`,
      `Found: ${headers.slice(0, 12).join(', ')}${headers.length > 12 ? '…' : ''}. `
      + 'Expected lat/lon, latitude/longitude, or x/y.',
    );
  }

  const warnings = [];
  const fatalErrors = (parsed.errors || []).filter((e) => e.type === 'Delimiter' || e.code === 'UndetectableDelimiter');
  if (fatalErrors.length) {
    throw new VectorLoadError(
      'CSV_PARSE',
      `Could not work out the delimiter in "${file.name}".`,
      fatalErrors[0].message,
    );
  }
  if ((parsed.errors || []).length) {
    warnings.push(`${parsed.errors.length} row(s) raised parser warnings (e.g. ${parsed.errors[0].message}).`);
  }

  const propertyColumns = headers.filter((h) => h !== latColumn && h !== lonColumn);
  const features = [];
  let missing = 0;
  let nonNumeric = 0;
  let outOfRange = 0;

  for (const row of parsed.data || []) {
    const latRaw = String(row[latColumn] ?? '').trim();
    const lonRaw = String(row[lonColumn] ?? '').trim();

    // Number('') is 0, which would silently drop blank rows at null island.
    if (latRaw === '' || lonRaw === '') {
      missing += 1;
      continue;
    }

    const lat = Number(latRaw);
    const lon = Number(lonRaw);

    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      nonNumeric += 1;
      continue;
    }
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      outOfRange += 1;
      continue;
    }

    const properties = {};
    for (const key of propertyColumns) properties[key] = row[key];
    properties[latColumn] = lat;
    properties[lonColumn] = lon;

    features.push({
      type: 'Feature',
      properties,
      geometry: { type: 'Point', coordinates: [lon, lat] },
    });
  }

  const skipped = missing + nonNumeric + outOfRange;

  if (!features.length) {
    throw new VectorLoadError(
      'CSV_NO_VALID_ROWS',
      `No usable coordinates in "${file.name}" — all ${skipped} row(s) had blank, non-numeric or out-of-range values.`,
      `Read "${latColumn}" as latitude and "${lonColumn}" as longitude.`,
    );
  }
  if (skipped) {
    warnings.push(
      `${skipped} row(s) skipped: ${missing} blank, ${nonNumeric} non-numeric, ${outOfRange} outside lat/lon range.`,
    );
  }

  return {
    geojson: { type: 'FeatureCollection', features },
    crs: WGS84,
    warnings,
    extra: {
      latColumn,
      lonColumn,
      rowCount: (parsed.data || []).length,
      skippedRows: skipped,
      skippedBlank: missing,
      skippedNonNumeric: nonNumeric,
      skippedOutOfRange: outOfRange,
      delimiter: parsed.meta && parsed.meta.delimiter,
      crsAssumed: true,
      crsNote: 'Lat/lon columns are read as WGS 84 degrees.',
    },
  };
}

// ── shared ────────────────────────────────────────────────────────────────

/** Up to 50 distinct property keys across the first 500 features. */
function collectPropertyKeys(geojson) {
  const keys = new Set();
  const features = (geojson && geojson.features) || [];
  const limit = Math.min(features.length, 500);
  for (let i = 0; i < limit && keys.size < 50; i += 1) {
    const props = features[i] && features[i].properties;
    if (props) for (const k of Object.keys(props)) keys.add(k);
  }
  return [...keys];
}
