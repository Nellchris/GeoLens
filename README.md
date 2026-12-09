# GeoLens

A client-side geospatial workbench. Everything — parsing, geometry, rendering —
runs in the browser; there is no backend and no build step, so the `src/` folder
can be served as-is from GitHub Pages.

**Status: Phase 1 complete** (scaffold, vector upload, map render).

## Run it

Any static server pointed at the repository root:

```powershell
python -m http.server 5173
```

Then open <http://localhost:5173/src/index.html>. ES modules need HTTP —
opening `index.html` from the filesystem will not work.

## What Phase 1 does

- **Upload** GeoJSON (`.geojson`/`.json`), zipped Shapefile (`.zip`) and
  delimited text with lat/lon columns (`.csv`/`.tsv`/`.txt`), by drag-and-drop
  or file picker, several files at a time.
- **Reject early**: the 25 MB cap is checked at file-select, before a byte is
  parsed; unknown extensions, malformed JSON, broken archives, CSVs without
  coordinate columns and empty results each produce a specific, readable error.
- **Render** every uploaded layer on a MapLibre map (OpenStreetMap raster
  basemap), auto-fitting to the layer's extent. Click a feature for its
  attributes.
- **Manage** layers in the sidebar: visibility toggle, zoom-to, remove, and an
  expandable metadata block (CRS, bbox, vertex count, fields, warnings).

## Architecture

```
src/
  index.html              shell: sidebar + map, CDN dependencies
  main.js                 boot: registers store, panels, map
  app-state.js            Alpine store — the shared layer registry (the spine)
  core/
    vector-loader.js      File -> { geojson, metadata }, size cap, per-format errors
    geometry-validator.js descriptive geometry scan (Phase 2 owns the real checks)
    crs-utils.js          CRS detection, bbox, proj4 reprojection helpers
    raster-loader.js      placeholder — Phase 3
    spectral-indices.js   placeholder — Phase 3
    spatial-ops.js        placeholder — Phase 4
  map/
    map-manager.js        the only module that talks to MapLibre
  ui/
    panel-data-explorer.js    functional
    panel-integrity.js        placeholder — Phase 2
    panel-eo-explorer.js      placeholder — Phase 3
    panel-spatial-analysis.js placeholder — Phase 4
```

**The registry is the spine.** `$store.app.layers` is the single source of truth.
Panels mutate it through `addLayer` / `removeLayer` / `toggleVisibility`; the map
manager subscribes to the resulting events and renders off them. No panel talks
to the map directly, and no panel keeps its own copy of a layer.

Each layer:

```js
{
  id, name,
  type: 'vector' | 'raster',
  data,        // parsed GeoJSON
  metadata: { crs, bbox, featureCount, geometryTypes, format, fileName,
              fileSize, positions, propertyKeys, warnings, ... },
  visible,
  style: { color, outlineColor, fillOpacity, lineWidth, circleRadius }
}
```

Large payloads are kept out of Alpine's reactive proxy: use
`store.layerData(id)` (or `getLayerData(id)`) when you need to walk a whole
FeatureCollection, and `layer.data` only for identity.

Panels own their markup — `template()` is injected into its sidebar mount point
during `alpine:init`, before Alpine walks the DOM.

## Dependencies (all CDN, no bundler)

MapLibre GL JS · Turf.js · proj4js · shpjs · PapaParse · Alpine.js · Tailwind CSS

Turf and proj4 are loaded but unused in Phase 1; they are there for Phases 2–4.
The Tailwind play CDN is fine for development — swap it for a built stylesheet
before a production deploy.

## Test fixtures

```powershell
python fixtures/make-fixtures.py
```

| File | Exercises |
| --- | --- |
| `london-mixed.geojson` | polygons, multipolygon, line, points in one layer |
| `uk-stations.csv` | lat/lon columns, plus a blank row and an out-of-range row |
| `german-cities-shapefile.zip` | `.shp`/`.shx`/`.dbf`/`.prj` (written without GDAL) |
| `malformed.geojson` | parse-failure path |
| `not-geospatial.kml` | unsupported-format path |

For the size cap, pass `--big <path>` to write a >25 MB GeoJSON.

## Next

Phase 2 — Integrity Checks. Not started; `panel-integrity.js` and
`geometry-validator.js` are where it lands.
