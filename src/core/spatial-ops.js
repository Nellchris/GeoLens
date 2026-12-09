/**
 * spatial-ops.js — vector operations and zonal statistics.
 *
 * Geometry comes from Turf; what this module adds is the honesty around it:
 * which features an operation could not handle and why, what a result means,
 * and where the arithmetic rests on an assumption the data cannot confirm.
 *
 * Zonal statistics are computed here rather than through Turf per pixel,
 * because a per-pixel library call over a few million pixels is seconds of
 * work for a test a dozen lines of arithmetic can do. The containment rule is
 * the usual one: a pixel belongs to a zone when its CENTRE falls inside the
 * polygon. Any other rule (any overlap, majority area) gives different counts,
 * so the rule is stated rather than implied.
 */

import { WGS84, bboxFromGeoJson, ensureProjection, reprojectPosition } from './crs-utils.js';

/** Distance units offered, in Turf's vocabulary. */
export const UNITS = [
  { key: 'meters', label: 'm', long: 'metres' },
  { key: 'kilometers', label: 'km', long: 'kilometres' },
  { key: 'miles', label: 'mi', long: 'miles' },
];

/** Beyond this many pixel tests, warn before running. */
export const ZONAL_WARN_PIXELS = 25e6;
/** Beyond this, refuse: the tab would lock up for minutes. */
export const ZONAL_MAX_PIXELS = 200e6;
/** Beyond this many point pairs, warn before running a distance matrix. */
export const PAIRS_WARN = 250e3;

export class SpatialOpError extends Error {
  constructor(message, code = 'SPATIAL_OP') {
    super(message);
    this.name = 'SpatialOpError';
    this.code = code;
  }
}

function turf() {
  if (typeof window === 'undefined' || !window.turf) {
    throw new SpatialOpError('Turf.js is not loaded', 'NO_TURF');
  }
  return window.turf;
}

const POLYGONAL = new Set(['Polygon', 'MultiPolygon']);
const PUNCTUAL = new Set(['Point', 'MultiPoint']);

export function featuresOf(geojson) {
  if (!geojson) return [];
  if (geojson.type === 'FeatureCollection') return geojson.features || [];
  if (geojson.type === 'Feature') return [geojson];
  return [];
}

export function geometryTypesOf(geojson) {
  const types = new Set();
  for (const f of featuresOf(geojson)) {
    if (f && f.geometry && f.geometry.type) types.add(f.geometry.type);
  }
  return [...types];
}

export function hasPolygons(geojson) {
  return geometryTypesOf(geojson).some((t) => POLYGONAL.has(t));
}

export function hasPoints(geojson) {
  return geometryTypesOf(geojson).some((t) => PUNCTUAL.has(t));
}

/** Metadata for a result layer, in the shape the registry expects. */
export function describeResult(geojson, extra = {}) {
  const features = featuresOf(geojson);
  return {
    crs: WGS84,
    crsSource: 'derived',
    crsConfident: true,
    bbox: bboxFromGeoJson(geojson),
    featureCount: features.length,
    geometryTypes: geometryTypesOf(geojson),
    format: 'derived',
    formatLabel: 'Analysis result',
    loadedAt: new Date().toISOString(),
    ...extra,
  };
}

function collection(features) {
  return { type: 'FeatureCollection', features };
}

/** A readable label for a feature: its best name-ish property, else its index. */
export function featureLabel(feature, index) {
  const props = (feature && feature.properties) || {};
  for (const key of ['name', 'Name', 'NAME', 'label', 'id', 'ID', 'zone', 'title']) {
    const value = props[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') return String(value);
  }
  return `#${index + 1}`;
}

// ── Vector operations ───────────────────────────────────────────────────────

/**
 * Buffer every feature.
 *
 * Turf buffers in degrees after converting the distance at the feature's
 * latitude, so the radius is right where you are and drifts over very large
 * extents. That is a property of the method, not of the input, so it is
 * reported rather than hidden.
 *
 * @returns {{geojson: object, buffered: number, skipped: Array<{index, reason}>}}
 */
export function bufferLayer(geojson, distance, units = 'kilometers') {
  const t = turf();
  const amount = Number(distance);
  if (!Number.isFinite(amount) || amount === 0) {
    throw new SpatialOpError('Buffer distance must be a number other than zero', 'BAD_DISTANCE');
  }
  const features = featuresOf(geojson);
  if (!features.length) throw new SpatialOpError('That layer has no features to buffer', 'EMPTY');

  const out = [];
  const skipped = [];
  features.forEach((feature, index) => {
    if (!feature.geometry) { skipped.push({ index, reason: 'no geometry' }); return; }
    let result;
    try {
      result = t.buffer(feature, amount, { units });
    } catch (err) {
      skipped.push({ index, reason: err.message });
      return;
    }
    if (!result || !result.geometry) { skipped.push({ index, reason: 'buffer collapsed' }); return; }
    out.push({
      type: 'Feature',
      geometry: result.geometry,
      properties: { ...(feature.properties || {}), buffer_distance: amount, buffer_units: units },
    });
  });

  if (!out.length) throw new SpatialOpError('Nothing could be buffered', 'EMPTY_RESULT');
  return { geojson: collection(out), buffered: out.length, skipped };
}

/**
 * Intersect two polygon layers, pair by pair.
 *
 * Every polygon of A is tested against every polygon of B, so the result
 * holds one feature per overlapping pair — not one per feature of A. Area is
 * reported in square metres from Turf's geodesic area.
 */
export function intersectLayers(aGeojson, bGeojson, options = {}) {
  const t = turf();
  const a = featuresOf(aGeojson).filter((f) => f.geometry && POLYGONAL.has(f.geometry.type));
  const b = featuresOf(bGeojson).filter((f) => f.geometry && POLYGONAL.has(f.geometry.type));
  if (!a.length || !b.length) {
    throw new SpatialOpError('Intersect needs polygons in both layers', 'NEEDS_POLYGONS');
  }

  const nameA = options.nameA || 'A';
  const nameB = options.nameB || 'B';
  const out = [];
  let pairs = 0;
  let failed = 0;

  a.forEach((fa, ia) => {
    b.forEach((fb, ib) => {
      pairs += 1;
      let piece = null;
      try {
        // Turf 7 takes a collection of two; builds before it took two
        // arguments. Both are tried because the arity of the exported
        // function does not distinguish them.
        piece = t.intersect(collection([fa, fb]));
      } catch (err) {
        try {
          piece = t.intersect(fa, fb);
        } catch (second) {
          failed += 1;
          return;
        }
      }
      if (!piece || !piece.geometry) return;

      let areaM2 = null;
      try { areaM2 = t.area(piece); } catch (err) { areaM2 = null; }

      out.push({
        type: 'Feature',
        geometry: piece.geometry,
        properties: {
          ...(fa.properties || {}),
          intersect_a: featureLabel(fa, ia),
          intersect_b: featureLabel(fb, ib),
          intersect_a_layer: nameA,
          intersect_b_layer: nameB,
          intersect_area_m2: areaM2 === null ? null : Number(areaM2.toFixed(2)),
        },
      });
    });
  });

  return { geojson: collection(out), overlaps: out.length, pairs, failed };
}

/**
 * Centroid of every feature.
 *
 * The area centroid of a crescent or a horseshoe lies outside it. That is
 * correct and often unwanted, so each point carries whether it landed inside
 * its own polygon and the caller can say so.
 */
export function centroidLayer(geojson) {
  const t = turf();
  const features = featuresOf(geojson);
  if (!features.length) throw new SpatialOpError('That layer has no features', 'EMPTY');

  const out = [];
  const skipped = [];
  let outside = 0;

  features.forEach((feature, index) => {
    if (!feature.geometry) { skipped.push({ index, reason: 'no geometry' }); return; }
    let point;
    try {
      // centerOfMass is the area centroid; centroid is the mean of vertices,
      // which is pulled about by how densely an edge happens to be drawn.
      point = POLYGONAL.has(feature.geometry.type)
        ? t.centerOfMass(feature)
        : t.centroid(feature);
    } catch (err) {
      skipped.push({ index, reason: err.message });
      return;
    }
    if (!point || !point.geometry) { skipped.push({ index, reason: 'no centroid' }); return; }

    let inside = null;
    if (POLYGONAL.has(feature.geometry.type)) {
      try { inside = t.booleanPointInPolygon(point, feature); } catch (err) { inside = null; }
      if (inside === false) outside += 1;
    }

    out.push({
      type: 'Feature',
      geometry: point.geometry,
      properties: {
        ...(feature.properties || {}),
        centroid_of: featureLabel(feature, index),
        centroid_inside: inside,
      },
    });
  });

  if (!out.length) throw new SpatialOpError('No centroids could be computed', 'EMPTY_RESULT');
  return { geojson: collection(out), centroids: out.length, outside, skipped };
}

/** Great-circle distance between two [lon, lat] positions. */
export function distanceBetween(a, b, units = 'kilometers') {
  const t = turf();
  return t.distance(t.point(a), t.point(b), { units });
}

/** Every point feature of a layer, as [lon, lat] with a label. */
export function pointsOf(geojson) {
  const points = [];
  featuresOf(geojson).forEach((feature, index) => {
    const geometry = feature.geometry;
    if (!geometry) return;
    if (geometry.type === 'Point') {
      points.push({ index, label: featureLabel(feature, index), position: geometry.coordinates });
    } else if (geometry.type === 'MultiPoint') {
      geometry.coordinates.forEach((position, part) => {
        points.push({ index, label: `${featureLabel(feature, index)}[${part + 1}]`, position });
      });
    }
  });
  return points;
}

/**
 * For every point in A, its nearest point in B.
 *
 * A full matrix of n×m distances is rarely the question and always the
 * larger answer, so the nearest is what comes back — with the pair count, so
 * the cost of the run is visible.
 */
export function nearestNeighbours(aGeojson, bGeojson, units = 'kilometers') {
  const t = turf();
  const from = pointsOf(aGeojson);
  const to = pointsOf(bGeojson);
  if (!from.length || !to.length) {
    throw new SpatialOpError('Distance needs points in both layers', 'NEEDS_POINTS');
  }
  const pairs = from.length * to.length;
  const warnings = [];
  if (pairs > PAIRS_WARN) {
    warnings.push(`${pairs.toLocaleString()} pairs measured — this took a moment.`);
  }

  const rows = from.map((origin) => {
    const originPoint = t.point(origin.position);
    let best = null;
    for (const candidate of to) {
      const d = t.distance(originPoint, t.point(candidate.position), { units });
      if (best === null || d < best.distance) best = { distance: d, target: candidate };
    }
    return {
      fromIndex: origin.index,
      from: origin.label,
      to: best.target.label,
      toIndex: best.target.index,
      distance: best.distance,
    };
  });

  return { rows, pairs, units, warnings };
}

// ── Zonal statistics ────────────────────────────────────────────────────────

/**
 * The grid a raster's pixels sit on, in the raster's own coordinates.
 * Derived from the native bounding box rather than the reported pixel size,
 * so the two can never disagree about where the far edge is.
 */
export function rasterGrid(metadata) {
  const bbox = metadata.nativeBbox || metadata.bbox;
  if (!bbox || bbox.length < 4) {
    throw new SpatialOpError('That raster has no usable extent', 'NO_EXTENT');
  }
  const width = metadata.width;
  const height = metadata.height;
  return {
    originX: bbox[0],
    originY: bbox[3],
    pixelWidth: (bbox[2] - bbox[0]) / width,
    pixelHeight: (bbox[3] - bbox[1]) / height,
    width,
    height,
    crs: metadata.crs || WGS84,
    projected: metadata.crsKind === 'projected',
  };
}

/** Polygon parts of a feature as rings, in the raster's coordinates. */
function partsInRasterSpace(feature, grid) {
  const geometry = feature.geometry;
  if (!geometry || !POLYGONAL.has(geometry.type)) return [];

  const project = (position) => {
    if (!grid.projected || grid.crs === WGS84) return position;
    return reprojectPosition(position, WGS84, grid.crs);
  };

  const rings = (polygon) => polygon.map((ring) => ring.map(project));
  return geometry.type === 'Polygon'
    ? [rings(geometry.coordinates)]
    : geometry.coordinates.map(rings);
}

/** Even-odd ray casting, which gives holes for free. */
function pointInRings(x, y, rings) {
  let inside = false;
  for (const ring of rings) {
    let j = ring.length - 1;              // the edge is ring[j] -> ring[i]
    for (let i = 0; i < ring.length; i += 1) {
      const xi = ring[i][0];
      const yi = ring[i][1];
      const xj = ring[j][0];
      const yj = ring[j][1];
      if (((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)) {
        inside = !inside;
      }
      j = i;
    }
  }
  return inside;
}

function boundsOf(parts) {
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const rings of parts) {
    for (const ring of rings) {
      for (const [x, y] of ring) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { minX, minY, maxX, maxY };
}

/**
 * Statistics of the raster values under each polygon.
 *
 * A pixel counts when its centre falls inside the polygon: no partial pixels,
 * no area weighting. Nodata and NaN are counted separately and left out of
 * the arithmetic, so a zone over the nodata border reports count 0 rather
 * than a mean of nothing.
 *
 * @param {{width,height,bands,nodata,indices}} raster the raw raster
 * @param {object} metadata the registry's metadata for it (for the grid)
 * @param {object} geojson the polygon layer
 * @param {number|string} band band index, or the key of a computed index
 * @param {{check?: boolean}} [options] check: estimate cost without running
 */
export function zonalStats(raster, metadata, geojson, band = 0, options = {}) {
  if (!raster || !raster.bands) throw new SpatialOpError('That raster has no band data', 'NO_RASTER');

  const grid = rasterGrid(metadata);
  const isIndex = typeof band === 'string';
  const values = isIndex
    ? (raster.indices && raster.indices[band] ? raster.indices[band].values : null)
    : raster.bands[band];
  if (!values) {
    throw new SpatialOpError(
      isIndex ? `${band.toUpperCase()} has not been computed for this raster` : `Band ${band + 1} is missing`,
      'NO_VALUES',
    );
  }

  const polygons = featuresOf(geojson)
    .map((feature, index) => ({ feature, index }))
    .filter(({ feature }) => feature.geometry && POLYGONAL.has(feature.geometry.type));
  if (!polygons.length) throw new SpatialOpError('Zonal stats needs polygons', 'NEEDS_POLYGONS');

  if (grid.projected && grid.crs !== WGS84) {
    try {
      ensureProjection(grid.crs);
    } catch (err) {
      throw new SpatialOpError(
        `The raster is in ${grid.crs}, which cannot be projected here, so zone boundaries cannot be placed on its grid`,
        'NO_PROJECTION',
      );
    }
  }

  // Cost first: the work is bounded by the zones' bounding boxes, which is
  // knowable before a single pixel is read.
  const prepared = polygons.map(({ feature, index }) => {
    const parts = partsInRasterSpace(feature, grid);
    const bounds = boundsOf(parts);
    const colFrom = Math.max(0, Math.floor((bounds.minX - grid.originX) / grid.pixelWidth));
    const colTo = Math.min(grid.width - 1, Math.ceil((bounds.maxX - grid.originX) / grid.pixelWidth));
    const rowFrom = Math.max(0, Math.floor((grid.originY - bounds.maxY) / grid.pixelHeight));
    const rowTo = Math.min(grid.height - 1, Math.ceil((grid.originY - bounds.minY) / grid.pixelHeight));
    const cols = Math.max(0, colTo - colFrom + 1);
    const rows = Math.max(0, rowTo - rowFrom + 1);
    return { feature, index, parts, colFrom, colTo, rowFrom, rowTo, tests: cols * rows };
  });

  const tests = prepared.reduce((sum, p) => sum + p.tests, 0);
  const warnings = [];
  if (tests > ZONAL_MAX_PIXELS) {
    throw new SpatialOpError(
      `This would test ${Math.round(tests / 1e6)} million pixels against ${polygons.length} zones, `
      + 'which would lock the tab up for minutes. Crop the raster or use fewer zones.',
      'TOO_LARGE',
    );
  }
  if (tests > ZONAL_WARN_PIXELS) {
    warnings.push(`${Math.round(tests / 1e6)} million pixel tests — the tab will be busy for a few seconds.`);
  }
  if (options.check) return { check: true, tests, warnings, zones: polygons.length };

  // The nodata sentinel belongs to the bands, not to an index computed from
  // them. NDVI of exactly 0 is bare ground, and a raster whose nodata is 0
  // would silently drop those pixels if the sentinel were carried over; an
  // index already says "no value" the only way it can, with NaN.
  const nodata = raster.nodata;
  const hasNodata = !isIndex
    && nodata !== null && nodata !== undefined && Number.isFinite(nodata);
  const rows = [];

  for (const zone of prepared) {
    // Welford: one pass, and a variance that does not lose its significant
    // digits to the difference of two large numbers.
    let count = 0;
    let mean = 0;
    let m2 = 0;
    let min = Infinity;
    let max = -Infinity;
    let skipped = 0;
    let inside = 0;

    for (let row = zone.rowFrom; row <= zone.rowTo; row += 1) {
      const y = grid.originY - (row + 0.5) * grid.pixelHeight;
      const rowOffset = row * grid.width;
      for (let col = zone.colFrom; col <= zone.colTo; col += 1) {
        const x = grid.originX + (col + 0.5) * grid.pixelWidth;
        let hit = false;
        for (const rings of zone.parts) {
          if (pointInRings(x, y, rings)) { hit = true; break; }
        }
        if (!hit) continue;
        inside += 1;

        const value = values[rowOffset + col];
        if (!Number.isFinite(value) || (hasNodata && value === nodata)) { skipped += 1; continue; }

        count += 1;
        const delta = value - mean;
        mean += delta / count;
        m2 += delta * (value - mean);
        if (value < min) min = value;
        if (value > max) max = value;
      }
    }

    rows.push({
      featureIndex: zone.index,
      featureId: zone.feature.id !== undefined ? zone.feature.id : null,
      label: featureLabel(zone.feature, zone.index),
      stats: count ? {
        mean,
        count,
        min,
        max,
        std: Math.sqrt(m2 / count),       // population, not sample
      } : { mean: null, count: 0, min: null, max: null, std: null },
      pixelsInside: inside,
      skipped,
    });
  }

  const empty = rows.filter((r) => !r.stats.count).length;
  if (empty) {
    warnings.push(empty === rows.length
      ? 'No zone covered a single valid pixel — check that the zones and the raster are over the same ground.'
      : `${empty} of ${rows.length} zones covered no valid pixel.`);
  }

  return {
    rows,
    tests,
    warnings,
    band,
    isIndex,
    zones: rows.length,
    rule: 'pixel centre inside polygon',
  };
}

/**
 * A copy of the layer with each zone's statistics on its feature, so they
 * read like any other attribute in the Data Explorer.
 */
export function attachZonalStats(geojson, result, sourceLabel) {
  const features = featuresOf(geojson);
  const byIndex = new Map(result.rows.map((row) => [row.featureIndex, row]));
  const round = (value, places = 4) => (
    value === null || !Number.isFinite(value) ? null : Number(value.toFixed(places))
  );

  return collection(features.map((feature, index) => {
    const row = byIndex.get(index);
    if (!row) return feature;
    return {
      ...feature,
      properties: {
        ...(feature.properties || {}),
        zonal_source: sourceLabel,
        zonal_mean: round(row.stats.mean),
        zonal_count: row.stats.count,
        zonal_min: round(row.stats.min),
        zonal_max: round(row.stats.max),
        zonal_std: round(row.stats.std),
      },
    };
  }));
}
