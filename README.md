# GeoLens

A client-side geospatial workbench. Everything — parsing, geometry, rendering —
runs in the browser; there is no backend and no build step, so the `src/` folder
can be served as-is from GitHub Pages.

**Status: Phase 7 complete** — the vector workflow is finished (load, inspect,
validate, style, export), rasters load, render and stretch, band maths (NDVI,
NDWI, NDBI) runs over them, two dates can be swiped against each other, and
the analysis panel runs buffer, intersect, centroid, distance and zonal
statistics over anything in the registry.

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

## What Phase 4 adds

GeoTIFFs load through the same upload flow as vectors and render on the map
from a canvas composite, with the EO Explorer driving bands and contrast.

- **raster-loader.js**: parses with geotiff.js, keeps one typed array per band
  out of Alpine's proxy, and reports dimensions, band count, pixel size, CRS,
  nodata and per-band statistics. The cap is 50 MB, checked at file-select
  before a byte is read. Past 4000×4000 px the file still loads, but it is
  read downsampled — geotiff.js resamples on read, so the full-size arrays are
  never allocated — and the panel says so.
- **Band statistics** come from a strided sample rather than every pixel.
  Display scaling only needs the shape of the distribution, and the
  2nd/98th-percentile cut that auto-stretch uses is just as good from every
  Nth pixel.
- **EO Explorer**: an instrument block for the raster itself, channel switches
  for single-band view (with grey, viridis, magma and inferno ramps), three
  channel assignments for RGB composites, and sensor-dependent composite
  suggestions once a file has four or more bands — labelled as suggestions,
  because nothing in a GeoTIFF says which band is red.
- **Contrast**: per-channel min/max sliders, an auto-stretch that clips to the
  2nd–98th percentile, and a full-range button to go back. The default is full
  range, which is honest and often flat: a handful of saturated pixels can own
  most of a band's range. Auto-stretch is the fix, and the difference is the
  point.
- **Placement**: the raster is drawn as an image source pinned to its lon/lat
  corners. A projected file has its corners reprojected, which is an
  approximation — a projected grid is not axis-aligned in WGS 84 — and the
  panel says when that is what happened rather than implying an exact fit.
- Render state (mode, bands, stretch, ramp, opacity) lives on the layer in the
  registry, so it survives panel switches exactly as vector symbology does.

### Raster performance

The canvas composite is comfortable to about 4000×4000 px. Beyond that the
loader shows a downsampled preview and says so. Each band or stretch change
re-encodes the canvas as a PNG for MapLibre: imperceptible at 256 px, about a
second at the ceiling, which is why changes are debounced rather than applied
per mouse-move. Tiled rendering and workers are out of scope for this phase.

## What Phase 5 adds

Band maths on top of the Phase 4 rendering: pick an index instead of a band
and the same canvas pipeline draws it through a ramp chosen for that index.

- **spectral-indices.js**: `calculateIndex(bandArrays, name)` over typed
  arrays, returning the values plus statistics taken over valid pixels only.
  Every index here is a normalised difference — NDVI `(NIR − Red)/(NIR + Red)`,
  NDWI `(Green − NIR)/(Green + NIR)`, NDBI `(SWIR − NIR)/(SWIR + NIR)` — so one
  loop serves all three.
- **Invalid stays invalid.** Nodata in either input gives NaN, and a zero
  denominator gives NaN rather than a number, because `(a − b) / 0` has no
  defensible value. NaN draws transparent, so an invalid pixel never looks
  like a reading, and the result header counts them.
- **Which band is NIR is a guess.** A GeoTIFF does not say, so the defaults
  follow the usual Sentinel-2 / Landsat order and each role has a dropdown to
  say otherwise. Changing one recomputes the index. The same caveat applies to
  the composite presets — True colour (3,2,1), False colour NIR (4,3,2) and
  Agriculture (5,4,3) are offered as suggestions, and only when the file has
  enough bands.
- **Ramps carry meaning**: NDVI diverges brown → white → green with white
  pinned to zero whatever the display range, so the sign of a pixel stays
  readable; NDWI runs tan → blue; NDBI cool → warm. The legend shows the ramp
  with the display range, the mean and a plain reading of it.
- **Stretch applies to index values** as it does to bands — clipping NDVI to
  0 … 0.8 spends the whole ramp on vegetation — and auto-stretch takes the
  2nd–98th percentile of the index rather than of any band.
- Each mode keeps its own settings. Switching single → RGB → index → single
  returns to the band, the composite and the index you left.
- Index values live beside the band arrays in the raw-data map; only the
  summary numbers reach the registry. A 4000×4000 index is 64 MB of
  Float32Array and has no business in a reactive store.

Indices need at least four bands (five for NDBI), so index mode is disabled
for single-band files and each index that the file cannot support is shown
greyed out with the band count it needs, rather than hidden.

## What Phase 6 adds

A swipe comparison of two rasters: one map, both layers on it, each clipped
to its side of a divider.

- **The clip is a scissor rectangle in screen space.** A custom layer drawn
  immediately before each raster sets `gl.scissor`, and one immediately after
  clears it, so MapLibre draws that raster only on its side. The rectangle is
  read fresh every frame, which is what keeps the divider still while the map
  moves underneath it.
- **Nothing is synchronised, because nothing is apart.** Both rasters are
  image sources on the one map, so pan and zoom move them together by
  construction — there is no second map to keep in step, and no frame where
  the two can disagree. Dragging the divider changes one number; no pixels are
  touched on the CPU and no image is re-encoded.
- **Each side keeps its own render settings.** They are the layers' own, held
  in the registry since Phase 4, so NDVI on the left against true colour on
  the right is a comparison the app will make if that is what you ask for.
  Comparing two dates fairly usually means the same mode and the same display
  range on both sides, which is the user's call, not the app's.
- **The divider is a DOM overlay**, not map content: a 2 px white line with a
  dark hairline either side so it reads against bright and dark imagery alike,
  a small round grip, and the position in per cent beside it. Drag updates are
  coalesced to one per animation frame; arrow keys move it by 1%, shift-arrows
  by 10%, double-click re-centres.
- **Entering compare shows the two chosen rasters and hides any others**, and
  leaving puts every raster's visibility back as it was. Removing a layer that
  is being compared ends the comparison rather than leaving half a map
  clipped.

### Why not two maps

The usual swipe control runs two map instances and copies the transform from
one to the other every frame. That is where the jitter in those controls comes
from: the copy lands a frame late during a flick or a pinch. With one map the
question does not arise, and the cost is that clipping has to be done inside
the renderer rather than with CSS on a second canvas.

## What Phase 7 adds

The analysis console: pick inputs, pick an operation, get a result as a layer
and a readout of how it was computed.

- **spatial-ops.js** wraps Turf for buffer, intersect, centroid and distance,
  and computes zonal statistics itself. What it adds to Turf is the reporting
  around it: which features could not be handled and why, how many pairs were
  measured, how many pixels were tested.
- **Zonal statistics** summarise raster values inside each polygon — mean,
  count, min, max and population standard deviation, by Welford's method so
  the variance does not lose its digits to a difference of large numbers. A
  pixel belongs to a zone **when its centre falls inside the polygon**: no
  partial pixels, no area weighting. Nodata and NaN are counted separately
  and left out, so a zone over the border reports a count of zero rather than
  a mean of nothing.
- **The containment test is written here rather than called per pixel.** Turf's
  `booleanPointInPolygon` over a few million pixels is seconds of work for
  something even-odd ray casting does in a dozen lines — and ray casting gives
  holes for free.
- **Zones over a projected raster are reprojected onto its grid**, so a zone
  drawn in WGS 84 over a Web Mercator raster still selects the right pixels.
  If the raster's CRS cannot be projected here, the operation says so rather
  than sampling the wrong ground.
- **Results are attached, not just displayed**: `zonal_mean`, `zonal_count`,
  `zonal_min`, `zonal_max` and `zonal_std` become attributes of the zones
  layer, so they sort in the attribute table, drive symbology and leave in an
  export.
- **An index can be the source.** NDVI computed in the EO Explorer appears in
  the values list, so zonal NDVI per field is one run. Indices are offered
  only once computed: this panel will not guess which band is NIR.
- **Result layers are layers.** Every operation that makes geometry adds one
  to the registry, drawn dashed in a colour the palette never issues, and it
  can be inspected, validated, restyled, exported or removed like anything
  loaded from a file. Each carries what made it in `metadata.derived`.
- **Operations that cannot run say what is missing** — "needs 2 polygon
  layers — 1 loaded" — rather than failing when pressed.

### Correctness of zonal statistics

"Looks about right" is not a test for this one, so the fixture generator works
the answer out the long way, from the arrays the GeoTIFF was written from, and
writes it to [`fixtures/zonal-reference.md`](fixtures/zonal-reference.md):
every zone's pixel block, how many pixels it holds, how many are valid, and
the mean, min, max and standard deviation of band 4 and of NDVI.

The zones are whole blocks of pixels, so which pixels are inside is a matter
of counting rather than of rounding — a pixel centre sits at a half-pixel
offset and can never land on a zone boundary. The app reproduces every figure
in that table exactly, including the `nodata-edge` zone, where 100 pixels fall
inside the polygon and only 36 carry data.

That test earned its keep: it caught the raster's nodata sentinel being
applied to index values, where 0 means bare ground rather than no data. One
NDVI pixel in the vegetation zone was exactly 0 and was being dropped.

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
    raster-loader.js      GeoTIFF parsing, band statistics, placement
    ingest.js             routes an uploaded file to the right loader
    crs-utils.js          detectCRS, checkAxisSwap, reproject, swapAxes, bbox
    spectral-indices.js   NDVI / NDWI / NDBI over typed arrays, with statistics
    spatial-ops.js        buffer, intersect, centroid, distance, zonal stats
  map/
    map-manager.js        the only module that talks to MapLibre — and the
                          only one that knows the divider exists
  ui/
    panel-data-explorer.js    functional
    panel-integrity.js        functional — runner + diagnostic readout
    panel-eo-explorer.js      functional — bands, composites, indices
    panel-spatial-analysis.js functional — the analysis console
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
| `eo-4band-256.tif` | 4-band 256×256 GeoTIFF over Rome, WGS 84, nodata border, saturated outliers; bands differentiated so NDVI and NDWI mean something |
| `eo-4band-256-summer.tif` | the same extent three months on and dry, for the swipe comparison |
| `eo-6band-192.tif` | the same scene with SWIR, for NDBI and the Agriculture preset |
| `eo-singleband-256.tif` | single-band 256×256 GeoTIFF over west London |
| `eo-webmercator-128.tif` | 3-band EPSG:3857 GeoTIFF, for the reprojected-placement path |
| `rome-zones.geojson` | five zones snapped to the Rome raster's pixel grid, including one over the nodata border and one off the raster entirely |
| `analysis-parcels-a.geojson` | two polygons; `parcel-1` overlaps `plot-x` |
| `analysis-parcels-b.geojson` | two polygons; `plot-y` overlaps nothing |
| `rome-sites.geojson` | four points inside the raster extent, for buffer and distance |
| `zonal-reference.md` | the zonal answer worked out independently, for checking the app against |

The GeoTIFFs are written byte by byte by `make-fixtures.py` — header, IFD tags
and pixels — so no GDAL or rasterio is needed to regenerate them. Two more are
generated on demand, and git-ignored because of their size:

```powershell
python fixtures/make-fixtures.py --oversize-raster fixtures/oversize-4200.tif --over-cap-raster fixtures/over-cap-51mb.tif
```

The first is 4200×4200 px, for the soft-limit path; the second is 51 MB, for
the rejection path.

For the size cap, pass `--big <path>` to write a >25 MB GeoJSON.

The synthetic scene is built for band maths: vegetation reads NDVI ≈ 0.68,
bare soil ≈ 0.03, water ≈ −0.54, and water reads NDWI ≈ 0.66 against −0.53
over vegetation. In the six-band file the built block reads NDBI ≈ 0.19 and
vegetation ≈ −0.42. The summer file is the same ground with the crops
senesced and the river low: vegetation NDVI drops to ≈ 0.33 and water NDWI to
≈ 0.48, while the built block is unchanged — a control that should look
identical on both sides of the swipe.

## Next

The feature phases are done. What is left is polish: anything that is not yet
told plainly, and the parts that still assume more than the data says.
