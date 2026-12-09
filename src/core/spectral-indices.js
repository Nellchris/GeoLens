/**
 * spectral-indices.js — band maths over typed arrays.
 *
 * Every index here is a normalised difference, (a − b) / (a + b), which is
 * why one loop serves all of them. What differs is which bands play a and b,
 * and what the result means.
 *
 * Two things the arithmetic cannot decide for you:
 *
 *   - Which band is NIR. A GeoTIFF carries no such statement, so the defaults
 *     below follow the usual Sentinel-2 / Landsat ordering and the panel lets
 *     you say otherwise. A wrong assumption produces a confident, wrong map.
 *   - What a value means. NDVI near zero is bare ground; negative is usually
 *     water; above about 0.5 is dense green vegetation — but the thresholds
 *     move with sensor, season and atmosphere, so they are offered as
 *     reference points, not classifications.
 *
 * Invalid pixels are NaN: nodata in, NaN out, and a zero denominator is NaN
 * rather than a number, because (a − b) / 0 has no defensible value. The
 * renderer draws NaN transparent, so invalid never looks like a reading.
 */

/** Values sampled for the percentile pass; the rest are skipped. */
const STATS_SAMPLE_TARGET = 50000;

/**
 * The indices, each with the band roles it needs in (a, b) order.
 *
 * `defaultBand` is a 1-based band number, as every sensor guide writes them.
 * `minBands` is what the file must hold for the index to be offered at all.
 */
export const INDICES = {
  ndvi: {
    id: 'ndvi',
    name: 'NDVI',
    title: 'Normalised difference vegetation index',
    formula: '(NIR − Red) / (NIR + Red)',
    roles: [
      { key: 'nir', label: 'NIR', defaultBand: 4 },
      { key: 'red', label: 'Red', defaultBand: 3 },
    ],
    minBands: 4,
    ramp: 'ndvi',
    domain: [-1, 1],
    reads: 'Healthy vegetation is high and positive; bare ground sits near zero; water goes negative.',
  },
  ndwi: {
    id: 'ndwi',
    name: 'NDWI',
    title: 'Normalised difference water index',
    formula: '(Green − NIR) / (Green + NIR)',
    roles: [
      { key: 'green', label: 'Green', defaultBand: 2 },
      { key: 'nir', label: 'NIR', defaultBand: 4 },
    ],
    minBands: 4,
    ramp: 'ndwi',
    domain: [-1, 1],
    reads: 'Open water is positive; vegetation and dry ground are negative.',
  },
  ndbi: {
    id: 'ndbi',
    name: 'NDBI',
    title: 'Normalised difference built-up index',
    formula: '(SWIR − NIR) / (SWIR + NIR)',
    roles: [
      { key: 'swir', label: 'SWIR', defaultBand: 5 },
      { key: 'nir', label: 'NIR', defaultBand: 4 },
    ],
    minBands: 5,
    ramp: 'ndbi',
    domain: [-1, 1],
    reads: 'Built surfaces and bare rock are positive; vegetation is negative.',
  },
};

export const INDEX_IDS = Object.keys(INDICES);

/** The indices a raster with this many bands can actually produce. */
export function availableIndices(bandCount) {
  return INDEX_IDS.map((id) => INDICES[id]).filter((def) => bandCount >= def.minBands);
}

/** Default band numbers (1-based) per role, for a raster of this size. */
export function defaultRoleBands(indexName, bandCount) {
  const def = INDICES[indexName];
  if (!def) return [];
  return def.roles.map((role) => Math.min(role.defaultBand, bandCount));
}

/**
 * Compute a spectral index.
 *
 * @param {Array<ArrayLike<number>>} bandArrays the index's bands, in the order
 *        its `roles` list them — [NIR, Red] for NDVI, [Green, NIR] for NDWI.
 * @param {string} indexName key of INDICES
 * @param {{nodata?: number|null}} [options]
 * @returns {{values: Float32Array, min: number, max: number, mean: number,
 *            validCount: number, invalidCount: number, p2: number, p98: number}}
 */
export function calculateIndex(bandArrays, indexName, options = {}) {
  const def = INDICES[indexName];
  if (!def) throw new Error(`spectral-indices: unknown index "${indexName}"`);
  if (!Array.isArray(bandArrays) || bandArrays.length < 2) {
    throw new Error(`spectral-indices: ${def.name} needs ${def.roles.length} bands`);
  }

  const [a, b] = bandArrays;
  if (!a || !b) throw new Error(`spectral-indices: ${def.name} is missing a band`);
  if (a.length !== b.length) {
    throw new Error(`spectral-indices: band lengths differ (${a.length} vs ${b.length})`);
  }

  const nodata = options.nodata;
  const hasNodata = nodata !== null && nodata !== undefined && Number.isFinite(nodata);
  const total = a.length;
  const values = new Float32Array(total);

  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let validCount = 0;

  for (let i = 0; i < total; i += 1) {
    const va = a[i];
    const vb = b[i];

    if (!Number.isFinite(va) || !Number.isFinite(vb)
        || (hasNodata && (va === nodata || vb === nodata))) {
      values[i] = NaN;
      continue;
    }

    const denominator = va + vb;
    if (denominator === 0) {       // no defensible value; not zero, not clipped
      values[i] = NaN;
      continue;
    }

    const value = (va - vb) / denominator;
    values[i] = value;
    if (value < min) min = value;
    if (value > max) max = value;
    sum += value;
    validCount += 1;
  }

  if (!validCount) {
    return {
      values, min: 0, max: 0, mean: 0, p2: 0, p98: 0,
      validCount: 0, invalidCount: total,
    };
  }

  const { p2, p98 } = percentiles(values, total);

  return {
    values,
    min,
    max,
    mean: sum / validCount,
    p2,
    p98,
    validCount,
    invalidCount: total - validCount,
  };
}

/**
 * 2nd and 98th percentiles from a strided sample — enough to set a display
 * range, and far cheaper than sorting every pixel.
 */
function percentiles(values, total) {
  const stride = Math.max(1, Math.floor(total / STATS_SAMPLE_TARGET));
  const sample = [];
  for (let i = 0; i < total; i += stride) {
    const v = values[i];
    if (Number.isFinite(v)) sample.push(v);
  }
  if (!sample.length) return { p2: 0, p98: 0 };
  sample.sort((x, y) => x - y);
  const at = (q) => sample[Math.min(sample.length - 1, Math.max(0, Math.round(q * (sample.length - 1))))];
  return { p2: at(0.02), p98: at(0.98) };
}

/**
 * A plain-language reading of one index value, for the panel's readout.
 * Deliberately hedged: these cut-offs are conventions, not measurements.
 */
export function describeIndexValue(indexName, value) {
  if (!Number.isFinite(value)) return 'no data';
  if (indexName === 'ndvi') {
    if (value < -0.1) return 'water or shadow';
    if (value < 0.15) return 'bare ground, rock or built';
    if (value < 0.4) return 'sparse or stressed vegetation';
    return 'dense green vegetation';
  }
  if (indexName === 'ndwi') {
    return value > 0.1 ? 'open water' : value > -0.1 ? 'wet or mixed surface' : 'dry land';
  }
  if (indexName === 'ndbi') {
    return value > 0.05 ? 'built or bare' : value > -0.1 ? 'mixed' : 'vegetated';
  }
  return '';
}
