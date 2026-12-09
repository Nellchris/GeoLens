/**
 * geometry-validator.js — geometry inspection.
 *
 * `scanGeometries` is the cheap descriptive pass used to build layer metadata
 * at load time. `validateGeometry` is the Phase 2 integrity run: every feature
 * is checked for self-intersections, unclosed rings, duplicate vertices and
 * empty geometry, and each finding carries the coordinates that produced it so
 * the map can point at them. `fixGeometry` repairs the mechanical ones.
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

// ── Issue catalogue ───────────────────────────────────────────────────────

/**
 * Every finding the validator can produce. `severity` is the default for the
 * type; `fixable` marks what "Fix & Export" can repair without judgement.
 */
export const ISSUE_TYPES = {
  NULL_GEOMETRY: {
    label: 'Null geometry', severity: 'error', fixable: false,
    hint: 'The feature has no geometry member, so it cannot be drawn or analysed.',
  },
  EMPTY_GEOMETRY: {
    label: 'Empty geometry', severity: 'error', fixable: false,
    hint: 'The geometry carries no coordinates.',
  },
  NON_FINITE_COORDINATE: {
    label: 'Non-finite coordinate', severity: 'error', fixable: false,
    hint: 'A coordinate is NaN or Infinity.',
  },
  UNCLOSED_RING: {
    label: 'Unclosed ring', severity: 'error', fixable: true,
    hint: 'RFC 7946 requires a polygon ring to repeat its first position as its last.',
  },
  INSUFFICIENT_POSITIONS: {
    label: 'Too few positions', severity: 'error', fixable: false,
    hint: 'A ring needs four positions (three distinct plus the closing repeat); a line needs two.',
  },
  SELF_INTERSECTION: {
    label: 'Self-intersecting ring', severity: 'error', fixable: false,
    hint: 'The ring crosses itself, so its interior is undefined. Area and overlay results are unreliable.',
  },
  LINE_SELF_INTERSECTION: {
    label: 'Self-intersecting line', severity: 'warning', fixable: false,
    hint: 'The line crosses itself. Valid GeoJSON, but often an editing mistake.',
  },
  DUPLICATE_VERTEX: {
    label: 'Duplicate consecutive vertices', severity: 'warning', fixable: true,
    hint: 'Repeated positions add no shape and break some overlay operations.',
  },
  RING_WINDING: {
    label: 'Ring winding', severity: 'info', fixable: false,
    hint: 'RFC 7946 asks for counter-clockwise exterior rings and clockwise holes. '
      + 'Most renderers tolerate either.',
  },
  MIXED_GEOMETRY_TYPES: {
    label: 'Mixed geometry types', severity: 'warning', fixable: false,
    hint: 'The collection holds more than one geometry family, which many tools and styles assume away.',
  },
  CHECK_SKIPPED: {
    label: 'Check skipped', severity: 'info', fixable: false,
    hint: 'The geometry was too large for an exhaustive test within the time budget.',
  },
};

export const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 };
export const SEVERITIES = ['error', 'warning', 'info'];

/** point | line | polygon — the family a geometry type belongs to. */
export function geometryFamily(type) {
  if (type === 'Point' || type === 'MultiPoint') return 'point';
  if (type === 'LineString' || type === 'MultiLineString') return 'line';
  if (type === 'Polygon' || type === 'MultiPolygon') return 'polygon';
  return 'other';
}

// ── Geometry traversal ────────────────────────────────────────────────────

/**
 * Visit every ring / line / point run of a geometry.
 * cb({ kind, positions, path }) where path describes where it sits, e.g.
 * { polygonIndex: 0, ringIndex: 1 }.
 */
export function eachPart(geometry, cb, path = {}) {
  if (!geometry || !geometry.type) return;
  const c = geometry.coordinates;

  switch (geometry.type) {
    case 'Point':
      if (Array.isArray(c)) cb({ kind: 'point', positions: [c], path });
      break;
    case 'MultiPoint':
      (c || []).forEach((p, i) => cb({ kind: 'point', positions: [p], path: { ...path, pointIndex: i } }));
      break;
    case 'LineString':
      cb({ kind: 'line', positions: c || [], path });
      break;
    case 'MultiLineString':
      (c || []).forEach((line, i) => cb({ kind: 'line', positions: line || [], path: { ...path, lineIndex: i } }));
      break;
    case 'Polygon':
      (c || []).forEach((ring, i) => cb({
        kind: 'ring', positions: ring || [], path: { ...path, ringIndex: i, exterior: i === 0 },
      }));
      break;
    case 'MultiPolygon':
      (c || []).forEach((polygon, pi) => (polygon || []).forEach((ring, ri) => cb({
        kind: 'ring', positions: ring || [], path: { ...path, polygonIndex: pi, ringIndex: ri, exterior: ri === 0 },
      })));
      break;
    case 'GeometryCollection':
      (geometry.geometries || []).forEach((g, i) => eachPart(g, cb, { ...path, geometryIndex: i }));
      break;
    default:
      break;
  }
}

/** Human label for a part's position inside its feature. */
function partLabel(part) {
  const bits = [];
  if (part.path.geometryIndex !== undefined) bits.push(`geometry ${part.path.geometryIndex}`);
  if (part.path.polygonIndex !== undefined) bits.push(`polygon ${part.path.polygonIndex}`);
  if (part.path.ringIndex !== undefined) {
    bits.push(part.path.ringIndex === 0 ? 'exterior ring' : `hole ${part.path.ringIndex}`);
  }
  if (part.path.lineIndex !== undefined) bits.push(`line ${part.path.lineIndex}`);
  return bits.join(' · ') || part.kind;
}

const samePosition = (a, b) => Array.isArray(a) && Array.isArray(b) && a[0] === b[0] && a[1] === b[1];

/** Shoelace signed area in coordinate units — positive is counter-clockwise. */
function signedArea(ring) {
  let total = 0;
  for (let i = 0, n = ring.length - 1; i < n; i += 1) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[i + 1];
    if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) continue;
    total += (x2 - x1) * (y2 + y1);
  }
  return -total / 2;
}

/** A closed copy of a ring, for tests that assume closure. */
function closedRing(ring) {
  if (ring.length < 2) return ring;
  return samePosition(ring[0], ring[ring.length - 1]) ? ring : [...ring, ring[0]];
}

// ── Validation ────────────────────────────────────────────────────────────

/**
 * Run every integrity check over a FeatureCollection.
 *
 * @param {object} geojson
 * @param {{maxKinkPositions?:number, sampleLimit?:number}} [options]
 * @returns {{features:Array, issues:Array, summary:object}}
 *   `features` holds one entry per feature that has findings (clean features
 *   are counted in `summary.validCount`, not listed). `issues` is the same
 *   findings flattened for display, each with a stable `id`.
 */
export function validateGeometry(geojson, options = {}) {
  const started = (typeof performance !== 'undefined' ? performance : Date).now();
  const maxKinkPositions = options.maxKinkPositions ?? 25000;
  const sampleLimit = options.sampleLimit ?? 8;

  const features = toFeatureArray(geojson);
  const turf = typeof window !== 'undefined' ? window.turf : null;

  const featureResults = [];
  const issues = [];
  const issuesByType = {};
  const families = new Set();
  let errorCount = 0;
  let warningCount = 0;
  let infoCount = 0;
  let validCount = 0;
  let seq = 0;

  const makeIssue = (featureIndex, featureId, geometryType, type, description, extra = {}) => {
    const meta = ISSUE_TYPES[type] || { label: type, severity: 'warning', fixable: false };
    const severity = extra.severity || meta.severity;
    const issue = {
      id: `${featureIndex}:${type}:${(seq += 1)}`,
      featureIndex,
      featureId,
      geometryType,
      type,
      label: meta.label,
      severity,
      fixable: !!meta.fixable,
      description,
      hint: meta.hint,
      coordinates: extra.coordinates || null,
      count: extra.count ?? null,
      where: extra.where || null,
    };
    issuesByType[type] = (issuesByType[type] || 0) + 1;
    if (severity === 'error') errorCount += 1;
    else if (severity === 'warning') warningCount += 1;
    else infoCount += 1;
    return issue;
  };

  features.forEach((feature, featureIndex) => {
    const featureId = feature && feature.id !== undefined ? feature.id : null;
    const geometry = feature && feature.geometry;
    const geometryType = geometry && geometry.type ? geometry.type : null;
    const found = [];

    if (!geometry || !geometryType) {
      found.push(makeIssue(featureIndex, featureId, null, 'NULL_GEOMETRY',
        'Feature has no geometry.'));
    } else {
      families.add(geometryFamily(geometryType));

      let positionCount = 0;
      const parts = [];
      eachPart(geometry, (part) => {
        parts.push(part);
        positionCount += part.positions.length;
      });

      if (!positionCount) {
        found.push(makeIssue(featureIndex, featureId, geometryType, 'EMPTY_GEOMETRY',
          `${geometryType} carries no coordinates.`));
      }

      for (const part of parts) {
        const positions = part.positions;
        const where = partLabel(part);

        // non-finite coordinates
        const bad = [];
        for (const position of positions) {
          const [x, y] = Array.isArray(position) ? position : [NaN, NaN];
          if (!Number.isFinite(x) || !Number.isFinite(y)) bad.push(position);
          if (bad.length >= sampleLimit) break;
        }
        if (bad.length) {
          found.push(makeIssue(featureIndex, featureId, geometryType, 'NON_FINITE_COORDINATE',
            `${bad.length} non-finite position(s) in the ${where}.`,
            { coordinates: bad, count: bad.length, where }));
        }

        // duplicate consecutive vertices (the closing repeat of a ring is expected)
        const limit = part.kind === 'ring' && samePosition(positions[0], positions[positions.length - 1])
          ? positions.length - 1
          : positions.length;
        const duplicates = [];
        for (let i = 1; i < limit; i += 1) {
          if (samePosition(positions[i - 1], positions[i])) duplicates.push(positions[i]);
        }
        if (duplicates.length) {
          found.push(makeIssue(featureIndex, featureId, geometryType, 'DUPLICATE_VERTEX',
            `${duplicates.length} duplicate consecutive vertex/vertices in the ${where}.`,
            { coordinates: duplicates.slice(0, sampleLimit), count: duplicates.length, where }));
        }

        if (part.kind === 'ring') {
          if (positions.length && !samePosition(positions[0], positions[positions.length - 1])) {
            found.push(makeIssue(featureIndex, featureId, geometryType, 'UNCLOSED_RING',
              `The ${where} does not return to its first position.`,
              { coordinates: [positions[0], positions[positions.length - 1]], where }));
          }
          if (positions.length && closedRing(positions).length < 4) {
            found.push(makeIssue(featureIndex, featureId, geometryType, 'INSUFFICIENT_POSITIONS',
              `The ${where} has ${positions.length} position(s); a ring needs at least four.`,
              { coordinates: positions.slice(0, sampleLimit), count: positions.length, where }));
          } else if (positions.length >= 4) {
            const area = signedArea(closedRing(positions));
            const expectCCW = part.path.exterior;
            if (area !== 0 && ((expectCCW && area < 0) || (!expectCCW && area > 0))) {
              found.push(makeIssue(featureIndex, featureId, geometryType, 'RING_WINDING',
                `The ${where} winds ${area > 0 ? 'counter-clockwise' : 'clockwise'}; `
                + `RFC 7946 expects ${expectCCW ? 'counter-clockwise' : 'clockwise'}.`,
                { where }));
            }
          }
        }

        if (part.kind === 'line' && positions.length < 2) {
          found.push(makeIssue(featureIndex, featureId, geometryType, 'INSUFFICIENT_POSITIONS',
            `The ${where} has ${positions.length} position(s); a line needs at least two.`,
            { count: positions.length, where }));
        }
      }

      // self-intersection
      const family = geometryFamily(geometryType);
      if ((family === 'polygon' || family === 'line') && positionCount >= 4) {
        if (!turf || typeof turf.kinks !== 'function') {
          found.push(makeIssue(featureIndex, featureId, geometryType, 'CHECK_SKIPPED',
            'Turf.js is unavailable, so the self-intersection test did not run.'));
        } else if (positionCount > maxKinkPositions) {
          found.push(makeIssue(featureIndex, featureId, geometryType, 'CHECK_SKIPPED',
            `${positionCount.toLocaleString()} positions exceeds the `
            + `${maxKinkPositions.toLocaleString()} limit for the self-intersection test.`));
        } else {
          const kinks = findKinks(turf, geometry, family);
          if (kinks.error) {
            found.push(makeIssue(featureIndex, featureId, geometryType, 'CHECK_SKIPPED',
              `The self-intersection test could not run: ${kinks.error}`));
          } else if (kinks.points.length) {
            const type = family === 'polygon' ? 'SELF_INTERSECTION' : 'LINE_SELF_INTERSECTION';
            found.push(makeIssue(featureIndex, featureId, geometryType, type,
              `${kinks.points.length} self-intersection${kinks.points.length === 1 ? '' : 's'} `
              + `in this ${geometryType}.`,
              { coordinates: kinks.points.slice(0, sampleLimit), count: kinks.points.length }));
          }
        }
      }
    }

    if (found.length) {
      const severity = found.some((i) => i.severity === 'error') ? 'error'
        : found.some((i) => i.severity === 'warning') ? 'warning' : 'info';
      featureResults.push({
        featureIndex,
        featureId,
        geometryType,
        severity,
        issues: found,
      });
      issues.push(...found);
    } else {
      validCount += 1;
    }
  });

  // collection-level findings
  const realFamilies = [...families].filter((f) => f !== 'other');
  if (realFamilies.length > 1) {
    const issue = makeIssue(-1, null, null, 'MIXED_GEOMETRY_TYPES',
      `The layer mixes ${realFamilies.join(', ')} geometry.`);
    issues.push(issue);
  }

  issues.sort((a, b) => (SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
    || (a.featureIndex - b.featureIndex));

  const durationMs = Math.round(((typeof performance !== 'undefined' ? performance : Date).now() - started) * 10) / 10;

  return {
    features: featureResults,
    issues,
    summary: {
      totalFeatures: features.length,
      validCount,
      errorCount,
      warningCount,
      infoCount,
      issueCount: issues.length,
      issuesByType,
      geometryFamilies: realFamilies,
      fixableCount: issues.filter((i) => i.fixable).length,
      durationMs,
    },
  };
}

/**
 * turf.kinks over a geometry, prepared first: rings closed so turf accepts
 * them, and consecutive duplicates dropped — a zero-length segment reads as a
 * crossing to a sweep-line test, and duplicates are already reported in their
 * own right.
 */
function findKinks(turf, geometry, family) {
  try {
    const prepare = (positions, isRing) => {
      const deduped = positions.filter((p, i) => i === 0 || !samePosition(positions[i - 1], p));
      return isRing ? closedRing(deduped) : deduped;
    };

    let candidate = geometry;
    if (family === 'polygon') {
      const close = (rings) => (rings || []).map((ring) => prepare(ring || [], true));
      candidate = geometry.type === 'Polygon'
        ? { type: 'Polygon', coordinates: close(geometry.coordinates) }
        : { type: 'MultiPolygon', coordinates: (geometry.coordinates || []).map(close) };
    } else if (family === 'line') {
      candidate = geometry.type === 'LineString'
        ? { type: 'LineString', coordinates: prepare(geometry.coordinates || [], false) }
        : {
          type: 'MultiLineString',
          coordinates: (geometry.coordinates || []).map((l) => prepare(l || [], false)),
        };
    }
    const result = turf.kinks({ type: 'Feature', properties: {}, geometry: candidate });
    const points = ((result && result.features) || [])
      .map((f) => f.geometry && f.geometry.coordinates)
      .filter(Boolean);
    return { points, error: null };
  } catch (err) {
    return { points: [], error: err && err.message ? err.message : String(err) };
  }
}

// ── Repair ────────────────────────────────────────────────────────────────

/**
 * Repair the mechanical problems — the ones with exactly one right answer.
 * Returns a new GeoJSON; the input is untouched.
 *
 * @returns {{geojson:object, applied:{ringsClosed:number, verticesRemoved:number,
 *            featuresTouched:number}, log:string[]}}
 */
export function fixGeometry(geojson, options = {}) {
  const closeRings = options.closeRings !== false;
  const dedupeVertices = options.dedupeVertices !== false;

  const clone = typeof structuredClone === 'function'
    ? structuredClone(geojson)
    : JSON.parse(JSON.stringify(geojson));

  const applied = { ringsClosed: 0, verticesRemoved: 0, featuresTouched: 0 };
  const log = [];

  const fixPositions = (positions, kind, isClosedRing) => {
    let output = positions;

    if (dedupeVertices && output.length > 1) {
      const deduped = [output[0]];
      for (let i = 1; i < output.length; i += 1) {
        const isClosingRepeat = kind === 'ring' && isClosedRing && i === output.length - 1;
        if (!isClosingRepeat && samePosition(output[i - 1], output[i])) continue;
        deduped.push(output[i]);
      }
      // never dissolve a ring below the minimum
      if (kind !== 'ring' || deduped.length >= 4 || deduped.length === output.length) {
        applied.verticesRemoved += output.length - deduped.length;
        output = deduped;
      }
    }

    if (closeRings && kind === 'ring' && output.length >= 3
        && !samePosition(output[0], output[output.length - 1])) {
      output = [...output, [...output[0]]];
      applied.ringsClosed += 1;
    }

    return output;
  };

  const fixGeometryNode = (geometry) => {
    if (!geometry || !geometry.type) return false;
    let touched = false;

    const run = (positions, kind) => {
      const isClosed = kind === 'ring' && samePosition(positions[0], positions[positions.length - 1]);
      const before = positions.length;
      const after = fixPositions(positions, kind, isClosed);
      if (after.length !== before) touched = true;
      return after;
    };

    switch (geometry.type) {
      case 'LineString':
        geometry.coordinates = run(geometry.coordinates || [], 'line');
        break;
      case 'MultiLineString':
        geometry.coordinates = (geometry.coordinates || []).map((l) => run(l || [], 'line'));
        break;
      case 'Polygon':
        geometry.coordinates = (geometry.coordinates || []).map((r) => run(r || [], 'ring'));
        break;
      case 'MultiPolygon':
        geometry.coordinates = (geometry.coordinates || [])
          .map((p) => (p || []).map((r) => run(r || [], 'ring')));
        break;
      case 'GeometryCollection':
        for (const g of geometry.geometries || []) {
          if (fixGeometryNode(g)) touched = true;
        }
        break;
      default:
        break;
    }
    return touched;
  };

  for (const feature of toFeatureArray(clone)) {
    if (fixGeometryNode(feature && feature.geometry)) applied.featuresTouched += 1;
  }

  if (applied.ringsClosed) log.push(`Closed ${applied.ringsClosed} ring(s).`);
  if (applied.verticesRemoved) log.push(`Removed ${applied.verticesRemoved} duplicate vertex/vertices.`);
  if (!log.length) log.push('Nothing to repair.');

  return { geojson: clone, applied, log };
}

/** What "Fix & Export" would do, for the button's label. */
export function describeFixes(validation) {
  if (!validation) return { fixable: 0, rings: 0, duplicates: 0, text: 'Nothing to fix' };
  const rings = validation.summary.issuesByType.UNCLOSED_RING || 0;
  const duplicates = validation.issues
    .filter((i) => i.type === 'DUPLICATE_VERTEX')
    .reduce((sum, i) => sum + (i.count || 0), 0);
  const parts = [];
  if (rings) parts.push(`close ${rings} ring${rings === 1 ? '' : 's'}`);
  if (duplicates) parts.push(`drop ${duplicates} duplicate vert${duplicates === 1 ? 'ex' : 'ices'}`);
  return {
    fixable: rings + duplicates,
    rings,
    duplicates,
    text: parts.length ? parts.join(', ') : 'Nothing to fix',
  };
}
