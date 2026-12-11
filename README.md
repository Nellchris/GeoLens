# GeoLens

**Live: https://nellchris.github.io/GeoLens/**

GeoLens is a geospatial workbench that runs entirely in the browser. Load
vector or raster data and it will tell you what the file is actually made of —
geometry defects, coordinate reference system, attribute completeness — then
let you style it, compute spectral indices over it, and run spatial analysis
against it. It is built for people who need to interrogate a dataset rather
than just look at it: geospatial students checking their own work,
researchers triaging a file before it enters a pipeline, and anyone who wants
to see the method alongside the number. Nothing is uploaded anywhere; every
file is parsed and analysed on your own machine.

![GeoLens on opening: the wordmark, a one-line description and a drop zone, with the four panels listed beneath](docs/screenshots/landing.jpg)

## What It Does

- Upload GeoJSON, Shapefile, CSV, or GeoTIFF — all parsed client-side
- Geometry validation: self-intersections, unclosed rings, duplicate vertices, axis-order detection
- Attribute table with sorting, pagination, and bidirectional map selection
- Categorical symbology with a per-value palette and an explicit "other" bucket
- Multi-band raster viewing with RGB composites and false-colour presets
- Spectral indices: NDVI, NDWI, NDBI with diverging colour ramps
- Swipe comparison between two raster dates
- Spatial operations: buffer, intersect, centroid, distance
- Zonal statistics: raster × vector overlay
- Dark and light themes
- Runs entirely in the browser — no server, no account, no data leaves your machine

## Built With

- MapLibre GL JS
- Alpine.js
- Turf.js
- geotiff.js
- proj4js
- Tailwind CSS

## Limitations

- 25 MB vector / 50 MB raster file size caps (browser memory)
- Rasters above 4000×4000 are downsampled for preview
- No temporal analysis or time-series support
- CRS detection is best-effort — some axis-order ambiguities can't be resolved automatically
- Intersect and area are planar, so results drift at high latitudes

## Future Work

- Cloud-optimised GeoTIFF (COG) streaming for large rasters
- Vector tile rendering for datasets above 10k features
- Graduated symbology on a numeric field
- Geoprocessing history and undo
- Custom colour ramp editor
