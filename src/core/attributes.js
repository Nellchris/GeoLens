/**
 * attributes.js — the attribute table's engine: profiling, sorting,
 * categorisation and export.
 *
 * Two things here exist because of how real data arrives. Properties loaded
 * from CSV are strings even when they hold numbers, so `profileAttributes`
 * reports a field as numeric when every value *parses* as one, and sorting
 * follows that rather than the raw JavaScript type — otherwise 100 sorts
 * before 9. And features in one collection need not share keys, so every
 * field is the union across the collection, with a null count that
 * distinguishes "absent" from "present but empty".
 */

import { bboxFromGeoJson } from './crs-utils.js';

/** Values treated as "no value" wherever a field is profiled or sorted. */
const EMPTY_VALUES = new Set([null, undefined, '']);

const isEmpty = (value) => EMPTY_VALUES.has(value)
  || (typeof value === 'number' && !Number.isFinite(value));

/** The number behind a value, or null when it is not numeric. */
export function numericValue(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Profile every attribute of a FeatureCollection.
 *
 * @returns {{featureCount:number, fieldCount:number, fields:Array<{
 *   name:string, type:string, numeric:boolean, presentCount:number,
 *   nullCount:number, uniqueCount:number, uniqueCapped:boolean,
 *   min:number|null, max:number|null, sample:*}>}}
 */
export function profileAttributes(geojson, options = {}) {
  const uniqueCap = options.uniqueCap ?? 2000;
  const features = (geojson && geojson.features) || [];

  /** @type {Map<string, any>} */
  const fields = new Map();

  for (const feature of features) {
    const properties = (feature && feature.properties) || {};
    for (const name of Object.keys(properties)) {
      if (!fields.has(name)) {
        fields.set(name, {
          name,
          types: new Set(),
          presentCount: 0,
          nullCount: 0,
          values: new Set(),
          uniqueCapped: false,
          allNumeric: true,
          min: null,
          max: null,
          sample: undefined,
        });
      }
      const field = fields.get(name);
      const value = properties[name];

      if (isEmpty(value)) {
        field.nullCount += 1;
        continue;
      }

      field.presentCount += 1;
      field.types.add(typeof value === 'object' ? 'object' : typeof value);
      if (field.sample === undefined) field.sample = value;

      const n = numericValue(value);
      if (n === null) {
        field.allNumeric = false;
      } else {
        if (field.min === null || n < field.min) field.min = n;
        if (field.max === null || n > field.max) field.max = n;
      }

      if (field.values.size < uniqueCap) field.values.add(normaliseKey(value));
      else field.uniqueCapped = true;
    }
  }

  // Keys absent from a feature count as nulls too.
  for (const field of fields.values()) {
    field.nullCount = features.length - field.presentCount;
  }

  const result = [...fields.values()].map((field) => ({
    name: field.name,
    type: describeType(field),
    numeric: field.presentCount > 0 && field.allNumeric,
    presentCount: field.presentCount,
    nullCount: field.nullCount,
    uniqueCount: field.values.size,
    uniqueCapped: field.uniqueCapped,
    min: field.min,
    max: field.max,
    sample: field.sample,
  }));

  return {
    featureCount: features.length,
    fieldCount: result.length,
    fields: result,
  };
}

function normaliseKey(value) {
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function describeType(field) {
  if (!field.presentCount) return 'empty';
  const types = [...field.types];
  if (types.length > 1) return 'mixed';
  const [type] = types;
  if (type === 'number') return 'number';
  if (type === 'boolean') return 'boolean';
  if (type === 'object') return 'object';
  // Strings that are all numbers are reported as numeric text: the distinction
  // matters when exporting, the sort behaviour does not.
  return field.allNumeric ? 'number (text)' : 'string';
}

// ── Sorting ───────────────────────────────────────────────────────────────

/**
 * Compare two attribute values. Empty values always sort last, whichever
 * direction is asked for, so blanks never push data off the first page.
 */
export function compareValues(a, b, numeric) {
  const aEmpty = isEmpty(a);
  const bEmpty = isEmpty(b);
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;

  if (numeric) {
    const na = numericValue(a);
    const nb = numericValue(b);
    if (na !== null && nb !== null) return na - nb;
    if (na !== null) return -1;
    if (nb !== null) return 1;
  }
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

/**
 * Feature indices in sorted order. Returns indices, not features, so the
 * table can keep pointing at positions in the original collection — which is
 * what the map highlight and the registry are keyed on.
 */
export function sortedIndices(features, field, direction = 'asc', numeric = false) {
  const indices = features.map((_, i) => i);
  if (!field) return indices;

  const sign = direction === 'desc' ? -1 : 1;
  const valueAt = (i) => {
    const properties = (features[i] && features[i].properties) || {};
    return properties[field];
  };

  return indices
    .map((i) => ({ i, v: valueAt(i) }))
    .sort((a, b) => {
      const order = compareValues(a.v, b.v, numeric);
      // Empty values keep their place at the end in both directions.
      if (isEmpty(a.v) !== isEmpty(b.v)) return order;
      return order * sign || a.i - b.i;
    })
    .map((entry) => entry.i);
}

// ── Categories ────────────────────────────────────────────────────────────

/**
 * Build a categorical colour assignment for one field: the most common values
 * first, each given a palette colour, the long tail folded into "other".
 */
export function buildCategories(geojson, field, palette, limit = 12) {
  const features = (geojson && geojson.features) || [];
  const counts = new Map();
  let nullCount = 0;

  for (const feature of features) {
    const value = feature && feature.properties ? feature.properties[field] : undefined;
    if (isEmpty(value)) {
      nullCount += 1;
      continue;
    }
    const key = normaliseKey(value);
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  const ordered = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const categories = ordered.slice(0, limit).map(([value, count], i) => ({
    value,
    count,
    color: palette[i % palette.length],
  }));

  return {
    categories,
    distinct: ordered.length,
    capped: ordered.length > limit,
    otherCount: ordered.slice(limit).reduce((sum, [, count]) => sum + count, 0),
    nullCount,
  };
}

// ── Geometry helpers ──────────────────────────────────────────────────────

/** A representative [lon, lat] for a feature — turf's centroid, or bbox centre. */
export function featureCentroid(feature) {
  if (!feature || !feature.geometry) return null;

  const turf = typeof window !== 'undefined' ? window.turf : null;
  if (turf && typeof turf.centroid === 'function') {
    try {
      const point = turf.centroid(feature);
      const c = point && point.geometry && point.geometry.coordinates;
      if (c && Number.isFinite(c[0]) && Number.isFinite(c[1])) return [c[0], c[1]];
    } catch {
      /* fall through to the bbox centre */
    }
  }

  const bbox = bboxFromGeoJson(feature);
  if (!bbox) return null;
  return [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2];
}

// ── Export ────────────────────────────────────────────────────────────────

const csvCell = (value) => {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/**
 * Properties as CSV, with the geometry reduced to centroid columns.
 * @param {object} geojson
 * @param {{fields?:string[], decimals?:number}} [options]
 */
export function toCsv(geojson, options = {}) {
  const features = (geojson && geojson.features) || [];
  const decimals = options.decimals ?? 6;
  const fields = options.fields && options.fields.length
    ? options.fields
    : profileAttributes(geojson).fields.map((f) => f.name);

  const header = [...fields, 'centroid_lon', 'centroid_lat', 'geometry_type'];
  const lines = [header.map(csvCell).join(',')];

  for (const feature of features) {
    const properties = (feature && feature.properties) || {};
    const centroid = featureCentroid(feature);
    const row = fields.map((name) => csvCell(properties[name]));
    row.push(centroid ? centroid[0].toFixed(decimals) : '');
    row.push(centroid ? centroid[1].toFixed(decimals) : '');
    row.push(feature && feature.geometry ? feature.geometry.type : '');
    lines.push(row.join(','));
  }

  return lines.join('\r\n');
}

/** Pretty-ish GeoJSON text — compact enough to re-upload, readable enough to diff. */
export function toGeoJsonText(geojson) {
  return JSON.stringify(geojson, null, 1);
}

/** Hand a string to the browser as a download. Browser-only. */
export function downloadText(fileName, text, mimeType = 'text/plain') {
  const blob = new Blob([text], { type: `${mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return fileName;
}

/** `cities.geojson` + 'csv' -> `cities_export.csv` */
export function exportFileName(sourceName, extension) {
  const base = String(sourceName || 'layer').replace(/\.[^.]+$/, '').replace(/\s+/g, '-');
  return `${base}_export.${extension}`;
}
