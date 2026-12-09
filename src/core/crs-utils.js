/**
 * crs-utils.js — coordinate reference system helpers.
 *
 * Phase 1 uses the CRS *detection* and bbox helpers; reprojection is wired up
 * (proj4) but nothing calls it yet — later phases (integrity, spatial ops) will.
 */

export const WGS84 = 'EPSG:4326';

/** GeoJSON (RFC 7946) is defined in WGS84 lon/lat; anything else is legacy. */
const CRS84_URNS = [
  'urn:ogc:def:crs:ogc:1.3:crs84',
  'urn:ogc:def:crs:ogc::crs84',
  'urn:ogc:def:crs:epsg::4326',
  'epsg:4326',
  'crs84',
  'wgs84',
];

/**
 * Normalise a CRS identifier to an `EPSG:nnnn` string where possible.
 * @returns {string|null}
 */
export function normalizeCrsName(input) {
  if (!input) return null;
  const raw = String(input).trim();
  const lower = raw.toLowerCase();
  if (CRS84_URNS.includes(lower)) return WGS84;

  const urn = lower.match(/urn:ogc:def:crs:epsg:[^:]*:(\d+)/);
  if (urn) return `EPSG:${urn[1]}`;

  const epsg = lower.match(/^epsg[:\/]{1,2}(\d+)$/);
  if (epsg) return `EPSG:${epsg[1]}`;

  const bare = lower.match(/(?:^|[^\d])(\d{4,6})$/);
  if (bare && lower.includes('epsg')) return `EPSG:${bare[1]}`;

  return raw;
}

/**
 * Work out the CRS of a parsed GeoJSON object.
 * @returns {{code:string, assumed:boolean, note:string|null}}
 */
export function detectGeoJsonCrs(geojson) {
  const member = geojson && geojson.crs;
  const name = member && member.properties && (member.properties.name || member.properties.href);
  const code = normalizeCrsName(name);

  if (!code) {
    return { code: WGS84, assumed: true, note: 'No CRS member — RFC 7946 assumes WGS 84 lon/lat.' };
  }
  if (code === WGS84) {
    return { code: WGS84, assumed: false, note: null };
  }
  return {
    code,
    assumed: false,
    note: `Declares a legacy CRS member (${code}). Coordinates are used as-is; reprojection arrives in a later phase.`,
  };
}

/** Walk every position in a geometry, calling fn([x, y, ...]). */
export function eachPosition(geometry, fn) {
  if (!geometry) return;
  if (geometry.type === 'GeometryCollection') {
    const geoms = geometry.geometries || [];
    for (const g of geoms) eachPosition(g, fn);
    return;
  }
  const walk = (coords) => {
    if (!Array.isArray(coords) || coords.length === 0) return;
    if (typeof coords[0] === 'number') {
      fn(coords);
      return;
    }
    for (const c of coords) walk(c);
  };
  walk(geometry.coordinates);
}

/**
 * Bounding box of a GeoJSON object: [minX, minY, maxX, maxY], or null when
 * there are no usable coordinates.
 */
export function bboxFromGeoJson(geojson) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let seen = 0;

  const visit = (geometry) => eachPosition(geometry, ([x, y]) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    seen += 1;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  });

  if (!geojson) return null;
  if (geojson.type === 'FeatureCollection') {
    for (const f of geojson.features || []) visit(f && f.geometry);
  } else if (geojson.type === 'Feature') {
    visit(geojson.geometry);
  } else {
    visit(geojson);
  }

  return seen ? [minX, minY, maxX, maxY] : null;
}

/** Does a bbox sit inside valid lon/lat ranges? False suggests projected data. */
export function bboxLooksGeographic(bbox) {
  if (!bbox) return true;
  const [minX, minY, maxX, maxY] = bbox;
  return minX >= -180.5 && maxX <= 180.5 && minY >= -90.5 && maxY <= 90.5;
}

/** Human-readable bbox, 4 dp. */
export function formatBbox(bbox) {
  if (!bbox) return '—';
  return bbox.map((v) => (Math.abs(v) >= 1000 ? v.toFixed(1) : v.toFixed(4))).join(', ');
}

// ── Reprojection (wired, unused in Phase 1) ──────────────────────────────

function requireProj4() {
  if (typeof window === 'undefined' || !window.proj4) {
    throw new Error('proj4 is not loaded');
  }
  return window.proj4;
}

/** Reproject a single [x, y] position between two CRS definitions. */
export function reprojectPosition(position, from, to = WGS84) {
  const proj4 = requireProj4();
  const [x, y] = proj4(from, to, [position[0], position[1]]);
  return position.length > 2 ? [x, y, ...position.slice(2)] : [x, y];
}

/** Reproject every position of a GeoJSON object in place. */
export function reprojectGeoJsonInPlace(geojson, from, to = WGS84) {
  if (normalizeCrsName(from) === normalizeCrsName(to)) return geojson;
  const proj4 = requireProj4();
  const transform = proj4(from, to);
  const visit = (geometry) => eachPosition(geometry, (pos) => {
    const [x, y] = transform.forward([pos[0], pos[1]]);
    pos[0] = x;
    pos[1] = y;
  });

  if (geojson && geojson.type === 'FeatureCollection') {
    for (const f of geojson.features || []) visit(f && f.geometry);
  } else if (geojson && geojson.type === 'Feature') {
    visit(geojson.geometry);
  } else {
    visit(geojson);
  }
  return geojson;
}
