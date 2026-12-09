/**
 * crs-utils.js — coordinate reference system helpers.
 *
 * Phase 2 adds the analysis the Integrity panel reads: detectCRS() infers the
 * reference system from metadata or coordinate ranges, checkAxisSwap() looks
 * for lat/lon written in the wrong order, and reproject() moves geometry
 * between systems with proj4.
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

// ── Reprojection ─────────────────────────────────────────────────────────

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

// ── CRS definitions ───────────────────────────────────────────────────────

/**
 * proj4 knows EPSG:4326 and EPSG:3857 out of the box. These are the projected
 * systems common enough in shared data to be worth carrying; UTM zones are
 * derived on demand from their EPSG code.
 */
export const CRS_DEFINITIONS = {
  'EPSG:27700': '+proj=tmerc +lat_0=49 +lon_0=-2 +k=0.9996012717 +x_0=400000 '
    + '+y_0=-100000 +ellps=airy +towgs84=446.448,-125.157,542.06,0.15,0.247,0.842,-20.489 +units=m +no_defs',
  'EPSG:2154': '+proj=lcc +lat_1=49 +lat_2=44 +lat_0=46.5 +lon_0=3 +x_0=700000 '
    + '+y_0=6600000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'EPSG:3035': '+proj=laea +lat_0=52 +lon_0=10 +x_0=4321000 +y_0=3210000 '
    + '+ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'EPSG:25832': '+proj=utm +zone=32 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'EPSG:3081': '+proj=lcc +lat_1=27.4166666666667 +lat_2=34.9166666666667 +lat_0=31.1666666666667 '
    + '+lon_0=-100 +x_0=1000000 +y_0=1000000 +ellps=GRS80 +units=m +no_defs',
};

/** Rough limits of the Web Mercator (EPSG:3857) valid area, in metres. */
export const WEB_MERCATOR_MAX_X = 20037508.34;
export const WEB_MERCATOR_MAX_Y = 20048966.1;

/**
 * Make sure proj4 can resolve a code, deriving UTM zones from their EPSG
 * number when needed.
 * @returns {boolean} whether the code is now usable
 */
export function ensureProjection(code) {
  const proj4 = typeof window !== 'undefined' ? window.proj4 : null;
  if (!proj4 || !code) return false;
  if (proj4.defs(code)) return true;

  if (CRS_DEFINITIONS[code]) {
    proj4.defs(code, CRS_DEFINITIONS[code]);
    return true;
  }

  // WGS 84 / UTM: 326zz north, 327zz south.
  const utm = /^EPSG:(326|327)(\d{2})$/.exec(code);
  if (utm) {
    const zone = Number(utm[2]);
    if (zone >= 1 && zone <= 60) {
      const south = utm[1] === '327' ? ' +south' : '';
      proj4.defs(code, `+proj=utm +zone=${zone}${south} +datum=WGS84 +units=m +no_defs`);
      return true;
    }
  }
  return false;
}

// ── Coordinate statistics ─────────────────────────────────────────────────

/**
 * One pass over every position, collecting the ranges the CRS heuristics need
 * plus sample coordinates to show in the readout.
 */
export function coordinateStats(geojson, options = {}) {
  const sampleLimit = options.sampleLimit ?? 5;
  const features = (geojson && geojson.features) || [];

  const stats = {
    count: 0,
    nonFinite: 0,
    minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity,
    maxAbsX: 0, maxAbsY: 0,
    outsideLatRange: [],   // |y| > 90 — y cannot be a latitude
    outsideLonRange: [],   // |x| > 180 — x cannot be a longitude
    nonFiniteSamples: [],
    allIntegers: true,
    decimalPlaces: 0,
  };

  features.forEach((feature, featureIndex) => {
    eachPosition(feature && feature.geometry, (position) => {
      const [x, y] = position;
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        stats.nonFinite += 1;
        if (stats.nonFiniteSamples.length < sampleLimit) {
          stats.nonFiniteSamples.push({ featureIndex, position: [x, y] });
        }
        return;
      }

      stats.count += 1;
      if (x < stats.minX) stats.minX = x;
      if (y < stats.minY) stats.minY = y;
      if (x > stats.maxX) stats.maxX = x;
      if (y > stats.maxY) stats.maxY = y;
      stats.maxAbsX = Math.max(stats.maxAbsX, Math.abs(x));
      stats.maxAbsY = Math.max(stats.maxAbsY, Math.abs(y));

      if (!Number.isInteger(x) || !Number.isInteger(y)) {
        stats.allIntegers = false;
        const places = Math.max(decimalsOf(x), decimalsOf(y));
        if (places > stats.decimalPlaces) stats.decimalPlaces = places;
      }

      if (Math.abs(y) > 90 && stats.outsideLatRange.length < sampleLimit) {
        stats.outsideLatRange.push({ featureIndex, position: [x, y] });
      }
      if (Math.abs(x) > 180 && stats.outsideLonRange.length < sampleLimit) {
        stats.outsideLonRange.push({ featureIndex, position: [x, y] });
      }
    });
  });

  stats.bbox = stats.count ? [stats.minX, stats.minY, stats.maxX, stats.maxY] : null;
  return stats;
}

function decimalsOf(value) {
  const text = String(value);
  const dot = text.indexOf('.');
  return dot === -1 ? 0 : text.length - dot - 1;
}

// ── Axis-swap analysis ────────────────────────────────────────────────────

/**
 * Look for lat/lon written in the wrong order.
 *
 * The only *provable* case is a y value beyond ±90: no latitude can hold it,
 * so with x values that all fit a latitude the pair must be reversed. When
 * every coordinate fits inside ±90 on both axes the order is genuinely
 * undecidable from the numbers alone, and this says so rather than guessing.
 *
 * @returns {{suspected:boolean, confidence:'high'|'low'|'none', reason:string,
 *            affectedPositions:number, samples:Array, swappedBbox:Array|null}}
 */
export function checkAxisSwap(geojson, precomputedStats = null) {
  const stats = precomputedStats || coordinateStats(geojson);

  if (!stats.count) {
    return { suspected: false, confidence: 'none', reason: 'No coordinates to analyse.',
             affectedPositions: 0, samples: [], swappedBbox: null, ambiguous: false };
  }

  // Projected data — the lat/lon question does not apply.
  if (stats.maxAbsX > 180 && stats.maxAbsY > 180) {
    return { suspected: false, confidence: 'none',
             reason: 'Coordinates are far outside degree ranges — treated as projected, not lon/lat.',
             affectedPositions: 0, samples: [], swappedBbox: null, ambiguous: false };
  }

  const yExceedsLatitude = stats.maxAbsY > 90;
  const xFitsLatitude = stats.maxAbsX <= 90;
  const swappedBbox = stats.bbox ? [stats.bbox[1], stats.bbox[0], stats.bbox[3], stats.bbox[2]] : null;

  if (yExceedsLatitude && xFitsLatitude) {
    return {
      suspected: true,
      confidence: 'high',
      reason: `Y reaches ${stats.maxAbsY.toFixed(4)}°, beyond the ±90° latitude range, `
        + `while every X fits within ±90°. The pair reads as (lat, lon).`,
      affectedPositions: stats.outsideLatRange.length,
      samples: stats.outsideLatRange,
      swappedBbox,
      ambiguous: false,
    };
  }

  if (yExceedsLatitude && !xFitsLatitude) {
    return {
      suspected: false,
      confidence: 'none',
      reason: `Y reaches ${stats.maxAbsY.toFixed(4)}° (beyond ±90°) but X also exceeds ±90°, `
        + 'so neither axis reads as a latitude.',
      affectedPositions: stats.outsideLatRange.length,
      samples: stats.outsideLatRange,
      swappedBbox,
      ambiguous: false,
    };
  }

  // Both axes inside ±90: (lon, lat) and (lat, lon) are equally well-formed.
  if (stats.maxAbsX <= 90 && stats.maxAbsY <= 90) {
    return {
      suspected: false,
      confidence: 'low',
      reason: 'Every coordinate falls within ±90° on both axes, so lon/lat order cannot be '
        + 'confirmed or ruled out from the numbers alone.',
      affectedPositions: 0,
      samples: [],
      swappedBbox,
      ambiguous: true,
    };
  }

  return {
    suspected: false,
    confidence: 'none',
    reason: `X spans ${stats.minX.toFixed(4)}° to ${stats.maxX.toFixed(4)}° and Y stays within `
      + '±90° — consistent with (lon, lat) order.',
    affectedPositions: 0,
    samples: [],
    swappedBbox,
    ambiguous: false,
  };
}

// ── CRS detection ─────────────────────────────────────────────────────────

const CONFIDENCE_SCORE = { declared: 1, high: 0.8, medium: 0.55, low: 0.3, unknown: 0.1 };

/**
 * Work out the CRS of a parsed GeoJSON, from metadata when present and from
 * coordinate ranges otherwise.
 *
 * @returns {{detectedCRS:string|null, confidence:string, confidenceScore:number,
 *            source:string, evidence:string, isGeographic:boolean, bbox:Array|null,
 *            axisSwapSuspected:boolean, axisSwap:object, stats:object, issues:Array}}
 */
export function detectCRS(geojson) {
  const stats = coordinateStats(geojson);
  const axisSwap = checkAxisSwap(geojson, stats);
  const issues = [];

  const declaredName = geojson && geojson.crs && geojson.crs.properties
    && (geojson.crs.properties.name || geojson.crs.properties.href);
  const declared = normalizeCrsName(declaredName);

  let detectedCRS = null;
  let confidence = 'unknown';
  let source = 'none';
  let evidence = '';

  if (declared) {
    detectedCRS = declared;
    confidence = 'declared';
    source = 'crs member';
    evidence = `GeoJSON "crs" member names ${declared}.`;
    if (!/^EPSG:\d+$/.test(declared)) {
      issues.push({
        type: 'CRS_UNREADABLE',
        severity: 'error',
        description: `The declared CRS "${declaredName}" could not be resolved to an EPSG code.`,
      });
      confidence = 'low';
    } else if (declared !== WGS84) {
      const resolvable = ensureProjection(declared);
      issues.push({
        type: 'CRS_NON_WGS84',
        severity: resolvable ? 'warning' : 'error',
        description: resolvable
          ? `Declares ${declared}, not WGS 84. Coordinates are drawn as-is; reproject to place them correctly.`
          : `Declares ${declared}, which proj4 cannot resolve — reprojection is unavailable.`,
      });
    }
  } else if (!stats.count) {
    issues.push({
      type: 'CRS_UNREADABLE',
      severity: 'error',
      description: 'No CRS member and no coordinates to infer one from.',
    });
  } else if (stats.maxAbsX <= 180.00001 && stats.maxAbsY <= 90.00001) {
    detectedCRS = WGS84;
    source = 'coordinate range';
    // Degree-sized integers are ambiguous: a tiny projected grid can look the same.
    confidence = stats.allIntegers ? 'medium' : 'high';
    evidence = `No CRS member. X within ±180° (${stats.minX.toFixed(4)} … ${stats.maxX.toFixed(4)}), `
      + `Y within ±90° (${stats.minY.toFixed(4)} … ${stats.maxY.toFixed(4)})`
      + (stats.allIntegers ? ', but all values are whole numbers.' : `, to ${stats.decimalPlaces} dp.`);
    issues.push({
      type: 'CRS_ASSUMED',
      severity: 'info',
      description: `No CRS member — RFC 7946 defines GeoJSON as WGS 84 lon/lat, and the ranges agree`
        + (stats.allIntegers ? ', though whole-number coordinates leave some doubt.' : '.'),
    });
  } else if (axisSwap.suspected && stats.maxAbsX <= 90 && stats.maxAbsY <= 180.00001) {
    // Degree-sized but reversed: the system is still WGS 84, the order is not.
    detectedCRS = WGS84;
    source = 'coordinate range (reversed)';
    confidence = 'medium';
    evidence = `No CRS member. Values are degree-sized but reversed: X stays within ±90° `
      + `(${stats.minX.toFixed(4)} … ${stats.maxX.toFixed(4)}) while Y reaches `
      + `${stats.maxAbsY.toFixed(4)}°. Read as WGS 84 written (lat, lon).`;
    issues.push({
      type: 'CRS_ASSUMED',
      severity: 'info',
      description: 'No CRS member. The ranges fit WGS 84 degrees once the axes are read in '
        + 'reverse order — see the axis-swap finding below.',
    });
  } else if (stats.maxAbsX <= WEB_MERCATOR_MAX_X && stats.maxAbsY <= WEB_MERCATOR_MAX_Y
             && stats.maxAbsX > 180) {
    detectedCRS = 'EPSG:3857';
    source = 'coordinate range';
    confidence = 'medium';
    evidence = `No CRS member. Values reach ${Math.round(stats.maxAbsX).toLocaleString()} m, `
      + 'within the Web Mercator world extent.';
    issues.push({
      type: 'CRS_PROJECTED',
      severity: 'warning',
      description: 'Coordinates look like Web Mercator metres (EPSG:3857), not degrees. '
        + 'Confirm before analysis — the map draws lon/lat.',
    });
  } else if (stats.minX >= 100000 && stats.maxX <= 1000000 && stats.minY >= 0 && stats.maxY <= 10000000) {
    detectedCRS = null;
    source = 'coordinate range';
    confidence = 'low';
    evidence = `No CRS member. X ${Math.round(stats.minX).toLocaleString()}–`
      + `${Math.round(stats.maxX).toLocaleString()}, Y ${Math.round(stats.minY).toLocaleString()}–`
      + `${Math.round(stats.maxY).toLocaleString()} — the shape of a metric grid (UTM or similar).`;
    issues.push({
      type: 'CRS_UNREADABLE',
      severity: 'error',
      description: 'Coordinates are projected metres but no CRS is declared, so the exact system '
        + '(UTM zone, national grid) cannot be determined. Supply the EPSG code to reproject.',
    });
  } else {
    detectedCRS = null;
    source = 'coordinate range';
    confidence = 'unknown';
    evidence = `No CRS member and the ranges match no known system: `
      + `X ${stats.minX} … ${stats.maxX}, Y ${stats.minY} … ${stats.maxY}.`;
    issues.push({
      type: 'CRS_UNREADABLE',
      severity: 'error',
      description: 'Neither degrees nor a recognised projected extent — the CRS is unreadable.',
    });
  }

  if (stats.nonFinite) {
    issues.push({
      type: 'COORDINATE_NOT_FINITE',
      severity: 'error',
      description: `${stats.nonFinite} coordinate(s) are not finite numbers (NaN or Infinity).`,
      coordinates: stats.nonFiniteSamples.map((s) => s.position),
    });
  }

  if (axisSwap.suspected) {
    issues.push({
      type: 'AXIS_SWAP_SUSPECTED',
      severity: 'warning',
      description: axisSwap.reason,
      coordinates: axisSwap.samples.map((s) => s.position),
    });
  } else if (axisSwap.ambiguous) {
    issues.push({
      type: 'AXIS_ORDER_UNVERIFIABLE',
      severity: 'info',
      description: axisSwap.reason,
    });
  }

  const isGeographic = detectedCRS === WGS84
    || (detectedCRS === null && stats.maxAbsX <= 180 && stats.maxAbsY <= 90);

  return {
    detectedCRS,
    confidence,
    confidenceScore: CONFIDENCE_SCORE[confidence] ?? 0.1,
    source,
    evidence,
    isGeographic,
    bbox: stats.bbox,
    axisSwapSuspected: axisSwap.suspected,
    axisSwap,
    stats,
    issues,
  };
}

// ── Transforms that return new objects ────────────────────────────────────

/** Structured clone that survives older browsers. */
function cloneGeoJson(geojson) {
  return typeof structuredClone === 'function'
    ? structuredClone(geojson)
    : JSON.parse(JSON.stringify(geojson));
}

/**
 * Reproject a GeoJSON object between two CRS, returning a new object.
 * @param {object} geojson
 * @param {string} fromCRS e.g. 'EPSG:27700'
 * @param {string} toCRS   e.g. 'EPSG:4326'
 */
export function reproject(geojson, fromCRS, toCRS = WGS84) {
  const from = normalizeCrsName(fromCRS);
  const to = normalizeCrsName(toCRS);
  if (!from || !to) throw new Error('reproject: both a source and target CRS are required');
  if (from === to) return cloneGeoJson(geojson);

  if (!ensureProjection(from)) throw new Error(`reproject: unknown source CRS ${from}`);
  if (!ensureProjection(to)) throw new Error(`reproject: unknown target CRS ${to}`);

  const clone = cloneGeoJson(geojson);
  reprojectGeoJsonInPlace(clone, from, to);
  return clone;
}

/**
 * Swap the first two values of every position, returning a new object.
 * Used by the Integrity panel's "Swap & Preview" when (lat, lon) order is found.
 */
export function swapAxes(geojson) {
  const clone = cloneGeoJson(geojson);
  const visit = (geometry) => eachPosition(geometry, (position) => {
    const x = position[0];
    position[0] = position[1];
    position[1] = x;
  });

  if (clone && clone.type === 'FeatureCollection') {
    for (const f of clone.features || []) visit(f && f.geometry);
  } else if (clone && clone.type === 'Feature') {
    visit(clone.geometry);
  } else {
    visit(clone);
  }
  return clone;
}
