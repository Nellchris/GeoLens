# GeoLens

A client-side geospatial workbench. Everything — parsing, geometry, rendering —
runs in the browser; there is no backend and no build step, so the `src/` folder
can be served as-is from GitHub Pages.

**Status: Phase 3 complete** — the vector workflow is finished: load, inspect,
validate, style, export.

## Run it

Any static server pointed at the repository root:

```powershell
python tools/devserver.py 5173
```

Then open <http://localhost:5173/src/index.html>. ES modules need HTTP —
opening `index.html` from the filesystem will not work. The bundled server is
`http.server` plus `Cache-Control: no-store`, without which the browser serves
stale copies of edited modules.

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

## What Phase 2 adds

Every layer is validated the moment it lands in the registry — the panel does
not have to be open — and the report is kept in `$store.app.diagnostics`.

- **CRS readout**: detected EPSG code, where it came from (declared `crs`
  member vs coordinate-range inference), a confidence score, the extent on both
  axes, and the evidence sentence behind the verdict.
- **Axis-swap analysis**: a latitude beyond ±90° proves reversed (lat, lon)
  order, and the finding names the value that proves it. When every coordinate
  fits inside ±90° on both axes the order is genuinely undecidable, and the
  panel says so instead of guessing. **Swap & Preview** rewrites the layer in
  place so the result can be judged on the map, then kept or reverted.
- **Geometry validation**: self-intersections (Turf `kinks`, with duplicate
  vertices removed first so zero-length segments do not masquerade as
  crossings), unclosed rings, duplicate consecutive vertices, null and empty
  geometry, too-few positions, ring winding against RFC 7946, and mixed
  geometry families. Each finding carries the coordinates that produced it.
- **Diagnostic overlay**: clicking a finding dims the ordinary cartography,
  zooms to the feature and draws it with a hatch fill, a pulsing dashed halo
  and markers on the offending vertices. The overlay draws from its own source
  and redraws rings as lines — MapLibre discards some of the geometry this
  panel exists to show (a symmetric bowtie has zero net area and never reaches
  a tile). Clicking a feature on the map reports its findings back in the panel.
- **Fix & Export**: closes unclosed rings and drops duplicate vertices on a
  copy, re-validates it, and downloads the result. The registry's own GeoJSON
  is never mutated.

## What Phase 3 adds

The Data Explorer now covers the whole vector workflow.

- **Layer summary**: feature and field counts, geometry types, CRS and extent,
  then a per-attribute profile — detected type, null count, unique count. A
  field whose values are all numeric *text* (anything loaded from CSV) is
  reported as `number (text)` and sorts numerically, so 100 does not come
  before 9. Null counts include features missing the field entirely, which is
  the normal state of a ragged collection.
- **Attribute table**: dense, sortable by any column (click to toggle
  ascending/descending, click again to clear), paginated at 50 rows once a
  layer passes 500 features. Blank values always sort last, in both
  directions, so they never push data off the first page. The panel widens to
  read wide tables.
- **Table and map, both ways**: hovering a row outlines the feature, clicking
  one fits the map to it, and clicking a feature on the map selects its row —
  paging to it first when the table is paginated. The emphasis outline is
  deliberately plainer than the Integrity overlay: no hatch, no pulse.
- **Symbology**: single colour or categorical by any attribute, with colours
  drawn from an eight-colour palette, a legend with per-value counts, and
  editable swatches. Opacity, stroke width, point radius and polygon fill all
  apply on change — there is no apply button. Symbology lives on the layer in
  the registry, so it survives panel switches.
- **Export**: GeoJSON or CSV, named `{original}_export.{ext}`. The CSV carries
  every attribute plus `centroid_lon`, `centroid_lat` and `geometry_type`.
  Exports reflect the layer as it stands, including Integrity repairs — which
  now replace the layer's geometry rather than only landing in a download.

## Architecture

```
src/
  index.html              shell: sidebar + map, CDN dependencies
  main.js                 boot: registers store, panels, map
  app-state.js            Alpine store — the shared layer registry (the spine)
  core/
    vector-loader.js      File -> { geojson, metadata }, size cap, per-format errors
    geometry-validator.js validateGeometry / fixGeometry + the issue catalogue
    attributes.js         profiling, sorting, categories, CSV/GeoJSON export
    crs-utils.js          detectCRS, checkAxisSwap, reproject, swapAxes, bbox
    raster-loader.js      placeholder — Phase 3
    spectral-indices.js   placeholder — Phase 3
    spatial-ops.js        placeholder — Phase 4
  map/
    map-manager.js        the only module that talks to MapLibre
  ui/
    panel-data-explorer.js    functional
    panel-integrity.js        functional — runner + diagnostic readout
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
  style: {                      // symbology — edited by the Data Explorer
    mode: 'single' | 'categorical',
    color, categoryField, categories: [{ value, color, count }],
    otherColor, outlineColor, opacity, strokeWidth, fillEnabled, pointRadius
  }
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
| `integrity-broken.geojson` | one defect per feature: bowtie, unclosed ring, duplicate vertices, null geometry, crossed line |
| `integrity-swapped-axes.geojson` | Japanese cities written (lat, lon) — provable axis swap |
| `integrity-bng-27700.geojson` | declared EPSG:27700 with eastings/northings |
| `attributes-mixed.geojson` | ragged attributes, a mixed-type field, numeric values that sort differently as text |
| `large-points-640.geojson` | 640 points, for the pagination path |

For the size cap, pass `--big <path>` to write a >25 MB GeoJSON.

## Next

Phase 3 — EO Explorer. Not started; `raster-loader.js`, `spectral-indices.js`
and `panel-eo-explorer.js` are where it lands.
