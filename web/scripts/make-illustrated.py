"""Build the data of the illustrated 3D basemap (web/public/basemap/README.md, notes N37).

Inputs: the Geofabrik extract the pipeline already downloads (clipped with osmium, no Overpass)
and Mapterhorn Terrarium tiles, fetched once here. Outputs go to
`web/public/basemap/illustrated/` and are served from our own origin (D5):

- `base.geojson`      land cover, water, waterways, roads, rail (`kind` / `class` properties)
- `buildings.json`    walls and two stepped roof slabs per house (compact, see build_buildings)
- `trees.json`        OSM trees, tree rows, trees along forest edges and rivers (compact)
- `overview.geojson`  simplified land cover, towns, rivers and main roads around the city, so the
                      map is complete when zoomed out (outside `bbox` only)
- `contours.geojson`  contour lines every 10 m (`index` = every 50 m) from the elevation tiles
- `labels.json`       names of hills (natural=peak/hill) and rivers for the map
- `dem/{z}/{x}/{y}.webp`  Terrarium elevation tiles (512 px) for terrain and hillshade
- `meta.json`         bbox of the data, DEM zooms and the DEM attribution (read by MapView.tsx)

Generated, never edited by hand. Run from the repository root (needs the `osmium` CLI):

    uv run --package reach-pipeline python web/scripts/make-illustrated.py \
        --pbf data/raw/<run_id>/osm/tuebingen-regbez-latest.osm.pbf
"""

from __future__ import annotations

import argparse
import hashlib
import json
import logging
import math
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

import numpy as np
import shapely
from PIL import Image
from pyproj import Transformer
from shapely import affinity, geometry, ops
from shapely.geometry import shape
from shapely.prepared import prep

log = logging.getLogger("illustrated")

WEB = Path(__file__).resolve().parent.parent
DEM_URL = "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp"
DEM_ATTRIBUTION_URL = "https://download.mapterhorn.com/attribution.json"
USER_AGENT = "reach-basemap/0.1 (course project; one-off tile cache)"

TO_M = Transformer.from_crs(4326, 25832, always_xy=True)
TO_LL = Transformer.from_crs(25832, 4326, always_xy=True)

LAND = {
    ("landuse", "forest"): "forest",
    ("natural", "wood"): "forest",
    ("landuse", "meadow"): "meadow",
    ("landuse", "grass"): "meadow",
    ("natural", "grassland"): "meadow",
    ("landuse", "village_green"): "meadow",
    ("natural", "scrub"): "meadow",
    ("landuse", "farmland"): "farmland",
    ("landuse", "orchard"): "orchard",
    ("landuse", "vineyard"): "orchard",
    ("landuse", "allotments"): "orchard",
    ("leisure", "park"): "park",
    ("leisure", "garden"): "park",
    ("landuse", "cemetery"): "park",
    ("landuse", "residential"): "residential",
    ("natural", "water"): "water",
    ("landuse", "reservoir"): "water",
    ("landuse", "basin"): "water",
    ("waterway", "riverbank"): "water",
}
MAJOR = {"motorway", "trunk", "primary", "secondary", "tertiary"}
MINOR = {"residential", "unclassified", "living_street", "pedestrian", "service"}
PATH = {"cycleway"}  # footways and tracks left out to keep the file small
ROOF_RED = ["#c0806a", "#b47462", "#c98e75", "#a96e5e"]
ROOF_GREY = ["#8f8a84", "#7f7a75", "#9b968f"]
LANDMARKS = {"Stiftskirche": 38.0, "Schloss Hohentübingen": 22.0}


def run(cmd: list[str]) -> None:
    log.info("$ %s", " ".join(cmd))
    subprocess.run(cmd, check=True)


def read_seq(path: Path):
    """Features of an osmium geojsonseq file (RS-separated)."""
    with path.open() as f:
        for line in f:
            line = line.strip().lstrip("\x1e")
            if line:
                yield json.loads(line)


def _tf(g, tr: Transformer):
    """Reproject a shapely geometry (vectorised over its coordinates)."""
    return shapely.transform(g, lambda xy: np.column_stack(tr.transform(xy[:, 0], xy[:, 1])))


def to_m(g):
    return _tf(g, TO_M)


def to_ll(g):
    return _tf(g, TO_LL)


def rounded(g, nd: int = 5):
    """GeoJSON mapping with rounded coordinates (keeps files small)."""

    def r(c):
        if isinstance(c, (list, tuple)) and c and isinstance(c[0], (int, float)):
            return [round(c[0], nd), round(c[1], nd)]
        return [r(x) for x in c]

    m = geometry.mapping(g)
    return {"type": m["type"], "coordinates": r(m["coordinates"])}


def valid_ll(g):
    """A valid lon/lat geometry on a 1e-5° grid. Plain rounding can make polygons self-intersect,
    and MapLibre then drops the whole tile (seen as a missing quarter or stripes on the terrain)."""
    g = shapely.set_precision(shapely.make_valid(g), 1e-5)
    if g.geom_type == "GeometryCollection":  # keep the parts of the original kind only
        parts = [
            p
            for p in g.geoms
            if p.geom_type in ("Polygon", "MultiPolygon", "LineString", "MultiLineString")
        ]
        g = shapely.union_all(parts) if parts else g
    return g


def feature(g, props: dict) -> dict:
    """Feature from a lon/lat geometry (valid, on the 1e-5° grid)."""
    return {"type": "Feature", "properties": props, "geometry": rounded(valid_ll(g))}


def write_json(path: Path, obj) -> None:
    path.write_text(json.dumps(obj, separators=(",", ":")))
    log.info("wrote %s (%.0f KB)", path.name, path.stat().st_size / 1024)


def stable(x: str) -> int:
    return int(hashlib.md5(x.encode()).hexdigest()[:8], 16)


# --- OSM -----------------------------------------------------------------------------------------


def export(pbf: Path, tmp: Path, name: str, filters: list[str], types: str) -> Path:
    sub = tmp / f"{name}.osm.pbf"
    out = tmp / f"{name}.geojsonseq"
    run(["osmium", "tags-filter", str(pbf), *filters, "-O", "-o", str(sub)])
    run(
        ["osmium", "export", str(sub), "-f", "geojsonseq", "-O", "-o", str(out)]
        + ["--geometry-types", types, "-a", "type,id"]
    )
    return out


def build_base(seq_land: Path, seq_lines: Path, clip) -> tuple[list[dict], list, list]:
    """Land cover and lines, clipped to `clip` (a polygon in EPSG:25832)."""
    feats, forests, rivers = [], [], []
    for f in read_seq(seq_land):
        p = f["properties"]
        kind = next((v for (k, val), v in LAND.items() if p.get(k) == val), None)
        if not kind:
            continue
        g = shapely.make_valid(to_m(shape(f["geometry"])).simplify(2.0)).intersection(clip)
        if g.is_empty or g.area < 150:
            continue
        if kind == "forest":
            forests.append(g)
        feats.append(feature(to_ll(g), {"kind": kind}))
    for f in read_seq(seq_lines):
        p = f["properties"]
        g = to_m(shape(f["geometry"])).simplify(1.5)
        hw, ww = p.get("highway"), p.get("waterway")
        if ww in {"river", "stream", "canal"}:
            if ww == "river":
                rivers.append(g)
            feats.append(feature(to_ll(g), {"kind": "waterway", "class": ww}))
        elif p.get("railway") == "rail" and p.get("service") is None:
            feats.append(feature(to_ll(g), {"kind": "rail"}))
        elif hw:
            base = hw.removesuffix("_link")
            cls = (
                "major"
                if base in MAJOR
                else "minor"
                if base in MINOR
                else "path"
                if base in PATH
                else None
            )
            if cls:
                feats.append(feature(to_ll(g), {"kind": "road", "class": cls}))
    return feats, forests, rivers


def roof_steps(fp) -> list:
    """Two slabs shrunk across the short axis: a stepped gable that reads as a pitched roof."""
    rect = fp.minimum_rotated_rectangle
    xs, ys = rect.exterior.coords.xy
    e1 = (xs[1] - xs[0], ys[1] - ys[0])
    e2 = (xs[2] - xs[1], ys[2] - ys[1])
    long = e1 if math.hypot(*e1) >= math.hypot(*e2) else e2
    angle = math.degrees(math.atan2(long[1], long[0]))
    c = fp.centroid
    flat = affinity.rotate(fp, -angle, origin=c)
    out = []
    for f in (0.62, 0.26):
        s = affinity.rotate(affinity.scale(flat, 1.0, f, origin=c), angle, origin=c)
        s = s.intersection(fp)
        out.append(s if not s.is_empty else None)
    return out


def encode_ring(g) -> list[int]:
    """Exterior ring as integers (1e-5 degrees): first point absolute, then deltas."""
    pts = np.round(np.asarray(g.exterior.coords)[:-1] * 1e5).astype(np.int64)
    if len(pts) < 3:
        return []
    d = np.vstack([pts[:1], np.diff(pts, axis=0)])
    return d.ravel().tolist()


def polys(g) -> list:
    return [x for x in getattr(g, "geoms", [g]) if x.geom_type == "Polygon" and not x.is_empty]


def build_buildings(seq: Path) -> list[list]:
    """Compact records [part, base_dm, top_dm, roof_colour, landmark, ring...]; part 0 wall, 1 roof.

    `src/map/data.ts` expands them into GeoJSON in the browser (keeps the file a few MB).
    """
    recs: list[list] = []

    def add(part: int, g, base: float, top: float, roof: int, landmark: int) -> None:
        for poly in polys(to_ll(g)):
            ring = encode_ring(poly)
            if ring:
                recs.append([part, int(base * 10), int(top * 10), roof, landmark, ring])

    for f in read_seq(seq):
        p = f["properties"]
        if not p.get("building") or p.get("building") in {"roof", "no"}:
            continue
        fp = to_m(shape(f["geometry"])).buffer(0).simplify(0.8)
        if fp.is_empty or fp.area < 12:
            continue
        name = p.get("name", "")
        try:
            h = float(str(p.get("height", "")).replace("m", "").strip())
        except ValueError:
            levels = p.get("building:levels")
            h = float(levels) * 3.0 + 1.0 if str(levels or "").replace(".", "").isdigit() else 7.0
        landmark = next((v for k, v in LANDMARKS.items() if k in name), None)
        if landmark:
            h = max(h, landmark)
        big = fp.area > 900 or p.get("building") in {
            "industrial",
            "commercial",
            "retail",
            "warehouse",
        }
        key = str(p.get("@id", name))
        grey = big or stable(key) % 10 < 3
        roof = (
            (len(ROOF_RED) + stable(key) % len(ROOF_GREY)) if grey else stable(key) % len(ROOF_RED)
        )
        ridge = 0 if big else min(7.0, max(2.0, math.sqrt(fp.area) * 0.35))
        add(0, fp, 0, h, -1, 1 if landmark else 0)
        if ridge:
            for i, slab in enumerate(roof_steps(fp)):
                if slab is not None:
                    add(1, slab, h + ridge * i / 2, h + ridge * (i + 1) / 2, roof, 0)
        else:
            add(1, fp, h, h + 0.6, roof, 0)
    return recs


def jitter_grid(poly, step: float, seed: int) -> list:
    rng = np.random.default_rng(seed)
    minx, miny, maxx, maxy = poly.bounds
    xs = np.arange(minx, maxx, step)
    ys = np.arange(miny, maxy, step)
    if not len(xs) or not len(ys):
        return []
    gx, gy = np.meshgrid(xs, ys)
    gx = gx.ravel() + rng.uniform(-step * 0.45, step * 0.45, gx.size)
    gy = gy.ravel() + rng.uniform(-step * 0.45, step * 0.45, gy.size)
    inside = shapely.contains_xy(poly, gx, gy)
    return [geometry.Point(x, y) for x, y in zip(gx[inside], gy[inside], strict=True)]


def build_trees(seq_trees: Path, forests: list, rivers: list, water, spacing: float) -> dict:
    """Tree points as a flat integer list (1e-5 degrees): OSM trees and rows, a dense band along
    forest edges, a sparse forest interior and riparian trees along the rivers."""
    pts = []
    for f in read_seq(seq_trees):
        g = to_m(shape(f["geometry"]))
        if g.geom_type == "Point":
            pts.append(g)
        elif g.geom_type == "LineString":  # tree rows
            pts += [g.interpolate(d) for d in np.arange(0, g.length, 9.0)]
    for i, poly in enumerate(forests):
        inner = poly.buffer(-60)
        edge = poly.difference(inner) if not inner.is_empty else poly
        pts += jitter_grid(edge, spacing, i)
        if not inner.is_empty:
            pts += jitter_grid(inner, spacing * 3, i + 100_000)
    no_water = prep(water) if water is not None else None
    for river in rivers:  # riparian green on both banks
        for side in (-1, 1):
            off = river.offset_curve(34 * side)
            for d in np.arange(0, off.length, 24.0):
                p = off.interpolate(d)
                if not no_water or not no_water.contains(p):
                    pts.append(p)
    xy = np.array([(p.x, p.y) for p in pts])
    lon, lat = TO_LL.transform(xy[:, 0], xy[:, 1])
    flat = np.round(np.column_stack([lon, lat]) * 1e5).astype(np.int64).ravel()
    return {"scale": 1e5, "n": len(pts), "pts": flat.tolist()}


# --- DEM -----------------------------------------------------------------------------------------


def tile_xy(lon: float, lat: float, z: int) -> tuple[int, int]:
    n = 2**z
    x = int((lon + 180) / 360 * n)
    y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n)
    return x, y


def fetch(url: str, dest: Path) -> None:
    if dest.exists():
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(3):  # network only: retry with backoff
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=30) as r:
                dest.write_bytes(r.read())
            return
        except OSError as e:
            log.warning("fetch %s failed (%s), retry %d", url, e, attempt + 1)
            time.sleep(2**attempt)
    raise SystemExit(f"could not download {url}")


OVERVIEW_KINDS = {
    ("landuse", "forest"): "forest",
    ("natural", "wood"): "forest",
    ("landuse", "farmland"): "farmland",
    ("landuse", "meadow"): "meadow",
    ("landuse", "orchard"): "orchard",
    ("landuse", "vineyard"): "orchard",
    ("landuse", "residential"): "residential",
    ("landuse", "commercial"): "residential",
    ("landuse", "industrial"): "residential",
    ("landuse", "retail"): "residential",
    ("natural", "water"): "water",
    ("landuse", "reservoir"): "water",
}


def build_overview(seq_land: Path, seq_lines: Path, detail) -> list[dict]:
    """Land cover, rivers and main roads around the city, simplified, outside `detail` (m)."""
    feats = []
    for f in read_seq(seq_land):
        p = f["properties"]
        kind = next((v for (k, val), v in OVERVIEW_KINDS.items() if p.get(k) == val), None)
        if not kind:
            continue
        g = shapely.make_valid(to_m(shape(f["geometry"])).simplify(25.0))
        if g.area < 40_000:
            continue
        g = g.difference(detail)
        if not g.is_empty and g.area > 5_000:
            feats.append(feature(to_ll(g), {"kind": kind}))
    for f in read_seq(seq_lines):
        p = f["properties"]
        hw = (p.get("highway") or "").removesuffix("_link")
        if p.get("waterway") == "river":
            props = {"kind": "waterway", "class": "river"}
        elif hw in {"motorway", "trunk", "primary", "secondary"}:
            props = {"kind": "road", "class": "major"}
        elif p.get("railway") == "rail" and p.get("service") is None:
            props = {"kind": "rail"}
        else:
            continue
        g = to_m(shape(f["geometry"])).simplify(15.0).difference(detail)
        if not g.is_empty:
            feats.append(feature(to_ll(g), props))
    return feats


def build_labels(seq_points: Path, seq_rivers: Path, bbox: list[float]) -> list[dict]:
    """Named hills and rivers inside `bbox`: one label per name (rivers at their middle)."""
    w, s, e, n = bbox
    out, seen = [], set()
    for f in read_seq(seq_points):
        p = f["properties"]
        name = p.get("name")
        lon, lat = f["geometry"]["coordinates"][:2]
        if name and name not in seen and w <= lon <= e and s <= lat <= n:
            seen.add(name)
            ele = p.get("ele")
            out.append(
                {"name": name, "kind": "hill", "point": [round(lon, 5), round(lat, 5)], "ele": ele}
            )
    rivers: dict[str, list] = {}
    for f in read_seq(seq_rivers):
        name = f["properties"].get("name")
        if name:
            rivers.setdefault(name, []).append(to_m(shape(f["geometry"])))
    box_m = to_m(geometry.box(w, s, e, n))
    for name, parts in rivers.items():
        merged = ops.unary_union(parts)
        if merged.geom_type == "MultiLineString":
            merged = ops.linemerge(merged)
        line = merged.intersection(box_m)
        if line.is_empty:
            continue
        longest = max(getattr(line, "geoms", [line]), key=lambda g: g.length)
        if longest.length < 1500:
            continue
        lon, lat = TO_LL.transform(*longest.interpolate(0.5, normalized=True).coords[0])
        out.append({"name": name, "kind": "river", "point": [round(lon, 5), round(lat, 5)]})
    return out


def build_contours(dem_dir: Path, z: int, bbox: list[float], step: int = 10) -> list[dict]:
    """Contour lines from the Terrarium tiles at zoom `z`, lightly smoothed, every `step` m."""
    from contourpy import contour_generator  # only this step needs it (matplotlib dependency)

    x0, y0 = tile_xy(bbox[0], bbox[3], z)
    x1, y1 = tile_xy(bbox[2], bbox[1], z)
    rows = []
    for y in range(y0, y1 + 1):
        row = []
        for x in range(x0, x1 + 1):
            a = np.asarray(
                Image.open(dem_dir / str(z) / str(x) / f"{y}.webp").convert("RGB"), dtype=np.float64
            )
            row.append(a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768)
        rows.append(np.hstack(row))
    elev = np.vstack(rows)
    k = 5  # box blur (≈ 60 m): contours of the landform, not of every terrace
    pad = np.pad(elev, k // 2, mode="edge")
    sm = np.zeros_like(elev)
    for dy in range(k):
        for dx in range(k):
            sm += pad[dy : dy + elev.shape[0], dx : dx + elev.shape[1]]
    sm /= k * k
    size = 512
    nx, ny = elev.shape[1], elev.shape[0]
    lon = (x0 + (np.arange(nx) + 0.5) / size) / 2**z * 360 - 180
    merc_y = y0 + (np.arange(ny) + 0.5) / size
    lat = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * merc_y / 2**z))))
    gen = contour_generator(lon, lat, sm)
    box = geometry.box(*bbox)
    feats = []
    lo, hi = int(np.floor(sm.min() / step) * step), int(np.ceil(sm.max() / step) * step)
    for level in range(lo, hi + 1, step):
        for line in gen.lines(level):
            if len(line) < 6:
                continue
            g = to_ll(to_m(geometry.LineString(line)).simplify(6.0)).intersection(box)
            if not g.is_empty and to_m(g).length > 150:
                feats.append(feature(g, {"ele": level, "index": int(level % 50 == 0)}))
    return feats


def fetch_dem(bbox: list[float], zooms: range, out: Path, wide: list[float] | None = None) -> int:
    """Terrarium tiles of `bbox`; zooms below the last one cover `wide` (the overview area)."""
    n = 0
    for z in zooms:
        b = wide if wide and z < zooms[-1] else bbox
        x0, y0 = tile_xy(b[0], b[3], z)
        x1, y1 = tile_xy(b[2], b[1], z)
        last, m = 2**z - 1, 1  # one tile of margin: the 3D camera looks past the box
        for x in range(max(0, x0 - m), min(last, x1 + m) + 1):
            for y in range(max(0, y0 - m), min(last, y1 + m) + 1):
                fetch(DEM_URL.format(z=z, x=x, y=y), out / str(z) / str(x) / f"{y}.webp")
                n += 1
    fetch(DEM_ATTRIBUTION_URL, out / "attribution_full.json")
    return n


def main() -> None:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument(
        "--pbf", type=Path, required=True, help="Geofabrik extract (pipeline acquire stage)"
    )
    ap.add_argument(
        "--bbox",
        type=float,
        nargs=4,
        default=[8.93, 48.46, 9.15, 48.58],
        metavar=("W", "S", "E", "N"),
    )
    ap.add_argument(
        "--dem-bbox",
        type=float,
        nargs=4,
        default=[8.90, 48.43, 9.20, 48.61],
        metavar=("W", "S", "E", "N"),
    )
    ap.add_argument(
        "--dem-zooms",
        type=int,
        nargs=2,
        default=[8, 12],
        help="first and last zoom (z12 ≈ 12 m/px)",
    )
    ap.add_argument(
        "--tree-spacing", type=float, default=30.0, help="metres between trees along forest edges"
    )
    ap.add_argument(
        "--overview-bbox",
        type=float,
        nargs=4,
        default=[8.70, 48.33, 9.40, 48.70],
        metavar=("W", "S", "E", "N"),
        help="area of the simplified overview layer (zoomed out)",
    )
    ap.add_argument("--out", type=Path, default=WEB / "public" / "basemap" / "illustrated")
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if not args.pbf.exists():
        raise SystemExit(f"PBF not found: {args.pbf} (run the pipeline acquire stage first)")
    args.out.mkdir(parents=True, exist_ok=True)
    t0 = time.time()

    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        clip = clip_pbf = tmp / "clip.osm.pbf"
        w, s, e, n = args.bbox
        run(
            [
                "osmium",
                "extract",
                "-b",
                f"{w},{s},{e},{n}",
                "-s",
                "smart",
                "-O",
                "-o",
                str(clip),
                str(args.pbf),
            ]
        )
        land = export(
            clip,
            tmp,
            "land",
            ["wr/landuse", "wr/natural", "wr/leisure", "wr/waterway=riverbank"],
            "polygon",
        )
        lines = export(clip, tmp, "lines", ["w/highway", "w/railway", "w/waterway"], "linestring")
        bldg = export(clip, tmp, "bldg", ["wr/building"], "polygon")
        trees = export(
            clip, tmp, "trees", ["n/natural=tree", "w/natural=tree_row"], "point,linestring"
        )

        clip = to_m(geometry.box(w, s, e, n))
        base, forests, rivers = build_base(land, lines, clip)
        water_polys = [
            to_m(shape(f["geometry"])).buffer(0) for f in base if f["properties"]["kind"] == "water"
        ]
        water = ops.unary_union(water_polys) if water_polys else None
        write_json(args.out / "base.geojson", {"type": "FeatureCollection", "features": base})
        write_json(
            args.out / "buildings.json",
            {"roofs": ROOF_RED + ROOF_GREY, "records": build_buildings(bldg)},
        )
        write_json(
            args.out / "trees.json", build_trees(trees, forests, rivers, water, args.tree_spacing)
        )

        points = export(clip_pbf, tmp, "peaks", ["n/natural=peak", "n/natural=hill"], "point")
        named_rivers = export(clip_pbf, tmp, "rivers", ["w/waterway=river"], "linestring")
        write_json(args.out / "labels.json", build_labels(points, named_rivers, args.bbox))

        ow, os_, oe, on = args.overview_bbox
        wide = tmp / "wide.osm.pbf"
        run(
            [
                "osmium",
                "extract",
                "-b",
                f"{ow},{os_},{oe},{on}",
                "-s",
                "smart",
                "-O",
                "-o",
                str(wide),
                str(args.pbf),
            ]
        )
        wide_land = export(wide, tmp, "wland", ["wr/landuse", "wr/natural"], "polygon")
        wide_lines = export(
            wide, tmp, "wlines", ["w/highway", "w/railway", "w/waterway=river"], "linestring"
        )
        overview = build_overview(wide_land, wide_lines, clip)
        write_json(
            args.out / "overview.geojson", {"type": "FeatureCollection", "features": overview}
        )

    dem_dir = args.out / "dem"
    zooms = range(args.dem_zooms[0], args.dem_zooms[1] + 1)
    tiles = fetch_dem(args.dem_bbox, zooms, dem_dir, wide=args.overview_bbox)
    contours = build_contours(dem_dir, zooms[-1], args.bbox)
    write_json(args.out / "contours.geojson", {"type": "FeatureCollection", "features": contours})
    full = json.loads((dem_dir / "attribution_full.json").read_text())
    (dem_dir / "attribution_full.json").unlink()
    meta = {
        "bbox": args.bbox,
        "overview_bbox": args.overview_bbox,
        "dem": {
            "tileSize": 512,
            "encoding": "terrarium",
            "minzoom": zooms[0],
            "maxzoom": zooms[-1],
        },
        "dem_sources": [
            {k: a.get(k) for k in ("source", "name", "producer", "license")}
            for a in full
            if a.get("source") in {"debw", "debw025", "glo30"}
        ],
    }
    write_json(args.out / "meta.json", meta)
    log.info("done in %.0f s: %d DEM tiles", time.time() - t0, tiles)


if __name__ == "__main__":
    main()
