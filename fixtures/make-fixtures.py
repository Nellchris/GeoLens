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

    for name, payload in (("integrity-broken.geojson", BROKEN),
                          ("attributes-mixed.geojson", MIXED_ATTRS),
                          ("integrity-swapped-axes.geojson", SWAPPED),
                          ("integrity-bng-27700.geojson", BNG)):
        with open(out(name), "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=1)

    for name in ("london-mixed.geojson", "uk-stations.csv", "german-cities-shapefile.zip",
                 "malformed.geojson", "not-geospatial.kml",
                 "integrity-broken.geojson", "integrity-swapped-axes.geojson",
                 "integrity-bng-27700.geojson", "attributes-mixed.geojson",
                 "large-points-640.geojson"):
        print(f"{name:34} {os.path.getsize(out(name)):>10,} bytes")

    if args.big:
        size = build_big_geojson(args.big)
        print(f"{os.path.basename(args.big):34} {size:>10,} bytes")


if __name__ == "__main__":
    main()
