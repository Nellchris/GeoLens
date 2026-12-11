# GeoLens

**See what your geodata is made of — entirely in the browser.** Load vector and
raster data, find out whether it is actually sound, style it, compute band
maths over it, swipe one date against another, and run spatial analysis
against it — with no server, no build step and no upload. Every file you open
is parsed, rendered and analysed on your own machine; nothing is sent
anywhere.

![GeoLens on opening: the wordmark, a one-line description and a drop zone, with the four panels listed beneath](docs/screenshots/landing.jpg)

**Live:** not yet published — this repository has no remote. Push it to
GitHub and turn Pages on (two steps, in [Deploying](#deploying)); the site is
then served at `https://<user>.github.io/<repo>/`, which is worth pasting back
over this line. Everything works from the static files as they are, so cloning
and opening it locally needs nothing installed either.

---

## Why it exists

Most browser GIS tools either hide the awkward parts of spatial data or assume
you already know them. GeoLens takes the opposite position: when a file is
wrong, it should say what is wrong, where, and how sure it is. When it computes
something, it should show the method and the numbers that went into it. The
interface is built to read like an instrument panel rather than a dashboard —
dense, quiet, and specific.

## What it does

### Data Explorer — load, inspect, style, export

![The Data Explorer: layer list, summary instrument and attribute table beside the map](docs/screenshots/data-explorer.jpg)

Drag in GeoJSON, a zipped Shapefile, delimited text with lat/lon columns, or a
GeoTIFF. Each layer joins a registry shared by every panel; nothing is ever
loaded twice. The attribute table is dense and sortable, with types inferred
per field and nulls counted. Symbology applies as you change it — no Apply
button — in a single colour or by category, and the styled layer exports back
out as GeoJSON or CSV.

- Formats: `.geojson` `.json` `.zip` (Shapefile) `.csv` `.tsv` `.txt` `.tif` `.tiff` `.geotiff`
- 25 MB cap for vector, 50 MB for raster, both checked before a byte is parsed
- Sorting is type-aware: `10` sorts after `9`, not between `1` and `2`

### Integrity — the checks most tools skip

![The Integrity panel: CRS readout, error counts and the issue list](docs/screenshots/integrity.jpg)

A flight-instrument reading of a layer's coordinate reference system and
geometry. The CRS block states the code, how confident the detection is and
why; the counters split errors, warnings and notes; each issue names the
feature, the coordinate and what is wrong with it. Clicking an issue flies the
map to it and marks the exact vertex.

What it finds: self-intersections (bowties), unclosed rings, duplicate and
near-duplicate vertices, null and empty geometry, mixed geometry types,
coordinates outside the declared CRS, suspect axis order, and ring winding
against RFC 7946.

**Axis order is reported honestly.** A layer whose coordinates all fall within
±90° on both axes cannot be proved either way from the numbers, and GeoLens
says so rather than guessing. Where a swap *is* provable — Japanese cities at
(35, 139) written as (139, 35) — it says that instead, and offers the fix.

**Fix & Export** repairs what can be repaired without inventing data — closing
rings, dropping duplicate vertices, swapping proven axes — writes the result
out, and replaces the layer in the registry so every other panel sees the
repaired version. Issues that need a human decision are listed and left alone.

### EO Explorer — bands, composites, indices, dates

![The EO Explorer: NDVI over a synthetic Rome scene, with the index legend](docs/screenshots/eo-explorer.jpg)

GeoTIFFs load with their band statistics, nodata value, pixel size and CRS
read off the file. Render a single band greyscale, three bands as an RGB
composite (with True Colour, False Colour NIR and Agriculture presets), or an
index.

**Spectral indices** — NDVI, NDWI and NDBI — are computed over the raw typed
arrays, not over the rendered pixels. Division by zero yields NaN rather than
a plausible-looking number, nodata propagates, and the result block reports
the valid pixel count alongside the mean, so a figure computed over a third of
the scene cannot pass for one computed over all of it. NDBI is offered only
when the file has a SWIR band; otherwise it is greyed with the reason.

Stretching is explicit: a 2–98% auto-stretch, a full-range reset, or hand-set
limits. On NDVI the diverging ramp keeps white pinned to zero whatever the
display range, so the sign of a pixel stays readable after stretching.

#### Comparing two dates

![Swipe comparison: May and July NDVI either side of the divider](docs/screenshots/compare.jpg)

Two rasters over the same ground, one divider, a 2 px line with a numeric
readout. Each side keeps its own render settings — band selection, stretch,
index — so you can put May's NDVI against July's, or true colour against an
index, and the sides stay labelled.

**Why not two maps.** Two MapLibre instances means synchronising camera state
across two render loops, and every sync bug shows up as a visible tear. GeoLens
uses one map with both rasters as sources on it, and clips them in screen
space with `gl.scissor` from a pair of custom layers that sandwich the raster.
Pan and zoom are then inherently in step, because there is only one camera.

### Spatial Analysis — a console, not a wizard

![Zonal statistics per zone against a computed NDVI](docs/screenshots/spatial-analysis.jpg)

Pick inputs, pick an operation, read the result. Buffer, intersect, centroid
and distance run through Turf; zonal statistics are computed here. Operations
that cannot run say what is missing — "needs 2 polygon layers — 1 loaded" —
rather than failing when pressed.

Every operation that makes geometry adds a layer to the registry, drawn dashed
in a colour the palette never issues, and that layer behaves like any other:
inspect it in the table, validate it in Integrity, restyle it, export it,
remove it. Each carries what made it in `metadata.derived`.

**Zonal statistics** summarise raster values inside each polygon — mean, count,
min, max and population standard deviation, accumulated by Welford's method so
the variance does not lose its digits to a difference of large numbers.

- A pixel belongs to a zone **when its centre falls inside the polygon**. No
  partial pixels, no area weighting.
- Containment is even-odd ray casting written for this purpose: a Turf call per
  pixel is seconds of work for something a dozen lines do in milliseconds, and
  ray casting gives polygon holes for free.
- Nodata and NaN are counted separately and excluded, so a zone over a border
  reports a count rather than a quietly wrong mean.
- Zones over a projected raster are reprojected onto its grid, so a zone drawn
  in WGS 84 over a Web Mercator raster still selects the right pixels.
- `zonal_mean`, `zonal_count`, `zonal_min`, `zonal_max` and `zonal_std` become
  attributes of the zones layer — they sort in the table, drive symbology, and
  leave in an export.
- A computed index can be the source, so zonal NDVI per field is one run.

## The interface

The layer list sits in the shell rather than in a panel, so whatever you are
doing — validating, rendering, analysing — the layers are in front of you, with
their colour, their type, a thumbnail of what a raster currently looks like,
and the verdict Integrity reached on them. Hiding, zooming to and removing a
layer are one click from anywhere.

Each panel says what it is for on its tab, and the tabs track what is loaded:
with only vectors open the EO Explorer is dimmed and marked *needs raster*;
with only a GeoTIFF, the three vector panels are marked *needs vector*. A
dimmed tab still opens — it explains what it would need — but at a glance the
tools that can do something right now are the bright ones. Spatial Analysis
makes the same distinction inside itself, separating **vector operations**
from **raster × vector**, and greying the group that cannot run with the
reason on the header.

Secondary controls — per-band statistics, stretch sliders, export options —
start collapsed, so the first thing in each panel is the thing you came for.

Adding more data never means hunting: **+ Add Layer** sits in the layer list
header in every panel, and the map takes a dropped file at any time, not only
on the landing. Backing out is just as plain — **Fit All** beside the zoom
controls when a zoom has gone too far, **Exit compare** on the map itself,
a dismiss on any result, **Clear All** (which asks twice) to start the session
again, and a collapse toggle that folds the sidebar to a rail of marks when
the map deserves the room.

The interface has a light theme as well as the dark one, chosen separately
from the basemap — a light panel over a dark ground is a reasonable thing to
want — and the choice survives a reload.

![GeoLens in its light theme, with the zonal_* fields written back onto the zones layer](docs/screenshots/light-theme.jpg)

Nothing happens silently. A parse shows a sweep and then a success block naming
the layer and its feature count; an operation shows what it is computing and
how long it took; an export and a removal each leave a brief confirmation; a
new layer fades up on the map rather than snapping on, so you can see where it
landed.

On a narrow map area — a split pane, an iframe, a phone — the landing shrinks
to fit rather than overflowing: a smaller wordmark, tighter copy, the panel
list in one column, and the drop zone still the largest thing on it. It is a
container query on the map area, so it responds to the room left by the
sidebar rather than to the width of the window.

## Correctness

Two places in this build would be easy to get subtly wrong and impossible to
spot by eye. Both are checked against a reference computed independently of the
code under test.

**Zonal statistics.** `fixtures/make-fixtures.py` works the answer out the long
way, from the same arrays the GeoTIFF is written from, and publishes it as
[`fixtures/zonal-reference.md`](fixtures/zonal-reference.md): each zone's pixel
block, how many pixels it holds, how many are valid, and the mean, min, max and
standard deviation of band 4 and of NDVI. The zones are whole blocks of pixels,
so which pixels are inside is a matter of counting rather than of rounding — a
pixel centre sits at a half-pixel offset and can never land on a boundary. The
app reproduces every figure exactly, including the `nodata-edge` zone, where
100 pixels fall inside the polygon and only 36 carry data.

That test earned its keep. It caught the raster's nodata sentinel being applied
to *index* values, where 0 means bare ground rather than missing data: one NDVI
pixel in the vegetation zone was exactly 0 and was being silently dropped.
Nothing on screen looked wrong.

**Geometry validation.** Every defect in `fixtures/integrity-broken.geojson` is
planted deliberately, one per feature, and the panel is checked against the
list — including the ones it must *not* claim, like an axis swap that the
coordinates cannot prove.

## Demo: real-world testing

Fixtures are built to be caught. The point of this section is the opposite: two
datasets with the kind of mess that accumulates in a working survey — written
by `fixtures/make-fixtures.py`, so anyone can reproduce the run — plus the
raster path end to end. Everything below is what the app actually reported.

### A vegetation survey with real-world mess

[`fixtures/niger-vegetation-sample.geojson`](fixtures/niger-vegetation-sample.geojson)
— 50 features from the Tillabéri region: 31 polygon plots, 12 point
observations, 5 transects and 2 commune roll-ups, with gaps where the field
sheets were incomplete, four plots digitised with crossing edges, one ring left
open, and one plot whose coordinates were typed the way a person says them:
latitude first.

Dropped on the map and opened in **Integrity**:

```
5 ERRORS   1 WARNING   2 NOTES        50 features / 45 clean / 2.3 ms

ERRORS     SELF INTERSECTION   F4    1 self-intersection in this Polygon.  2.32250, 13.29750
           SELF INTERSECTION   F11   1 self-intersection in this Polygon.  2.43250, 13.38750
           SELF INTERSECTION   F19   1 self-intersection in this Polygon.  1.99250, 13.56750
           UNCLOSED RING       F22   The exterior ring does not return to its first position.
           SELF INTERSECTION   F26   1 self-intersection in this Polygon.  2.10250, 13.65750
WARNINGS   MIXED GEOMETRY TYPES      The layer mixes polygon, point, line geometry.
NOTES      CRS ASSUMED               No CRS member — RFC 7946 defines GeoJSON as WGS 84.
           AXIS ORDER UNVERIFIABLE   Every coordinate falls within ±90° on both axes.
```

Every planted defect, located by feature index and by coordinate. **Fix &
Export** offered exactly one repair — `close 1 ring` — and wrote a 50-feature
file with F22's exterior ring closed and nothing else touched; it does not
offer to "fix" a self-intersection, because which way to untangle a bow-tie is
a decision about the data, not about the file.

The Data Explorer's attribute profile separates two things most viewers merge:

| field | type | null | uniq |
| --- | --- | ---: | ---: |
| `plot_id` | string | 0 | 50 |
| `veg_class` | string | 2 | 8 |
| `cover_pct` | number | 9 | 39 |
| `surveyed` | string | 3 | 26 |
| `observer` | string | 9 | 3 |
| `ndvi_mean` | number | 12 | 34 |

`ndvi_mean` is null 12 times because the 12 point observations never carried
the field at all, while `observer` is null 9 times because the value is an
empty string. Both count as missing, and the panel says so under the table
rather than leaving you to guess which kind you have.

**What it did not catch, and why.** The swapped plot is in there — `TLB-031`,
written as 13.52 E, 2.21 N instead of 2.21 E, 13.52 N — and Integrity does not
name it. It cannot: both numbers are inside ±90° on both axes, so nothing in
the coordinates proves which order was meant, and the panel says exactly that
in `AXIS ORDER UNVERIFIABLE` rather than guessing. What it does do is make the
damage impossible to miss — the layer summary reads `EXTENT X 1.86000 …
13.57000` where 49 of the 50 features span 0.7°, and the map draws one plot
1,200 km away in the Congo basin. A heuristic that flagged this would have to
flag every legitimately wide dataset too. The honest answer is the one the
panel gives: here is the extent, here is why the order cannot be confirmed.

### A multi-band raster, and whether the numbers mean anything

`fixtures/eo-4band-256.tif` through **EO Explorer**, NDVI from bands 4 and 3:

```
NDVI    mean 0.094    range −0.544 … 0.682    61,504 valid px    4,032 excluded
```

Then zonal statistics against `fixtures/rome-zones.geojson`, NDVI over five
polygons — the test being not whether it runs but whether the result is
physically sensible:

| zone | px | mean | min | max | does that make sense? |
| --- | ---: | ---: | ---: | ---: | --- |
| `vegetation` | 484 | **0.662** | 0.000 | 0.682 | healthy canopy sits 0.6–0.9 ✓ |
| `nodata-edge` | 36 | 0.034 | 0.032 | 0.035 | bare ground, near zero ✓ |
| `urban-block` | 400 | −0.023 | −0.024 | −0.022 | built surfaces sit at or just below 0 ✓ |
| `river-reach` | 400 | −0.054 | −0.543 | 0.035 | water is negative ✓ |
| `off-raster` | 0 | — | — | — | outside the raster: counted, not invented |

Water negative, built surfaces at zero, canopy at two-thirds — the ordering is
the one the physics requires, and the figures match
[`fixtures/zonal-reference.md`](fixtures/zonal-reference.md) to the digit. The
`nodata-edge` zone holds 100 pixels of which 36 carry data, and only those 36
are averaged. `off-raster` returns no value rather than a zero, and the
headline says `4 of 5 zones measured` instead of quietly reporting five.

### 1,200 features, and whether the table still works

[`fixtures/sahel-plots-1200.geojson`](fixtures/sahel-plots-1200.geojson) — 1,200
monitoring plots across 28 communes, 239 KB.

- **Integrity:** `0 errors / 0 warnings / 1,200 features / 1,200 clean / 6 ms`,
  and *Fix & Export* correctly reads `Nothing to fix`.
- **Pagination:** 24 pages of 50, `1–50 of 1,200` … `1,151–1,200 of 1,200`;
  jumping to page 13 lands on `601–650 of 1,200`. Below 500 features the table
  is not paginated at all, so the controls appear only when they are useful.
- **Sorting:** ascending, descending, then back to file order on the third
  click, on numeric and on text fields alike, and the page you are on follows
  the sort rather than resetting.
- **Categorical symbology on 28 values:** the palette holds 12, so the panel
  draws 12 swatches and says so — `28 distinct, 684 features in other` —
  instead of recycling colours until two communes look identical.

Measured in this browser: 39 ms to parse the file, 17 ms to build the 28-way
categorisation, and 0.1–0.2 s to re-render a page of 50 rows after a sort or a
page jump. The auto-chosen category field was `revisit`, a boolean — the
heuristic prefers complete fields with few values, and with no nulls anywhere
the two-value field wins. One click moves it to `veg_class`; a better default
would weigh how *interesting* a field is, which the profile cannot know.

## Run it

Any static server pointed at the repository root:

```powershell
python tools/devserver.py 5173
```

Then open <http://localhost:5173/src/index.html>. ES modules need HTTP, so
opening `index.html` from the filesystem will not work. The bundled server is
`http.server` plus `Cache-Control: no-store`, without which the browser serves
stale copies of edited modules.

There is no install step, no `node_modules` and no build. Every dependency
comes from a CDN at run time.

## Architecture

```
src/
  index.html              shell: sidebar + map, CDN dependencies, Tailwind config
  theme.css               the palette as custom properties, and control styling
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
    icons.js                  the drawn marks, and the wordmark
    parts.js                  markup the panels share (empty states)
    landing.js                the front door, and the map as a drop target
    layer-list.js             the layer list, once, for all four panels
    panel-data-explorer.js    load, table, symbology, export
    panel-integrity.js        runner + diagnostic readout
    panel-eo-explorer.js      bands, composites, indices, comparison
    panel-spatial-analysis.js the analysis console
```

**The registry is the spine.** `$store.app.layers` is the single source of
truth. Panels mutate it through `addLayer` / `removeLayer` / `updateLayerStyle`
and the rest; the map manager subscribes to the resulting events and renders off
them. No panel talks to the map directly, and no panel keeps its own copy of a
layer — which is why a file loaded in one panel is immediately usable in all
four, and why removing it anywhere removes it everywhere.

Each layer:

```js
{
  id, name,
  type: 'vector' | 'raster',
  data,        // parsed GeoJSON
  metadata: { crs, bbox, featureCount, geometryTypes, format, fileName,
              fileSize, positions, propertyKeys, warnings, derived, ... },
  visible,
  style: {                      // symbology — edited by the Data Explorer
    mode: 'single' | 'categorical',
    color, categoryField, categories: [{ value, color, count }],
    otherColor, outlineColor, opacity, strokeWidth, fillEnabled, pointRadius,
    dashed
  },
  render: { ... }               // rasters only: mode, bands, stretch, index
}
```

Large payloads are kept out of Alpine's reactive proxy: use
`store.layerData(id)` when you need to walk a whole FeatureCollection or a band
array, and `layer.data` only for identity. Panels own their markup —
`template()` is injected into the panel's sidebar mount point during
`alpine:init`, before Alpine walks the DOM.

## Design

The wordmark sets the name in two weights with a lens in place of the "o" —
the only place the accent appears in the mark. It is used in the sidebar
header and on the landing, at the same definition, sized in `em`.

The visual language is a dark instrument panel: a cool graphite ground that
stays out of the way of map colour, one teal accent that means *live, selected,
yours to change*, and a warm gold that means *look at this* without shouting.
Values are monospace and tabular everywhere, so columns of numbers line up
whatever the digits are; labels are small, uppercase and widely tracked, so
they read as instrument legends rather than as prose.

Every colour in the app resolves to a custom property in
[`src/theme.css`](src/theme.css) — including Tailwind's, whose palette is built
from the same variables in the config block, so `bg-ink-800/90` and
`rgb(var(--gl-ink-800) / 0.9)` are the same colour by construction. Severity
colours are tuned into the same family rather than taken raw, because a pure
red beside a muted palette reads as a bug in the page.

Teal is deliberately absent from the eight colours handed to layers: the
interface owns that hue, and a layer drawn in it would blur what the accent
means.

Marks are drawn for this app rather than taken from an icon library, on one
grid and one stroke weight: spectral bands for the EO Explorer, two areas
meeting for Spatial Analysis, a shield for Integrity. Type is ranked so that
values come first — a reading is larger and brighter than the label that frames
it — and section headers carry their weight in a background step and an edge
mark that lights only while the section is open.

Controls are restyled rather than left to the browser — hairline slider tracks
with a machined thumb, chevrons drawn in CSS, focus rings in the accent, no
spinner buttons on numeric fields. The map is edge to edge, framed by an inset
vignette and two corner ticks rather than by a border, over a dark basemap
chosen so that a 2 px line in the qualitative palette reads at a glance.

## Dependencies (all CDN, no bundler)

| | |
| --- | --- |
| [MapLibre GL JS](https://maplibre.org/) 4.7.1 | map rendering, sources, custom WebGL layers |
| [Turf.js](https://turfjs.org/) 7.1.0 | buffer, intersect, centroid, distance, area |
| [proj4js](http://proj4js.org/) 2.12.1 | CRS detection and reprojection |
| [geotiff.js](https://geotiffjs.github.io/) 2.1.3 | GeoTIFF parsing and geo-keys |
| [shpjs](https://github.com/calvinmetcalf/shapefile-js) 4.0.4 | zipped Shapefile reading |
| [PapaParse](https://www.papaparse.com/) 5.4.1 | delimited text |
| [Alpine.js](https://alpinejs.dev/) 3.14.8 | reactivity and the store |
| [Tailwind CSS](https://tailwindcss.com/) 3.4.16 | utility classes, via the play CDN |

Basemaps are Esri's keyless canvas and imagery tiles and OpenStreetMap, each
carrying its own attribution.

The Tailwind play CDN compiles in the browser, which is the right trade for a
no-build project but costs a few hundred milliseconds on first paint; a built
stylesheet is the swap to make if that ever matters.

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
| `niger-vegetation-sample.geojson` | 50 survey features with the mess of a real dataset: four self-intersections, an open ring, missing values of both kinds, one plot typed latitude-first |
| `sahel-plots-1200.geojson` | 1,200 points across 28 communes: pagination, sorting at size, and a categorical field wider than the palette |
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
the rejection path. For the vector size cap, pass `--big <path>` to write a
>25 MB GeoJSON.

The synthetic scene is built for band maths: vegetation reads NDVI ≈ 0.68,
bare soil ≈ 0.03, water ≈ −0.54, and water reads NDWI ≈ 0.66 against −0.53
over vegetation. In the six-band file the built block reads NDBI ≈ 0.19 and
vegetation ≈ −0.42. The summer file is the same ground with the crops senesced
and the river low: vegetation NDVI drops to ≈ 0.33 and water NDWI to ≈ 0.48,
while the built block is unchanged — a control that should look identical on
both sides of the swipe.

## Deploying

This repository has no remote yet. Everything Pages needs is already in
place — the workflow, the root redirect and `.nojekyll` — so publishing is
three commands and one settings click.

```powershell
gh repo create GeoLens --public --source . --remote origin --push
```

Or, without the `gh` CLI: create an empty repository on GitHub, then

```powershell
git remote add origin https://github.com/<user>/GeoLens.git
```

```powershell
git push -u origin main
```

Then, in the repository's *Settings → Pages*, set the source — see the two
routes below. The first deploy takes a minute or two; the URL is
`https://<user>.github.io/GeoLens/`, and the Actions route prints it in the
run summary. Paste it over the **Live:** line at the top of this file so the
link works for anyone who lands here.

The site is static, so GitHub Pages needs no build. Either route works:

**From a branch** — repository *Settings → Pages → Build and deployment →
Deploy from a branch*, branch `main`, folder `/ (root)`. The root
`index.html` forwards to `src/`, and `.nojekyll` keeps Pages from running the
files through Jekyll.

**From Actions** — the workflow in
[`.github/workflows/pages.yml`](.github/workflows/pages.yml) publishes the
repository as-is on every push to `main`. Choose *GitHub Actions* as the source
in the same settings page.

Either way the whole repository is published, so the fixtures are reachable
from the deployed site and anyone can try the app without a file of their own.

Nothing about the app changes when deployed: there is no API, no key and no
origin requirement. Every dependency is a public CDN, and file loading is
`FileReader` and `fetch` against blob URLs, which work the same on
`localhost` and on `github.io`.

## What it is not

Honest limits, so the next person does not discover them the hard way:

- **Rasters are rendered whole, not tiled.** The ceiling is about 4000×4000 px,
  and the app says so before it tries. Above that it needs a tiling strategy and
  a worker, which is a different piece of engineering.
- **Analysis is planar.** Buffer and distance use Turf's great-circle maths, but
  intersect and area are computed on coordinates as given, so results drift at
  high latitudes and across the antimeridian.
- **Zonal statistics are O(pixels in bbox × polygons).** Fine for the file sizes
  the app accepts; it warns before a run that will be slow and refuses one that
  would hang the tab.
- **Projection support is whatever proj4 can resolve** from the file's own
  geo-keys. A raster in a CRS proj4 cannot build is placed with a warning rather
  than silently misplaced.
- **One session, no persistence.** Closing the tab loses the layers. That is a
  deliberate consequence of having no backend, not an oversight.
