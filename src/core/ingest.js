/**
 * ingest.js — one entry point for every uploaded file.
 *
 * Both panels drop files; both get the same routing, the same size gates and
 * the same upload-status reporting. The alternative — each panel calling the
 * loaders itself — drifts the moment one of them gains a format the other
 * does not know about.
 *
 * Routing is by extension: a GeoTIFF goes to raster-loader (50 MB cap),
 * everything else to vector-loader (25 MB cap). Each loader re-checks its own
 * cap, so the limit holds however the loader is reached.
 */

import { validateFile, loadVectorFile, detectFormat, FORMAT_LABELS } from './vector-loader.js';
import {
  validateRasterFile, loadRasterFile, isRasterFile, defaultRenderOptions,
} from './raster-loader.js';

/** "london-mixed.geojson" → "london mixed" */
export function baseName(fileName = '') {
  return fileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'layer';
}

export function formatLabelFor(fileName) {
  if (isRasterFile(fileName)) return 'GeoTIFF';
  const format = detectFormat(fileName);
  return format ? FORMAT_LABELS[format] || format : 'Unknown';
}

/**
 * Load files into the registry, reporting progress through store.uploadStatus.
 *
 * @param {object} store app-state store
 * @param {FileList|File[]} fileList
 * @param {{onLayer?: (layer:object) => void}} [options]
 * @returns {Promise<object[]>} the layers that were added
 */
export async function ingestFiles(store, fileList, options = {}) {
  const onLayer = options.onLayer || (() => {});
  const files = Array.from(fileList || []);
  const added = [];

  for (const file of files) {
    const raster = isRasterFile(file.name);
    const base = { fileName: file.name, fileSize: file.size, formatLabel: formatLabelFor(file.name) };

    // Gate first: size and format, before a byte is parsed.
    try {
      if (raster) validateRasterFile(file);
      else validateFile(file);
    } catch (err) {
      store.setUploadStatus('error', err.message, { ...base, hint: err.hint || null }, err.code || 'VALIDATION');
      continue;
    }

    store.setUploadStatus('loading', `Reading ${file.name}…`, base);
    const onStage = (stage) => store.setUploadStatus('loading', stage, base);

    try {
      let layer;
      if (raster) {
        const { raster: data, metadata } = await loadRasterFile(file, { onStage });
        layer = store.addLayer({
          name: baseName(file.name),
          type: 'raster',
          data,
          metadata,
          render: defaultRenderOptions(metadata),
        });
      } else {
        const { geojson, metadata } = await loadVectorFile(file, { onStage });
        layer = store.addLayer({
          name: baseName(file.name),
          type: 'vector',
          data: geojson,
          metadata,
        });
      }

      added.push(layer);
      onLayer(layer);
      store.setUploadStatus('success', `Loaded ${layer.name}`, {
        ...layer.metadata,
        layerId: layer.id,
        layerName: layer.name,
      });
    } catch (err) {
      store.setUploadStatus(
        'error',
        err && err.message ? err.message : 'Could not read the file.',
        { ...base, hint: (err && err.hint) || null },
        (err && err.code) || 'PARSE_FAILED',
      );
    }
  }

  return added;
}
