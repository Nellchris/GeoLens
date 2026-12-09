/**
 * geometry-validator.js — geometry inspection.
 *
 * Phase 1 only needs the cheap descriptive scan used to build layer metadata
 * (feature count, geometry types, null/empty geometries). The real integrity
 * checks — ring winding, self-intersection, duplicate nodes, sliver polygons —
 * land in Phase 2 and will live here alongside `scanGeometries`.
 */

import { eachPosition } from './crs-utils.js';

export const VALID_GEOMETRY_TYPES = [
  'Point', 'MultiPoint',
  'LineString', 'MultiLineString',
  'Polygon', 'MultiPolygon',
  'GeometryCollection',
];

/**
 * Descriptive pass over a FeatureCollection.
 * @returns {{featureCount:number, geometryTypes:string[], nullGeometries:number,
 *            emptyGeometries:number, invalidTypes:string[], positions:number}}
 */
export function scanGeometries(geojson) {
  const features = toFeatureArray(geojson);
  const types = new Set();
  const invalidTypes = new Set();
  let nullGeometries = 0;
  let emptyGeometries = 0;
  let positions = 0;

  for (const feature of features) {
    const geometry = feature && feature.geometry;
    if (!geometry || !geometry.type) {
      nullGeometries += 1;
      continue;
    }
    types.add(geometry.type);
    if (!VALID_GEOMETRY_TYPES.includes(geometry.type)) invalidTypes.add(geometry.type);

    let count = 0;
    eachPosition(geometry, () => { count += 1; });
    if (count === 0) emptyGeometries += 1;
    positions += count;
  }

  return {
    featureCount: features.length,
    geometryTypes: [...types].sort(),
    nullGeometries,
    emptyGeometries,
    invalidTypes: [...invalidTypes],
    positions,
  };
}

/** Normalise any GeoJSON object into a feature array. */
export function toFeatureArray(geojson) {
  if (!geojson) return [];
  if (geojson.type === 'FeatureCollection') return geojson.features || [];
  if (geojson.type === 'Feature') return [geojson];
  if (geojson.type) return [{ type: 'Feature', properties: {}, geometry: geojson }];
  return [];
}

/** Which MapLibre layer kinds a set of geometry types needs. */
export function renderKindsFor(geometryTypes = []) {
  const kinds = new Set();
  for (const t of geometryTypes) {
    if (t === 'Point' || t === 'MultiPoint') kinds.add('circle');
    else if (t === 'LineString' || t === 'MultiLineString') kinds.add('line');
    else if (t === 'Polygon' || t === 'MultiPolygon') { kinds.add('fill'); kinds.add('outline'); }
    else if (t === 'GeometryCollection') { kinds.add('circle'); kinds.add('line'); kinds.add('fill'); kinds.add('outline'); }
  }
  return [...kinds];
}
