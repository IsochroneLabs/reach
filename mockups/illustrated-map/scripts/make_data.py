"""Build the data of the illustrated map mockup (mockups/illustrated-map/README.md).

Inputs: the clipped Geofabrik extract the pipeline already downloads (no Overpass) and a few
Mapterhorn terrain tiles, fetched once and cached. Outputs go to `public/data/` (git-ignored):

- `base.geojson`      land cover, water, waterways, roads, rail (kind / class properties)
- `buildings.json`    walls and two stepped roof slabs per house (compact, see build_buildings)
- `trees.json`        OSM trees, tree rows, trees along forest edges and rivers (compact)
- `bus.geojson`       ways used by bus route relations
- `places.json`       campus areas, Mensas (from config/campus.yaml), main station (OSM)
- `cells.json`        Zensus 100 m cells with buildings: id, centre, elevation
- `elevation.json`    coarse elevation grid for climbs and profiles
- `dem/{z}/{x}/{y}.webp` + `dem/attribution.json`  Terrarium tiles (512 px) for MapLibre terrain

Run from the repository root (needs the `osmium` CLI):

    uv run --package reach-pipeline python mockups/illustrated-map/scripts/make_data.py \
        --pbf data/raw/<run_id>/osm/tuebingen-regbez-latest.osm.pbf
"""

from __future__ import annotations

import argparse
import hashlib
import io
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
import yaml
from PIL import Image
from pyproj import Transformer
from shapely import affinity, geometry, ops
from shapely.geometry import shape
from shapely.prepared import prep

log = logging.getLogger("mockup")

HERE = Path(__file__).resolve().parent.parent
DEM_URL = "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp"
DEM_ATTRIBUTION_URL = "https://download.mapterhorn.com/attribution.json"
USER_AGENT = "reach-mockup/0.1 (course project; one-off tile cache)"

TO_M = Transformer.from_crs(4326, 25832, always_xy=True)
TO_LL = Transformer.from_crs(25832, 4326, always_xy=True)
TO_3035 = Transformer.from_crs(4326, 3035, always_xy=True)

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


def feature(g, props: dict) -> dict:
    return {"type": "Feature", "properties": props, "geometry": rounded(g)}


def write_json(path: Path, obj) -> None:
    path.write_text(json.dumps(obj, separators=(",", ":")))
    log.info("wrote %s (%.0f KB)", path.relative_to(HERE), path.stat().st_size / 1024)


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


def build_base(seq_land: Path, seq_lines: Path) -> tuple[list[dict], list, list]:
    feats, forests, rivers = [], [], []
    for f in read_seq(seq_land):
        p = f["properties"]
        kind = next((v for (k, val), v in LAND.items() if p.get(k) == val), None)
        if not kind:
            continue
        g = to_m(shape(f["geometry"])).simplify(2.0)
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


def build_buildings(seq: Path, cells: dict[str, list]) -> list[list]:
    """Compact records [part, base_dm, top_dm, roof_colour, landmark, ring...]; part 0 wall, 1 roof.

    `src/data.ts` expands them into GeoJSON in the browser (keeps the file a few MB).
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
        # cells with a building count as places to live (mock heatmap only)
        if fp.area >= 40:
            lon, lat = TO_LL.transform(fp.centroid.x, fp.centroid.y)
            x, y = TO_3035.transform(lon, lat)
            cid = f"CRS3035RES100mN{int(y // 100) * 100}E{int(x // 100) * 100}"
            cells.setdefault(cid, [int(y // 100) * 100 + 50, int(x // 100) * 100 + 50])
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


def build_bus(seq: Path) -> list[dict]:
    lines = [to_m(shape(f["geometry"])) for f in read_seq(seq) if f["properties"].get("highway")]
    merged = ops.linemerge(ops.unary_union(lines)) if lines else None
    if merged is None:
        return []
    parts = list(getattr(merged, "geoms", [merged]))
    return [feature(to_ll(g.simplify(3.0)), {"kind": "bus"}) for g in parts if g.length > 40]


def find_station(seq: Path) -> list[float] | None:
    for f in read_seq(seq):
        if "Hbf" in f["properties"].get("name", "") or "Hauptbahnhof" in f["properties"].get(
            "name", ""
        ):
            c = shape(f["geometry"]).centroid
            return [round(c.x, 5), round(c.y, 5)]
    return None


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


def fetch_dem(bbox: list[float], zooms: range, out: Path) -> int:
    n = 0
    for z in zooms:
        x0, y0 = tile_xy(bbox[0], bbox[3], z)
        x1, y1 = tile_xy(bbox[2], bbox[1], z)
        last, m = 2**z - 1, (1 if z >= zooms[-1] - 2 else 0)  # margin where the camera looks out
        for x in range(max(0, x0 - m), min(last, x1 + m) + 1):
            for y in range(max(0, y0 - m), min(last, y1 + m) + 1):
                fetch(DEM_URL.format(z=z, x=x, y=y), out / str(z) / str(x) / f"{y}.webp")
                n += 1
    fetch(DEM_ATTRIBUTION_URL, out / "attribution_full.json")
    return n


class Dem:
    """Nearest-pixel elevation from cached Terrarium tiles at one zoom."""

    def __init__(self, root: Path, z: int):
        self.root, self.z, self.cache = root, z, {}

    def __call__(self, lon: float, lat: float) -> float:
        n = 2**self.z
        fx = (lon + 180) / 360 * n
        fy = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
        key = (int(fx), int(fy))
        if key not in self.cache:
            path = self.root / str(self.z) / str(key[0]) / f"{key[1]}.webp"
            img = Image.open(io.BytesIO(path.read_bytes())).convert("RGB")
            a = np.asarray(img, dtype=np.float64)
            self.cache[key] = a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
        a = self.cache[key]
        px = min(a.shape[1] - 1, int((fx - key[0]) * a.shape[1]))
        py = min(a.shape[0] - 1, int((fy - key[1]) * a.shape[0]))
        return float(a[py, px])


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
        default=[8.98, 48.48, 9.12, 48.56],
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
    ap.add_argument("--campus", type=Path, default=Path("config/campus.yaml"))
    ap.add_argument("--out", type=Path, default=HERE / "public" / "data")
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if not args.pbf.exists():
        raise SystemExit(f"PBF not found: {args.pbf} (run the pipeline acquire stage first)")
    args.out.mkdir(parents=True, exist_ok=True)
    t0 = time.time()

    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        clip = tmp / "clip.osm.pbf"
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
        bus = export(clip, tmp, "bus", ["r/route=bus"], "linestring")
        station = export(
            clip, tmp, "station", ["n/railway=station", "w/railway=station"], "point,polygon"
        )

        base, forests, rivers = build_base(land, lines)
        water_polys = [
            to_m(shape(f["geometry"])).buffer(0) for f in base if f["properties"]["kind"] == "water"
        ]
        water = ops.unary_union(water_polys) if water_polys else None
        write_json(args.out / "base.geojson", {"type": "FeatureCollection", "features": base})
        cells_raw: dict[str, list] = {}
        write_json(
            args.out / "buildings.json",
            {"roofs": ROOF_RED + ROOF_GREY, "records": build_buildings(bldg, cells_raw)},
        )
        write_json(
            args.out / "trees.json", build_trees(trees, forests, rivers, water, args.tree_spacing)
        )
        write_json(
            args.out / "bus.geojson", {"type": "FeatureCollection", "features": build_bus(bus)}
        )
        hbf = find_station(station)

    campus = yaml.safe_load(args.campus.read_text())
    places = {
        "campus": [
            {"id": k, "name": v["name"], "point": v["point"]} for k, v in campus["areas"].items()
        ],
        "mensa": [
            {"id": k, "name": v["name"], "point": v["point"]}
            for k, v in campus.get("mensas", {}).items()
        ],
        "station": {"name": "Tübingen Hbf", "point": hbf},
    }
    write_json(args.out / "places.json", places)

    dem_dir = args.out / "dem"
    tiles = fetch_dem(args.dem_bbox, range(args.dem_zooms[0], args.dem_zooms[1] + 1), dem_dir)
    full = json.loads((dem_dir / "attribution_full.json").read_text())
    keep = [a for a in full if a.get("source") in {"debw", "debw025", "glo30"}]
    write_json(dem_dir / "attribution.json", keep)
    (dem_dir / "attribution_full.json").unlink()
    log.info("DEM tiles: %d", tiles)

    dem = Dem(dem_dir, args.dem_zooms[1])
    to_ll3035 = Transformer.from_crs(3035, 4326, always_xy=True)
    cells = []
    for cid, (cy, cx) in sorted(cells_raw.items()):
        lon, lat = to_ll3035.transform(cx, cy)
        cells.append([cid, round(lon, 5), round(lat, 5), round(dem(lon, lat), 1)])
    write_json(args.out / "cells.json", cells)

    step_lon, step_lat = 0.0006, 0.0004
    lons = np.arange(w, e, step_lon)
    lats = np.arange(s, n, step_lat)
    grid = [round(dem(lo, la), 1) for la in lats for lo in lons]
    write_json(
        args.out / "elevation.json",
        {
            "west": w,
            "south": s,
            "dlon": step_lon,
            "dlat": step_lat,
            "nx": len(lons),
            "ny": len(lats),
            "values": grid,
        },
    )
    log.info("done in %.0f s: %d cells", time.time() - t0, len(cells))


if __name__ == "__main__":
    main()
