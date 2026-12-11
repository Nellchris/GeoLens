#!/usr/bin/env python3
"""Generate the Phase 1 test fixtures.

    python make-fixtures.py                  # small fixtures into this folder
    python make-fixtures.py --big <path>     # also write a >25 MB GeoJSON there

The shapefile is written from raw bytes (ESRI shapefile + dBase III + .prj),
so no GDAL/pyshp is needed.
"""
import argparse, datetime, json, os, struct, zipfile

HERE = os.path.dirname(os.path.abspath(__file__))

# ── 1. mixed-geometry GeoJSON (central London) ───────────────────────────────
MIXED = {
    "type": "FeatureCollection",
    "features": [
        {"type": "Feature",
         "properties": {"name": "Hyde Park", "kind": "park", "area_ha": 142},
         "geometry": {"type": "Polygon", "coordinates": [[
             [-0.1757, 51.5073], [-0.1527, 51.5128], [-0.1497, 51.5075],
             [-0.1663, 51.5024], [-0.1757, 51.5073]]]}},
        {"type": "Feature",
         "properties": {"name": "Regent's Park", "kind": "park", "area_ha": 166},
         "geometry": {"type": "Polygon", "coordinates": [[
             [-0.1700, 51.5240], [-0.1460, 51.5265], [-0.1440, 51.5320],
             [-0.1620, 51.5345], [-0.1760, 51.5290], [-0.1700, 51.5240]]]}},
        {"type": "Feature",
         "properties": {"name": "Thames reach", "kind": "river"},
         "geometry": {"type": "LineString", "coordinates": [
             [-0.2200, 51.4720], [-0.1800, 51.4860], [-0.1400, 51.4890],
             [-0.1180, 51.5070], [-0.0780, 51.5080], [-0.0300, 51.5060],
             [0.0050, 51.5020]]}},
        {"type": "Feature",
         "properties": {"name": "Camden", "kind": "district"},
         "geometry": {"type": "MultiPolygon", "coordinates": [[[
             [-0.1480, 51.5380], [-0.1280, 51.5400], [-0.1250, 51.5470],
             [-0.1460, 51.5460], [-0.1480, 51.5380]]]]}},
        {"type": "Feature",
         "properties": {"name": "St Paul's", "kind": "landmark"},
         "geometry": {"type": "Point", "coordinates": [-0.0984, 51.5138]}},
        {"type": "Feature",
         "properties": {"name": "Tower Bridge", "kind": "landmark"},
         "geometry": {"type": "Point", "coordinates": [-0.0754, 51.5055]}},
    ],
}

# ── 2. CSV with lat/lon ──────────────────────────────────────────────────────
CSV_ROWS = [
    ("station_id", "name", "latitude", "longitude", "elevation_m"),
    ("GB-EDI", "Edinburgh", "55.9533", "-3.1883", "47"),
    ("GB-GLA", "Glasgow", "55.8642", "-4.2518", "40"),
    ("GB-NCL", "Newcastle", "54.9783", "-1.6178", "40"),
    ("GB-LDS", "Leeds", "53.8008", "-1.5491", "62"),
    ("GB-MAN", "Manchester", "53.4808", "-2.2426", "38"),
    ("GB-LIV", "Liverpool", "53.4084", "-2.9916", "70"),
    ("GB-BHM", "Birmingham", "52.4862", "-1.8904", "140"),
    ("GB-CDF", "Cardiff", "51.4816", "-3.1791", "9"),
    ("GB-BRS", "Bristol", "51.4545", "-2.5879", "11"),
    ("GB-LON", "London", "51.5072", "-0.1276", "11"),
    ("GB-SOU", "Southampton", "50.9097", "-1.4044", "7"),
    ("GB-PLY", "Plymouth", "50.3755", "-4.1427", "25"),
    ("GB-BAD", "Bad row (no coords)", "", "", "0"),
    ("GB-OOR", "Out of range", "951.0", "-1.0", "0"),
]

# ── 3. point shapefile (German cities), written from raw bytes ───────────────
SHP_POINTS = [
    ("Berlin", 13.4050, 52.5200, 3645000),
    ("Hamburg", 9.9937, 53.5511, 1841000),
    ("Munich", 11.5820, 48.1351, 1472000),
    ("Cologne", 6.9603, 50.9375, 1086000),
    ("Frankfurt", 8.6821, 50.1109, 753000),
    ("Stuttgart", 9.1829, 48.7758, 634000),
    ("Dresden", 13.7373, 51.0504, 556000),
    ("Leipzig", 12.3731, 51.3397, 593000),
]
PRJ = ('GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",'
       '6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],'
       'UNIT["Degree",0.0174532925199433]]')


# ── 4. Phase 2 integrity fixtures ────────────────────────────────────────────
# Each feature below is deliberately broken in exactly one way, so the panel's
# findings can be checked one for one.
BROKEN = {
    "type": "FeatureCollection",
    "features": [
        {"type": "Feature",
         "properties": {"name": "Clean square", "expect": "no findings"},
         "geometry": {"type": "Polygon", "coordinates": [[
             [-0.160, 51.500], [-0.140, 51.500], [-0.140, 51.520],
             [-0.160, 51.520], [-0.160, 51.500]]]}},

        {"type": "Feature",
         "properties": {"name": "Bowtie", "expect": "self-intersection"},
         "geometry": {"type": "Polygon", "coordinates": [[
             [-0.200, 51.500], [-0.180, 51.520], [-0.180, 51.500],
             [-0.200, 51.520], [-0.200, 51.500]]]}},

        {"type": "Feature",
         "properties": {"name": "Unclosed ring", "expect": "unclosed ring"},
         "geometry": {"type": "Polygon", "coordinates": [[
             [-0.120, 51.500], [-0.100, 51.500], [-0.100, 51.520],
             [-0.120, 51.520]]]}},

        {"type": "Feature",
         "properties": {"name": "Duplicate vertices", "expect": "2 duplicate vertices"},
         "geometry": {"type": "Polygon", "coordinates": [[
             [-0.080, 51.500], [-0.080, 51.500], [-0.060, 51.500],
             [-0.060, 51.520], [-0.060, 51.520], [-0.080, 51.520],
             [-0.080, 51.500]]]}},

        {"type": "Feature",
         "properties": {"name": "No geometry", "expect": "null geometry"},
         "geometry": None},

        {"type": "Feature",
         "properties": {"name": "Crossed line", "expect": "line self-intersection"},
         "geometry": {"type": "LineString", "coordinates": [
             [-0.220, 51.480], [-0.180, 51.490], [-0.220, 51.490], [-0.180, 51.480]]}},

        {"type": "Feature",
         "properties": {"name": "Marker", "expect": "no findings"},
         "geometry": {"type": "Point", "coordinates": [-0.1300, 51.4900]}},
    ],
}

# Japanese cities written (lat, lon) instead of (lon, lat). Longitudes near 140
# land in the Y slot, beyond the +/-90 latitude range, which makes the swap
# provable rather than a guess.
SWAPPED = {
    "type": "FeatureCollection",
    "features": [
        {"type": "Feature", "properties": {"name": "Tokyo"},
         "geometry": {"type": "Point", "coordinates": [35.6762, 139.6503]}},
        {"type": "Feature", "properties": {"name": "Osaka"},
         "geometry": {"type": "Point", "coordinates": [34.6937, 135.5023]}},
        {"type": "Feature", "properties": {"name": "Sapporo"},
         "geometry": {"type": "Point", "coordinates": [43.0618, 141.3545]}},
        {"type": "Feature", "properties": {"name": "Fukuoka"},
         "geometry": {"type": "Point", "coordinates": [33.5904, 130.4017]}},
        {"type": "Feature", "properties": {"name": "Kanto box"},
         "geometry": {"type": "Polygon", "coordinates": [[
             [35.40, 139.40], [35.90, 139.40], [35.90, 140.10],
             [35.40, 140.10], [35.40, 139.40]]]}},
    ],
}

# Declared EPSG:27700 (British National Grid) with eastings/northings, so CRS
# detection has metadata to read and projected coordinates to reconcile.
BNG = {
    "type": "FeatureCollection",
    "crs": {"type": "name", "properties": {"name": "urn:ogc:def:crs:EPSG::27700"}},
    "features": [
        {"type": "Feature", "properties": {"name": "Trafalgar Square"},
         "geometry": {"type": "Point", "coordinates": [530034, 180381]}},
        {"type": "Feature", "properties": {"name": "Tower of London"},
         "geometry": {"type": "Point", "coordinates": [533627, 180527]}},
        {"type": "Feature", "properties": {"name": "Greenwich Observatory"},
         "geometry": {"type": "Point", "coordinates": [538820, 177330]}},
        {"type": "Feature", "properties": {"name": "Westminster block"},
         "geometry": {"type": "Polygon", "coordinates": [[
             [529000, 179000], [531000, 179000], [531000, 180500],
             [529000, 180500], [529000, 179000]]]}},
    ],
}

# ── 5. Phase 3 attribute fixtures ────────────────────────────────────────────
# Deliberately ragged: some features lack fields others have, one field mixes
# types, and the numeric column holds values that sort differently as text
# (9 < 10 < 100 numerically, "10" < "100" < "9" as strings).
MIXED_ATTRS = {
    "type": "FeatureCollection",
    "features": [
        {"type": "Feature",
         "properties": {"name": "Shoreditch", "category": "commercial", "population": 1200,
                        "active": True, "code": "007", "rating": 4.5},
         "geometry": {"type": "Point", "coordinates": [-0.0778, 51.5265]}},
        {"type": "Feature",
         "properties": {"name": "Hoxton", "category": "residential", "population": 9,
                        "active": True, "code": "08", "note": "under survey"},
         "geometry": {"type": "Point", "coordinates": [-0.0820, 51.5320]}},
        {"type": "Feature",
         "properties": {"name": "Hackney Wick", "category": "industrial", "population": 100,
                        "active": False, "code": "123"},
         "geometry": {"type": "Point", "coordinates": [-0.0240, 51.5440]}},
        {"type": "Feature",
         "properties": {"name": "London Fields", "category": "park", "population": 10,
                        "active": True, "rating": "unrated"},
         "geometry": {"type": "Point", "coordinates": [-0.0600, 51.5410]}},
        {"type": "Feature",
         "properties": {"name": "Dalston", "category": "retail", "population": 870,
                        "active": True, "code": "044", "note": "high street"},
         "geometry": {"type": "Point", "coordinates": [-0.0750, 51.5460]}},
        {"type": "Feature",
         "properties": {"name": "Clapton", "category": "residential", "population": 45,
                        "code": "091"},
         "geometry": {"type": "Point", "coordinates": [-0.0560, 51.5610]}},
        {"type": "Feature",
         "properties": {"name": "Stoke Newington", "category": "civic", "population": 320,
                        "active": False, "rating": 3},
         "geometry": {"type": "Point", "coordinates": [-0.0750, 51.5620]}},
        {"type": "Feature",
         "properties": {"name": "Bethnal Green", "category": "residential", "population": 2400,
                        "active": True, "code": "012"},
         "geometry": {"type": "Point", "coordinates": [-0.0550, 51.5270]}},
        {"type": "Feature",
         "properties": {"name": "Victoria Park", "category": "park", "population": None,
                        "active": True},
         "geometry": {"type": "Polygon", "coordinates": [[
             [-0.0450, 51.5340], [-0.0330, 51.5340], [-0.0330, 51.5400],
             [-0.0450, 51.5400], [-0.0450, 51.5340]]]}},
        {"type": "Feature",
         "properties": {"name": "Mile End", "population": 1800, "active": False, "code": "066"},
         "geometry": {"type": "Point", "coordinates": [-0.0330, 51.5250]}},
        {"type": "Feature",
         "properties": {"name": "Bow", "category": "industrial", "population": 95,
                        "note": "rail depot", "rating": 2},
         "geometry": {"type": "Point", "coordinates": [-0.0190, 51.5280]}},
        {"type": "Feature",
         "properties": {"name": "Haggerston", "category": "commercial", "active": True,
                        "code": "031"},
         "geometry": {"type": "Point", "coordinates": [-0.0720, 51.5380]}},
        {"type": "Feature",
         "properties": {"name": "Canal basin", "category": "civic", "population": 7,
                        "active": False},
         "geometry": {"type": "Polygon", "coordinates": [[
             [-0.0700, 51.5300], [-0.0640, 51.5300], [-0.0640, 51.5330],
             [-0.0700, 51.5330], [-0.0700, 51.5300]]]}},
        {"type": "Feature",
         "properties": {"name": "Unnamed plot", "population": "", "code": ""},
         "geometry": {"type": "Point", "coordinates": [-0.0880, 51.5240]}},
    ],
}


def build_large_points(count=640):
    """A grid of points across western Europe, for the pagination path."""
    categories = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta"]
    features = []
    columns = 32
    for i in range(count):
        row, col = divmod(i, columns)
        lon = -9.0 + col * 0.65
        lat = 36.5 + row * 0.55
        features.append({
            "type": "Feature",
            "properties": {
                "station": f"ST-{i:04d}",
                "cluster": categories[i % len(categories)],
                "value": round((i * 37) % 500 + (i % 7) * 0.5, 2),
                "online": i % 3 != 0,
            },
            "geometry": {"type": "Point", "coordinates": [round(lon, 4), round(lat, 4)]},
        })
    return {"type": "FeatureCollection", "features": features}


# ── demo datasets: what real project data actually looks like ────────────────
#
# The fixtures above are small and single-purpose: each one carries the defect
# it is named after. These two are the opposite — larger files with the kind
# of mess that accumulates in a working dataset, used for the walkthrough in
# the README. They are generated, but nothing about them is convenient.

NIGER_CLASSES = ["cropland", "fallow", "shrub savanna", "riparian",
                 "bare", "settlement"]
NIGER_OBSERVERS = ["A. Souley", "M. Diallo", "", "K. Abdou", "A. Souley"]


def _ring(lon, lat, w, h, close=True):
    ring = [[round(lon, 5), round(lat, 5)],
            [round(lon + w, 5), round(lat, 5)],
            [round(lon + w, 5), round(lat + h, 5)],
            [round(lon, 5), round(lat + h, 5)]]
    if close:
        ring.append([round(lon, 5), round(lat, 5)])
    return ring


def _bowtie(lon, lat, w, h):
    """A ring whose edges cross — the classic digitising slip."""
    return [[round(lon, 5), round(lat, 5)],
            [round(lon + w, 5), round(lat + h, 5)],
            [round(lon + w, 5), round(lat, 5)],
            [round(lon, 5), round(lat + h, 5)],
            [round(lon, 5), round(lat, 5)]]


def build_niger_sample():
    """~50 vegetation survey features from the Tillaberi region, Niger.

    Mixed geometry, gaps in the attributes, four polygons that cross
    themselves, one ring left open, and one plot whose coordinates were
    written the way a human says them — latitude first.
    """
    features = []
    # 30 survey plots on a loose grid, 0.04 deg apart.
    for i in range(30):
        row, col = divmod(i, 6)
        lon = 1.86 + col * 0.11
        lat = 13.28 + row * 0.09
        veg = NIGER_CLASSES[i % len(NIGER_CLASSES)]
        props = {
            "plot_id": f"TLB-{i + 1:03d}",
            "veg_class": veg,
            "cover_pct": None if i % 7 == 3 else round(8 + (i * 13) % 82 + (i % 4) * 0.5, 1),
            "surveyed": "" if i % 9 == 4 else f"2024-0{6 + i % 3}-{1 + (i * 3) % 27:02d}",
            "observer": NIGER_OBSERVERS[i % len(NIGER_OBSERVERS)],
            "ndvi_mean": round(0.08 + ((i * 29) % 61) / 100, 3),
        }
        # four plots were digitised with crossing edges
        if i in (4, 11, 19, 26):
            ring = _bowtie(lon, lat, 0.045, 0.035)
        elif i == 22:                      # and one was never closed
            ring = _ring(lon, lat, 0.05, 0.04, close=False)
        else:
            ring = _ring(lon, lat, 0.05, 0.04)
        # a couple of plots lost their class entirely
        if i in (8, 17):
            props["veg_class"] = None
        features.append({"type": "Feature", "properties": props,
                         "geometry": {"type": "Polygon", "coordinates": [ring]}})

    # 12 point observations
    for i in range(12):
        lon = 1.92 + (i % 4) * 0.17
        lat = 13.33 + (i // 4) * 0.19
        features.append({
            "type": "Feature",
            "properties": {
                "plot_id": f"OBS-{i + 1:03d}",
                "veg_class": NIGER_CLASSES[(i + 2) % len(NIGER_CLASSES)],
                "cover_pct": round(12 + (i * 17) % 70, 1),
                "surveyed": f"2024-07-{2 + i:02d}",
                "observer": NIGER_OBSERVERS[(i + 1) % len(NIGER_OBSERVERS)],
                # the field survey never recorded ndvi for points
            },
            "geometry": {"type": "Point", "coordinates": [round(lon, 5), round(lat, 5)]},
        })

    # 5 transects
    for i in range(5):
        lat = 13.31 + i * 0.15
        line = [[round(1.88 + j * 0.16, 5), round(lat + (j % 2) * 0.02, 5)]
                for j in range(5)]
        features.append({
            "type": "Feature",
            "properties": {
                "plot_id": f"TRN-{i + 1:03d}",
                "veg_class": "transect",
                "cover_pct": None,
                "surveyed": f"2024-08-{10 + i:02d}",
                "observer": "M. Diallo",
                "ndvi_mean": round(0.21 + i * 0.04, 3),
            },
            "geometry": {"type": "LineString", "coordinates": line},
        })

    # 2 multipolygon commune summaries
    for i in range(2):
        lon = 1.90 + i * 0.40
        features.append({
            "type": "Feature",
            "properties": {
                "plot_id": f"COM-{i + 1:03d}",
                "veg_class": "commune roll-up",
                "cover_pct": round(41.5 + i * 6, 1),
                "surveyed": "2024-09-01",
                "observer": "K. Abdou",
                "ndvi_mean": round(0.33 + i * 0.05, 3),
            },
            "geometry": {"type": "MultiPolygon", "coordinates": [
                [_ring(lon, 13.70, 0.09, 0.06)],
                [_ring(lon + 0.14, 13.74, 0.07, 0.05)],
            ]},
        })

    # and the one that was typed latitude-first: 13.52 N, 2.21 E became
    # lon 13.52, lat 2.21 — a plot that now sits in the Congo basin.
    features.append({
        "type": "Feature",
        "properties": {
            "plot_id": "TLB-031",
            "veg_class": "cropland",
            "cover_pct": 54.0,
            "surveyed": "2024-06-18",
            "observer": "A. Souley",
            "ndvi_mean": 0.412,
        },
        "geometry": {"type": "Polygon",
                     "coordinates": [_ring(13.52, 2.21, 0.05, 0.04)]},
    })

    return {"type": "FeatureCollection", "features": features}


SAHEL_COMMUNES = [
    "Ayorou", "Balleyara", "Bankilare", "Dargol", "Dessa", "Diagourou",
    "Falmey", "Filingue", "Gotheye", "Hamdallaye", "Imanan", "Kokorou",
    "Kourteye", "Makalondi", "Namaro", "Ouallam", "Sakoira", "Sanam",
    "Say", "Simiri", "Tagazar", "Tamou", "Tera", "Tillaberi",
    "Torodi", "Youri", "Bonkoukou", "Karma",
]


def build_sahel_plots(count=1200):
    """1,200 monitoring plots across 28 communes — the pagination and
    many-category path, at a size where a slow render would show."""
    features = []
    columns = 40
    for i in range(count):
        row, col = divmod(i, columns)
        lon = 0.70 + col * 0.055
        lat = 12.40 + row * 0.042
        commune = SAHEL_COMMUNES[(i * 9) % len(SAHEL_COMMUNES)]   # 9 ⟂ 28
        features.append({
            "type": "Feature",
            "properties": {
                "plot_id": f"SAH-{i:05d}",
                "commune": commune,
                "veg_class": NIGER_CLASSES[(i * 5) % len(NIGER_CLASSES)],  # 5 ⟂ 6
                "cover_pct": round((i * 37) % 95 + (i % 5) * 0.2, 1),
                "ndvi_mean": round(0.05 + ((i * 53) % 71) / 100, 3),
                "revisit": i % 4 != 0,
            },
            "geometry": {"type": "Point",
                         "coordinates": [round(lon, 4), round(lat, 4)]},
        })
    return {"type": "FeatureCollection", "features": features}


def write_shp_shx(points):
    """Return (shp_bytes, shx_bytes) for a point shapefile."""
    xs = [p[1] for p in points]
    ys = [p[2] for p in points]
    bbox = (min(xs), min(ys), max(xs), max(ys))

    records, index = b"", b""
    offset_words = 50                                   # 100-byte header
    for i, (_, x, y, _) in enumerate(points, start=1):
        content = struct.pack("<idd", 1, x, y)          # shape type 1 = Point
        content_words = len(content) // 2               # 10
        records += struct.pack(">ii", i, content_words) + content
        index += struct.pack(">ii", offset_words, content_words)
        offset_words += 4 + content_words               # 8-byte record header

    def header(file_words):
        head = struct.pack(">i", 9994) + b"\x00" * 20 + struct.pack(">i", file_words)
        head += struct.pack("<ii", 1000, 1)             # version, shape type
        head += struct.pack("<4d", *bbox)
        head += struct.pack("<4d", 0, 0, 0, 0)          # z/m ranges
        return head

    shp = header((100 + len(records)) // 2) + records
    shx = header((100 + len(index)) // 2) + index
    return shp, shx


def write_dbf(points):
    """dBase III table: NAME (C 24), POP (C 10)."""
    fields = [(b"NAME", 24), (b"POP", 10)]
    record_len = 1 + sum(length for _, length in fields)
    header_len = 32 + 32 * len(fields) + 1
    today = datetime.date(2024, 1, 1)   # fixed, for reproducible fixtures

    out = struct.pack("<BBBBIHH20x", 0x03, today.year - 1900, today.month, today.day,
                      len(points), header_len, record_len)
    for name, length in fields:
        out += name.ljust(11, b"\x00") + b"C" + b"\x00" * 4 + bytes([length]) + b"\x00" * 15
    out += b"\x0d"

    for name, _, _, pop in points:
        out += b" "
        out += name.encode("ascii", "replace")[:24].ljust(24, b" ")
        out += str(pop).encode("ascii")[:10].ljust(10, b" ")
    out += b"\x1a"
    return out


# ── 6. GeoTIFF fixtures (Phase 4) ────────────────────────────────────────────
# Written byte by byte rather than with GDAL/rasterio, which keeps the
# generator dependency-free. A baseline TIFF is a header, one IFD of tags, and
# the pixels; the "Geo" part is three extra tags carrying the pixel scale, a
# tiepoint, and the CRS geo keys.

TIFF_BYTE, TIFF_ASCII, TIFF_SHORT, TIFF_LONG, TIFF_DOUBLE = 1, 2, 3, 4, 12
TYPE_SIZE = {TIFF_BYTE: 1, TIFF_ASCII: 1, TIFF_SHORT: 2, TIFF_LONG: 4, TIFF_DOUBLE: 8}


def _geo_keys(epsg, projected):
    """GeoKeyDirectory: a 4-short header then one 4-short entry per key."""
    model = 1 if projected else 2            # 1 = projected, 2 = geographic
    crs_key = 3072 if projected else 2048    # ProjectedCSType / GeographicType
    return [
        1, 1, 0, 3,
        1024, 0, 1, model,
        1025, 0, 1, 1,                        # RasterType: PixelIsArea
        crs_key, 0, 1, epsg,
    ]


def write_geotiff(path, bands, width, height, origin, pixel_size,
                  epsg=4326, projected=False, bits=16, nodata=None,
                  raw_pixels=None, raw_samples=1):
    """
    bands      list of flat sequences, one per band, row-major, length w*h
    origin     (x, y) of the upper-left corner in the file's CRS
    pixel_size (x, y) positive; y is applied downward, as GeoTIFF expects
    """
    fmt = {8: "B", 16: "H", 32: "I"}[bits]

    if raw_pixels is not None:
        samples = raw_samples
        pixel_data = raw_pixels
    else:
        samples = len(bands)
        # Pixels, chunky-interleaved: all samples of one pixel, then the next.
        pixel_data = bytearray()
        packer = struct.Struct("<" + fmt * samples)
        for i in range(width * height):
            pixel_data += packer.pack(*(int(b[i]) for b in bands))

    externals = []   # (payload bytes,) appended after the IFD

    def external(payload):
        externals.append(payload)
        return len(externals) - 1

    bits_ref = external(struct.pack("<" + "H" * samples, *([bits] * samples))) if samples > 2 else None
    fmt_ref = external(struct.pack("<" + "H" * samples, *([1] * samples))) if samples > 2 else None
    scale_ref = external(struct.pack("<3d", pixel_size[0], pixel_size[1], 0.0))
    tie_ref = external(struct.pack("<6d", 0.0, 0.0, 0.0, origin[0], origin[1], 0.0))
    keys = _geo_keys(epsg, projected)
    keys_ref = external(struct.pack("<" + "H" * len(keys), *keys))
    nodata_ref = external((str(nodata) + "\0").encode("ascii")) if nodata is not None else None

    # (tag, type, count, inline_value or ('ext', index)) — tags must ascend.
    entries = [
        (256, TIFF_LONG, 1, width),
        (257, TIFF_LONG, 1, height),
        (258, TIFF_SHORT, samples,
         ("ext", bits_ref) if bits_ref is not None else _pack_shorts([bits] * samples)),
        (259, TIFF_SHORT, 1, 1),                      # no compression
        (262, TIFF_SHORT, 1, 1),                      # BlackIsZero
        (273, TIFF_LONG, 1, ("strip",)),              # StripOffsets
        (277, TIFF_SHORT, 1, samples),
        (278, TIFF_LONG, 1, height),                  # one strip
        (279, TIFF_LONG, 1, len(pixel_data)),
        (284, TIFF_SHORT, 1, 1),                      # chunky
        (339, TIFF_SHORT, samples,
         ("ext", fmt_ref) if fmt_ref is not None else _pack_shorts([1] * samples)),
        (33550, TIFF_DOUBLE, 3, ("ext", scale_ref)),
        (33922, TIFF_DOUBLE, 6, ("ext", tie_ref)),
        (34735, TIFF_SHORT, len(keys), ("ext", keys_ref)),
    ]
    if nodata_ref is not None:
        entries.append((42113, TIFF_ASCII, len(externals[nodata_ref]), ("ext", nodata_ref)))
    entries.sort(key=lambda e: e[0])

    ifd_offset = 8
    ifd_size = 2 + 12 * len(entries) + 4
    cursor = ifd_offset + ifd_size
    offsets = []
    # A value of four bytes or fewer lives in the IFD entry itself; readers
    # expect that, and treat the field as an offset only when it cannot fit.
    for payload in externals:
        if len(payload) <= 4:
            offsets.append(None)
            continue
        if cursor % 2:
            cursor += 1
        offsets.append(cursor)
        cursor += len(payload)
    if cursor % 2:
        cursor += 1
    strip_offset = cursor

    out = bytearray()
    out += struct.pack("<2sHI", b"II", 42, ifd_offset)
    out += struct.pack("<H", len(entries))
    for tag, typ, count, value in entries:
        if isinstance(value, tuple) and value[0] == "ext":
            payload = externals[value[1]]
            field = (payload.ljust(4, bytes(1)) if offsets[value[1]] is None
                     else struct.pack("<I", offsets[value[1]]))
        elif isinstance(value, tuple) and value[0] == "strip":
            field = struct.pack("<I", strip_offset)
        elif isinstance(value, bytes):
            field = value.ljust(4, b"\0")
        elif typ == TIFF_SHORT:
            field = struct.pack("<HH", value, 0)
        else:
            field = struct.pack("<I", value)
        out += struct.pack("<HHI", tag, typ, count) + field
    out += struct.pack("<I", 0)               # no next IFD

    for payload, offset in zip(externals, offsets):
        if offset is None:
            continue
        if len(out) < offset:
            out += b"\0" * (offset - len(out))
        out += payload
    if len(out) < strip_offset:
        out += b"\0" * (strip_offset - len(out))
    out += pixel_data

    with open(path, "wb") as f:
        f.write(out)
    return len(out)


def _pack_shorts(values):
    return struct.pack("<" + "H" * len(values), *values)


class Lcg:
    """A tiny deterministic generator, so fixtures are byte-stable."""

    def __init__(self, seed=12345):
        self.state = seed

    def next(self, span):
        self.state = (1103515245 * self.state + 12345) % 2147483648
        return self.state % span


# Surface reflectances per season, in band order: blue, green, red, NIR,
# SWIR1, SWIR2. "summer" is the same ground three months on and dry: the crops
# have senesced (NIR down, red up), the river is lower, and the built block is
# unchanged, which is the point of comparing two dates at all.
SEASONS = {
    "spring": {
        "water": (1500, 1280, 880, 260, 200, 140),
        "built": (1850, 1980, 2150, 2050, 3000, 2750),
        "soil":  (980, 1160, 1380, 1480, 2600, 2400),
        "veg":   (820, 1120, 690, 3650, 1500, 900),
        "veg_scale": 1.0,
        "river_width": 10,
    },
    "summer": {
        "water": (1420, 1180, 980, 420, 360, 260),
        "built": (1850, 1980, 2150, 2050, 3000, 2750),
        "soil":  (1120, 1340, 1620, 1500, 2900, 2700),
        "veg":   (980, 1290, 1150, 2300, 2100, 1450),
        "veg_scale": 0.78,
        "river_width": 6,
    },
}


def build_scene_4band(width=256, height=256, with_swir=False, season="spring"):
    """
    A synthetic scene whose bands are meant to behave under band maths:
    vegetation is bright in NIR and dark in red (high NDVI), the river is the
    other way round (negative NDVI, positive NDWI), bare soil sits close to
    zero, and the urban block is bright in SWIR (positive NDBI).

    Returns blue, green, red, NIR — plus SWIR1 and SWIR2 when asked. The
    outliers are deliberate: saturated pixels at 60000 and a nodata border,
    so an unstretched render looks as flat as real imagery does.
    """
    rng = Lcg(7)
    palette = SEASONS[season]
    size = width * height
    blue, green, red, nir = ([0] * size for _ in range(4))
    swir1, swir2 = [0] * size, [0] * size

    veg_centres = [(70, 60, 34), (190, 180, 44), (120, 205, 26), (210, 70, 20)]
    scale = width / 256.0
    veg_scale = scale * palette["veg_scale"]
    veg_centres = [(int(x * scale), int(y * scale), max(5, int(r * veg_scale))) for x, y, r in veg_centres]
    margin = max(2, int(4 * scale))
    river = max(3, int(palette["river_width"] * scale))

    for y in range(height):
        for x in range(width):
            i = y * width + x
            n = rng.next(120)

            if x < margin or y < margin or x >= width - margin or y >= height - margin:
                continue                                  # nodata border, left at 0

            if abs((x - y) + int(18 * scale)) < river:
                b, g, r, ir, s1, s2 = palette["water"]
            elif int(158 * scale) <= x <= int(232 * scale) and int(38 * scale) <= y <= int(112 * scale):
                grid = 90 if (x // max(1, int(9 * scale)) + y // max(1, int(9 * scale))) % 2 == 0 else 0
                b, g, r, ir, s1, s2 = [v + grid for v in palette["built"]]
            else:
                b, g, r, ir, s1, s2 = palette["soil"]
                for cx, cy, rad in veg_centres:
                    if (x - cx) ** 2 + (y - cy) ** 2 < rad * rad:
                        b, g, r, ir, s1, s2 = palette["veg"]
                        break

            blue[i], green[i], red[i], nir[i] = b + n, g + n, r + n, ir + n
            swir1[i], swir2[i] = s1 + n, s2 + n

    for _ in range(60):
        x = margin + 6 + rng.next(max(1, width - 2 * margin - 12))
        y = margin + 6 + rng.next(max(1, height - 2 * margin - 12))
        i = y * width + x
        hot = 60000 - rng.next(500)
        blue[i] = green[i] = red[i] = nir[i] = hot
        swir1[i] = swir2[i] = hot

    bands = [blue, green, red, nir]
    return bands + [swir1, swir2] if with_swir else bands


def build_scene_single(width=256, height=256):
    """A single-band elevation-like surface: two hills, a valley, nodata edge."""
    rng = Lcg(99)
    values = [0] * (width * height)
    for y in range(height):
        for x in range(width):
            i = y * width + x
            if x < 3 or y < 3 or x >= width - 3 or y >= height - 3:
                values[i] = 0
                continue
            d1 = ((x - 90) ** 2 + (y - 100) ** 2) ** 0.5
            d2 = ((x - 180) ** 2 + (y - 170) ** 2) ** 0.5
            h = 1400 - d1 * 7 + max(0, 900 - d2 * 6)
            values[i] = max(12, int(h) + rng.next(40))
    return [values]


def write_oversize_raster(path, edge=4200):
    """
    A single-band raster past the 4000x4000 soft limit. Every row is identical,
    so the pixels are one row's bytes repeated — a per-pixel loop over 17
    million pixels would take a minute for no gain.
    """
    row = struct.pack("<" + "H" * edge, *[(x * 7) % 4000 + 100 for x in range(edge)])
    return write_geotiff(
        path, None, edge, edge,
        origin=(2.0, 49.0), pixel_size=(0.0004, 0.0004),
        epsg=4326, bits=16, nodata=0,
        raw_pixels=row * edge, raw_samples=1,
    )


def write_over_cap_file(path, megabytes=51):
    """Past the 50 MB cap. Never parsed — it is refused at file-select."""
    with open(path, "wb") as f:
        f.write(bytes([0x49, 0x49, 0x2A, 0x00]))
        f.write(bytes(megabytes * 1024 * 1024))
    return os.path.getsize(path)


def build_raster_fixtures(out):
    # 4-band, 256x256, WGS 84, over Rome.
    size = write_geotiff(
        out("eo-4band-256.tif"), build_scene_4band(), 256, 256,
        origin=(12.40, 41.95), pixel_size=(0.0008, 0.0008),
        epsg=4326, bits=16, nodata=0,
    )
    # The same ground, same extent, three months on and dry: the second date
    # for the swipe comparison.
    write_geotiff(
        out("eo-4band-256-summer.tif"), build_scene_4band(season="summer"), 256, 256,
        origin=(12.40, 41.95), pixel_size=(0.0008, 0.0008),
        epsg=4326, bits=16, nodata=0,
    )
    # Single band, same grid size, over west London.
    write_geotiff(
        out("eo-singleband-256.tif"), build_scene_single(), 256, 256,
        origin=(-0.32, 51.56), pixel_size=(0.0007, 0.0007),
        epsg=4326, bits=16, nodata=0,
    )
    # Six bands including SWIR, so NDBI has something to work with.
    write_geotiff(
        out("eo-6band-192.tif"), build_scene_4band(192, 192, with_swir=True), 192, 192,
        origin=(12.70, 41.95), pixel_size=(0.0008, 0.0008),
        epsg=4326, bits=16, nodata=0,
    )
    # Zones, parcels and sites for the analysis panel, snapped to the grid of
    # the Rome raster so the zonal reference is exact.
    build_analysis_fixtures(out, build_scene_4band())
    # Three bands in Web Mercator, to exercise the reprojected placement path.
    scene = build_scene_4band(128, 128)[:3]
    write_geotiff(
        out("eo-webmercator-128.tif"), scene, 128, 128,
        origin=(-13630000.0, 4550000.0), pixel_size=(90.0, 90.0),
        epsg=3857, projected=True, bits=16, nodata=0,
    )
    return size


# ── Analysis fixtures ─────────────────────────────────────────────────

# The Rome raster's grid, repeated here so the zones can be snapped to it.
ROME_ORIGIN = (12.40, 41.95)
ROME_PIXEL = 0.0008
ROME_SIZE = 256

# Zones are whole blocks of pixels, so which pixels fall inside is a matter of
# counting rather than of rounding: a pixel belongs to a zone when its CENTRE
# is inside, and a centre sits at a half-pixel offset, never on a boundary.
ZONES = [
    ("urban-block", 170, 189, 50, 69, "all built surface"),
    ("vegetation", 68, 89, 42, 63, "inside the north-west vegetation blob, clear of the river"),
    ("river-reach", 100, 119, 100, 119, "water crossing bare soil"),
    ("nodata-edge", 0, 9, 0, 9, "overlaps the nodata border"),
    ("off-raster", None, None, None, None, "west of the raster: no overlap at all"),
]


def write_json(path, payload):
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=1)


def zone_ring(col_from, col_to, row_from, row_to):
    """The closed ring of a block of pixels, snapped to pixel edges."""
    x0 = ROME_ORIGIN[0] + col_from * ROME_PIXEL
    x1 = ROME_ORIGIN[0] + (col_to + 1) * ROME_PIXEL
    y1 = ROME_ORIGIN[1] - row_from * ROME_PIXEL
    y0 = ROME_ORIGIN[1] - (row_to + 1) * ROME_PIXEL
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]


def zone_features():
    features = []
    for name, c0, c1, r0, r1, note in ZONES:
        if c0 is None:
            ring = [[12.20, 41.80], [12.28, 41.80], [12.28, 41.88], [12.20, 41.88], [12.20, 41.80]]
            pixels = 0
        else:
            ring = zone_ring(c0, c1, r0, r1)
            pixels = (c1 - c0 + 1) * (r1 - r0 + 1)
        features.append({
            "type": "Feature",
            "properties": {"name": name, "note": note, "pixels_in_zone": pixels},
            "geometry": {"type": "Polygon", "coordinates": [ring]},
        })
    return features


def zonal_reference(bands):
    """
    Work the answer out the long way, from the arrays the GeoTIFF was written
    from, so the app's zonal statistics have something to be wrong against.
    """
    lines = [
        "# Zonal statistics reference",
        "",
        "Generated by `make-fixtures.py`. Raster `eo-4band-256.tif` "
        "(256x256, EPSG:4326, origin 12.40 / 41.95, pixel 0.0008 deg, nodata 0),",
        "zones `rome-zones.geojson`.",
        "",
        "A pixel belongs to a zone when its centre falls inside the polygon. "
        "Each zone here is a whole block of pixels, so the",
        "count is the block's size less any nodata. Values are band 4 (NIR) "
        "and the NDVI computed from bands 4 and 3.",
        "",
        "| zone | pixel block | pixels | valid | NIR mean | NIR min | NIR max | NIR std | NDVI mean |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    red, nir = bands[2], bands[3]
    for name, c0, c1, r0, r1, _note in ZONES:
        if c0 is None:
            lines.append("| %s | none | 0 | 0 | - | - | - | - | - |" % name)
            continue
        nir_values, ndvi_values = [], []
        for row in range(r0, r1 + 1):
            for col in range(c0, c1 + 1):
                i = row * ROME_SIZE + col
                n, r = nir[i], red[i]
                if n == 0 or r == 0:            # nodata in either band
                    continue
                nir_values.append(n)
                ndvi_values.append((n - r) / (n + r))
        block = (c1 - c0 + 1) * (r1 - r0 + 1)
        if not nir_values:
            lines.append("| %s | cols %d-%d, rows %d-%d | %d | 0 | - | - | - | - | - |"
                         % (name, c0, c1, r0, r1, block))
            continue
        mean = sum(nir_values) / len(nir_values)
        var = sum((v - mean) ** 2 for v in nir_values) / len(nir_values)
        lines.append("| %s | cols %d-%d, rows %d-%d | %d | %d | %.4f | %d | %d | %.4f | %.6f |"
                     % (name, c0, c1, r0, r1, block, len(nir_values), mean,
                        min(nir_values), max(nir_values), var ** 0.5,
                        sum(ndvi_values) / len(ndvi_values)))

    lines += [
        "",
        "Worked by hand for `urban-block`: the block is cols 170-189 x rows 50-69, "
        "400 pixels, all inside the built",
        "rectangle (cols 158-232, rows 38-112) and clear of the nodata border, "
        "so every pixel counts unless a saturated",
        "outlier landed in it. NIR there is 2050 plus the checker grid (0 or 90) "
        "plus per-pixel noise of 0-119.",
        "",
    ]
    return "\n".join(lines)


def build_analysis_fixtures(out, bands):
    write_json(out("rome-zones.geojson"), {
        "type": "FeatureCollection",
        "features": zone_features(),
    })

    # Two overlapping polygon layers for intersect. The overlap of parcel-1
    # and plot-x is exactly cols 170-199 x rows 50-79 of the Rome grid.
    write_json(out("analysis-parcels-a.geojson"), {
        "type": "FeatureCollection",
        "features": [
            {"type": "Feature", "properties": {"name": "parcel-1", "owner": "north"},
             "geometry": {"type": "Polygon", "coordinates": [zone_ring(150, 199, 30, 79)]}},
            {"type": "Feature", "properties": {"name": "parcel-2", "owner": "south"},
             "geometry": {"type": "Polygon", "coordinates": [zone_ring(60, 109, 150, 199)]}},
        ],
    })
    write_json(out("analysis-parcels-b.geojson"), {
        "type": "FeatureCollection",
        "features": [
            {"type": "Feature", "properties": {"name": "plot-x", "zoning": "built"},
             "geometry": {"type": "Polygon", "coordinates": [zone_ring(170, 229, 50, 109)]}},
            {"type": "Feature", "properties": {"name": "plot-y", "zoning": "green"},
             "geometry": {"type": "Polygon", "coordinates": [zone_ring(20, 69, 20, 69)]}},
        ],
    })

    # Four sites inside the raster extent, for buffer and distance.
    sites = [
        ("depot", 12.4600, 41.9100),
        ("works", 12.5400, 41.8900),
        ("gauge", 12.4300, 41.8300),
        ("mast", 12.5800, 41.7800),
    ]
    write_json(out("rome-sites.geojson"), {
        "type": "FeatureCollection",
        "features": [
            {"type": "Feature", "properties": {"name": name},
             "geometry": {"type": "Point", "coordinates": [lon, lat]}}
            for name, lon, lat in sites
        ],
    })

    with open(out("zonal-reference.md"), "w", encoding="utf-8", newline="\n") as fh:
        fh.write(zonal_reference(bands))


def build_shapefile_zip(path):
    """Written with a fixed timestamp so regenerating does not churn the file."""
    shp, shx = write_shp_shx(SHP_POINTS)
    dbf = write_dbf(SHP_POINTS)
    stamp = (2024, 1, 1, 0, 0, 0)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for name, payload in (("german_cities.shp", shp), ("german_cities.shx", shx),
                              ("german_cities.dbf", dbf), ("german_cities.prj", PRJ)):
            info = zipfile.ZipInfo(name, date_time=stamp)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            z.writestr(info, payload)


def build_big_geojson(path, target_mb=26):
    """A valid but oversized GeoJSON, to exercise the 25 MB gate."""
    target = target_mb * 1024 * 1024
    with open(path, "w", encoding="utf-8") as f:
        f.write('{"type":"FeatureCollection","features":[')
        i = 0
        while f.tell() < target:
            lon = -180 + (i * 0.0137) % 360
            lat = -85 + (i * 0.0071) % 170
            if i:
                f.write(",")
            f.write(json.dumps({
                "type": "Feature",
                "properties": {"id": i, "note": "padding row to push the file over the cap"},
                "geometry": {"type": "Point", "coordinates": [round(lon, 5), round(lat, 5)]},
            }, separators=(",", ":")))
            i += 1
        f.write("]}")
    return os.path.getsize(path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--big", metavar="PATH", help="also write a >25 MB GeoJSON here")
    ap.add_argument("--oversize-raster", metavar="PATH",
                    help="also write a 4200x4200 GeoTIFF here (past the soft limit)")
    ap.add_argument("--over-cap-raster", metavar="PATH",
                    help="also write a 51 MB .tif here (past the hard cap)")
    args = ap.parse_args()

    out = lambda name: os.path.join(HERE, name)

    with open(out("london-mixed.geojson"), "w", encoding="utf-8") as f:
        json.dump(MIXED, f, indent=1)

    with open(out("uk-stations.csv"), "w", encoding="utf-8", newline="\n") as f:
        for row in CSV_ROWS:
            f.write(",".join(row) + "\n")

    build_shapefile_zip(out("german-cities-shapefile.zip"))

    with open(out("malformed.geojson"), "w", encoding="utf-8") as f:
        f.write('{"type":"FeatureCollection","features":[{"type":"Feature",'
                '"geometry":{"type":"Point","coordinates":[1,2]},}]')  # trailing comma + truncated

    with open(out("not-geospatial.kml"), "w", encoding="utf-8") as f:
        f.write('<?xml version="1.0"?><kml><Placemark><name>unsupported</name></Placemark></kml>\n')

    with open(out("large-points-640.geojson"), "w", encoding="utf-8") as f:
        json.dump(build_large_points(), f, separators=(",", ":"))

    with open(out("niger-vegetation-sample.geojson"), "w", encoding="utf-8") as f:
        json.dump(build_niger_sample(), f, indent=1)

    with open(out("sahel-plots-1200.geojson"), "w", encoding="utf-8") as f:
        json.dump(build_sahel_plots(), f, separators=(",", ":"))

    build_raster_fixtures(out)

    for name, payload in (("integrity-broken.geojson", BROKEN),
                          ("attributes-mixed.geojson", MIXED_ATTRS),
                          ("integrity-swapped-axes.geojson", SWAPPED),
                          ("integrity-bng-27700.geojson", BNG)):
        with open(out(name), "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=1)

    if args.oversize_raster:
        size = write_oversize_raster(args.oversize_raster)
        print(f"{os.path.basename(args.oversize_raster):<38} {size:>12,} bytes")

    if args.over_cap_raster:
        size = write_over_cap_file(args.over_cap_raster)
        print(f"{os.path.basename(args.over_cap_raster):<38} {size:>12,} bytes")

    for name in ("london-mixed.geojson", "uk-stations.csv", "german-cities-shapefile.zip",
                 "malformed.geojson", "not-geospatial.kml",
                 "integrity-broken.geojson", "integrity-swapped-axes.geojson",
                 "integrity-bng-27700.geojson", "attributes-mixed.geojson",
                 "large-points-640.geojson",
                 "niger-vegetation-sample.geojson", "sahel-plots-1200.geojson",
                 "eo-4band-256.tif",
                 "eo-4band-256-summer.tif",
                 "eo-singleband-256.tif", "eo-6band-192.tif",
                 "eo-webmercator-128.tif", "rome-zones.geojson",
                 "analysis-parcels-a.geojson", "analysis-parcels-b.geojson",
                 "rome-sites.geojson", "zonal-reference.md"):
        print(f"{name:34} {os.path.getsize(out(name)):>10,} bytes")

    if args.big:
        size = build_big_geojson(args.big)
        print(f"{os.path.basename(args.big):34} {size:>10,} bytes")


if __name__ == "__main__":
    main()
