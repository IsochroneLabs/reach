"""Build the local "Real 3D" data from official LGL data (web/public/basemap/README.md, N46).

Inputs: the LGL Open GeoData ZIPs in `data/raw/lgl/` (LoD2 CityGML buildings and DGM1 terrain,
2 x 2 km tiles, with the `manifest.json` written when they were downloaded) and the Mapterhorn
z12 tiles of the illustrated map (used only outside the DGM1 area). Outputs go to `data/lgl3d/`
and are served by the Vite dev server when `LGL3D_DIR` is set (never committed, never deployed):

- `dem/{z}/{x}/{y}.webp`  Terrarium elevation, 512 px, lossless WebP, z13-16 over the DGM1 area
                          (z16 pixel = 0.79 m at 48.5 N); sampled at pixel centres, bilinear
                          between the 1 m DGM1 nodes, no smoothing
- `b/{E}_{N}.bin`         buildings of one 1 km LoD2 file: wall, roof and ground polygons
                          triangulated, vertices unchanged from LoD2 (EPSG:25832 relative to
                          the 1 km origin, Float32, Z absolute DHHN2016), see write_tile()
- `manifest.json`         sources with SHA-256, data dates, licence, tiles, counts, run stats

More layers, each its own command and manifest section (N46, N47):

- `dom`    DOM1 surface → `dom/` Terrarium tiles for the relief of the drawn map
- `dop`    DOP20 aerial image → `dop/` (`dop-zip` one ZIP at a time, `dop-pyramid` the zooms)
- `trees`  single trees from nDOM = DOM1 - DGM1 → `t/{E}_{N}.bin`, see write_trees()
- `slope`  gradient of the basemap's streets from the DGM1 → `slope.geojson`
- `topo`   DTK10 topographic map → `topo/` (lossless WebP, z12-17)

`check` compares the output with the DGM1 (building bases, terrain tiles) and prints the
numbers for the PR. Run from the repository root (`all` does every step, as on the server, N48):

    uv run --package reach-pipeline python web/scripts/make-lgl3d.py build
    uv run --package reach-pipeline python web/scripts/make-lgl3d.py check
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import logging
import math
import os
import re
import resource
import struct
import sys
import time
import xml.etree.ElementTree as ET
import zipfile
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING

import numpy as np
import shapely
from pyarrow import csv as pacsv
from pyproj import Transformer

if TYPE_CHECKING:
    from PIL import Image

log = logging.getLogger("lgl3d")

ROOT = Path(__file__).resolve().parent.parent.parent
TO_M = Transformer.from_crs(4326, 25832, always_xy=True)
TO_LL = Transformer.from_crs(25832, 4326, always_xy=True)

B = "{http://www.opengis.net/citygml/building/1.0}"
G = "{http://www.opengis.net/gml}"
XAL = "{urn:oasis:names:tc:ciq:xsdschema:xAL:2.0}"
# the one height system both products must share (CityGML srsName, DGM1 CSV metadata)
LOD2_SRS = "urn:adv:crs:ETRS89_UTM32*DE_DHHN2016_NH"
DGM_SRS = ("ETRS89_UTM32", "DE_DHHN2016_NH")

MAGIC = b"RL3D"
VERSION = 1
TILE_PX = 512
# triangle classes in the .bin files; roofs are ROOF + index into header["roof_types"]
WALL, GROUND, ROOF = 0, 1, 2

# ALKIS Dachform (roofType) and the most frequent Gebäudefunktion codes in Tübingen
ROOF_TYPES = {
    "1000": "Flachdach",
    "2100": "Pultdach",
    "2200": "Versetztes Pultdach",
    "3100": "Satteldach",
    "3200": "Walmdach",
    "3300": "Krüppelwalmdach",
    "3400": "Mansardendach",
    "3500": "Zeltdach",
    "3600": "Kegeldach",
    "3700": "Kuppeldach",
    "3800": "Sheddach",
    "3900": "Bogendach",
    "4000": "Turmdach",
    "5000": "Mischform",
    "9999": "Sonstiges (unbekannt)",
}
FUNCTIONS = {
    "31001_1000": "Wohngebäude",
    "31001_1010": "Wohnhaus",
    "31001_1020": "Wohnheim",
    "31001_1024": "Studenten-, Schülerwohnheim",
    "31001_1100": "Gemischt genutztes Gebäude mit Wohnen",
    "31001_1120": "Wohngebäude mit Handel und Dienstleistungen",
    "31001_1121": "Wohn- und Verwaltungsgebäude",
    "31001_1122": "Wohn- und Bürogebäude",
    "31001_1123": "Wohn- und Geschäftsgebäude",
    "31001_1130": "Wohngebäude mit Gewerbe und Industrie",
    "31001_1131": "Wohn- und Betriebsgebäude",
    "31001_1210": "Land- und forstwirtschaftliches Wohngebäude",
    "31001_1220": "Land- und forstwirtschaftliches Wohn- und Betriebsgebäude",
    "31001_1313": "Gartenhaus",
    "31001_2000": "Gebäude für Wirtschaft oder Gewerbe",
    "31001_2010": "Gebäude für Handel und Dienstleistungen",
    "31001_2020": "Bürogebäude",
    "31001_2030": "Kreditinstitut",
    "31001_2050": "Geschäftsgebäude",
    "31001_2071": "Hotel, Motel, Pension",
    "31001_2081": "Gaststätte, Restaurant",
    "31001_2100": "Gebäude für Produktion",
    "31001_2112": "Betriebsgebäude",
    "31001_2120": "Gebäude für Handwerk",
    "31001_2140": "Gebäude für Vorratshaltung",
    "31001_2143": "Lagerhalle, Lagerschuppen, Lagerhaus",
    "31001_2460": "Gebäude zum Parken",
    "31001_2461": "Parkhaus",
    "31001_2463": "Garage",
    "31001_2500": "Gebäude zur Versorgung",
    "31001_2523": "Umformer",
    "31001_2700": "Gebäude für Land- und Forstwirtschaft",
    "31001_2720": "Land- und forstwirtschaftliches Betriebsgebäude",
    "31001_2721": "Scheune",
    "31001_2723": "Schuppen",
    "31001_2724": "Stall",
    "31001_2740": "Treibhaus, Gewächshaus",
    "31001_3000": "Gebäude für öffentliche Zwecke",
    "31001_3010": "Verwaltungsgebäude",
    "31001_3020": "Gebäude für Bildung und Forschung",
    "31001_3021": "Allgemein bildende Schule",
    "31001_3022": "Berufsbildende Schule",
    "31001_3023": "Hochschulgebäude (Fachhochschule, Universität)",
    "31001_3024": "Forschungsinstitut",
    "31001_3030": "Gebäude für kulturelle Zwecke",
    "31001_3031": "Schloss",
    "31001_3032": "Theater, Oper",
    "31001_3034": "Museum",
    "31001_3037": "Bibliothek, Bücherei",
    "31001_3038": "Burg, Festung",
    "31001_3040": "Gebäude für religiöse Zwecke",
    "31001_3041": "Kirche",
    "31001_3043": "Kapelle",
    "31001_3044": "Gemeindehaus",
    "31001_3048": "Kloster",
    "31001_3050": "Gebäude für Gesundheitswesen",
    "31001_3051": "Krankenhaus",
    "31001_3053": "Ärztehaus, Poliklinik",
    "31001_3060": "Gebäude für soziale Zwecke",
    "31001_3065": "Kinderkrippe, Kindergarten, Kindertagesstätte",
    "31001_3071": "Polizei",
    "31001_3072": "Feuerwehr",
    "31001_3091": "Bahnhofsgebäude",
    "31001_3200": "Gebäude für Erholungszwecke",
    "31001_3210": "Gebäude für Sportzwecke",
    "31001_3211": "Sport-, Turnhalle",
    "31001_3221": "Hallenbad",
    "51009_1610": "Überdachung",
    "53001_1800": "Brücke",
}


def peak_rss_mb() -> float:
    r = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return r / 1e6 if sys.platform == "darwin" else r / 1e3  # bytes on macOS, KiB on Linux


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


# ---- DGM1 ---------------------------------------------------------------------------------------

DGM_NAME = re.compile(r"dgm1_32_(\d+)_(\d+)_1_bw_(\d{4})\.xyz$")
DOM_NAME = re.compile(r"dom1_32_(\d+)_(\d+)_1_bw_(\d{4})\.tif$")


@dataclass
class Dgm:
    """DGM1 mosaic: z[j, i] is the height at E = e0 + i + 0.5, N = n1 - j - 0.5 (NaN = no data)."""

    e0: float
    n1: float
    z: np.ndarray
    meta: list[dict]

    def sample(self, e: np.ndarray, n: np.ndarray) -> np.ndarray:
        """Bilinear between the 1 m nodes (exact at a node); NaN outside or next to a gap."""
        fx = np.asarray(e, dtype=np.float64) - self.e0 - 0.5
        fy = self.n1 - np.asarray(n, dtype=np.float64) - 0.5
        h, w = self.z.shape
        i = np.floor(fx).astype(np.int64)
        j = np.floor(fy).astype(np.int64)
        ok = (i >= 0) & (j >= 0) & (i < w - 1) & (j < h - 1)
        # a point exactly on the last node row/column still counts as inside
        i = np.clip(i, 0, w - 2)
        j = np.clip(j, 0, h - 2)
        tx = fx - i
        ty = fy - j
        ok &= (tx <= 1) & (ty <= 1)
        z = self.z
        z00, z01 = z[j, i].astype(np.float64), z[j, i + 1].astype(np.float64)
        z10, z11 = z[j + 1, i].astype(np.float64), z[j + 1, i + 1].astype(np.float64)
        out = (z00 * (1 - tx) + z01 * tx) * (1 - ty) + (z10 * (1 - tx) + z11 * tx) * ty
        return np.where(ok, out, np.nan)


def read_dgm(zips: list[Path], pattern: re.Pattern = DGM_NAME, product: str = "DGM1") -> Dgm:
    """Read the XYZ grids of all DGM1 (or DOM1) ZIPs into one Float32 array (1 km files, cell
    centres at .5 m; Float32 keeps 0.03 mm at 500 m and halves the memory of a large area)."""
    entries = []
    for zp in zips:
        with zipfile.ZipFile(zp) as zf:
            for name in zf.namelist():
                m = pattern.search(name)
                if m:
                    entries.append((zp, name, int(m[1]), int(m[2])))
    if not entries:
        raise SystemExit(f"no {product} .xyz files found")
    es = [e for *_, e, _ in entries]
    ns = [n for *_, n in entries]
    e0, n1 = min(es) * 1000.0, (max(ns) + 1) * 1000.0
    w, h = (max(es) - min(es) + 1) * 1000, (max(ns) - min(ns) + 1) * 1000
    z = np.full((h, w), np.nan, dtype=np.float32)
    meta = []
    opts = pacsv.ReadOptions(column_names=["x", "y", "z"])
    parse = pacsv.ParseOptions(delimiter=" ")
    for zp, name, _, _ in entries:
        with zipfile.ZipFile(zp) as zf:
            t = pacsv.read_csv(io.BytesIO(zf.read(name)), read_options=opts, parse_options=parse)
            csv_name = name[:-4] + ".csv"
            if csv_name in zf.namelist():
                head, row = zf.read(csv_name).decode("utf-8").strip().splitlines()[:2]
                meta.append(dict(zip(head.split(";"), row.split(";"), strict=True)))
        x = t.column("x").to_numpy()
        y = t.column("y").to_numpy()
        i = np.floor(x - e0).astype(np.int64)
        j = np.floor(n1 - y).astype(np.int64)
        if not np.allclose(x - e0 - i, 0.5) or not np.allclose(n1 - y - j, 0.5):
            raise SystemExit(f"{name}: {product} nodes are not on the expected .5 m grid")
        z[j, i] = t.column("z").to_numpy()
    for m in meta:
        if (m.get("Koordinatenreferenzsystem_Lage"), m.get("Koordinatenreferenzsystem_Hoehe")) != (
            DGM_SRS
        ):
            raise SystemExit(f"{product} {m.get('Kachelname')}: unexpected CRS {m}")
    log.info(
        product + ": %d files, %d x %d m, %d nodes without data",
        len(entries),
        w,
        h,
        int(np.isnan(z).sum()),
    )
    return Dgm(e0, n1, z, meta)


def read_grid_tif(zips: list[Path], pattern: re.Pattern, product: str) -> Dgm:
    """Read 1 km GeoTIFF grids (DOM1: 1000 x 1000 Float32, 1 m, world file with the centre of
    the upper left cell at .5 m) into one Float32 array like read_dgm."""
    from PIL import Image

    entries = []
    for zp in zips:
        with zipfile.ZipFile(zp) as zf:
            for name in zf.namelist():
                m = pattern.search(name)
                if m:
                    entries.append((zp, name, int(m[1]), int(m[2])))
    if not entries:
        raise SystemExit(f"no {product} .tif files found")
    es = [e for *_, e, _ in entries]
    ns = [n for *_, n in entries]
    e0, n1 = min(es) * 1000.0, (max(ns) + 1) * 1000.0
    w, h = (max(es) - min(es) + 1) * 1000, (max(ns) - min(ns) + 1) * 1000
    z = np.full((h, w), np.nan, dtype=np.float32)
    meta = []
    for zp, name, ke, kn in entries:
        with zipfile.ZipFile(zp) as zf:
            tfw = [float(v) for v in zf.read(name[:-4] + ".tfw").decode().split()]
            if tfw[:4] != [1.0, 0.0, 0.0, -1.0] or (tfw[4], tfw[5]) != (
                ke * 1000 + 0.5,
                kn * 1000 + 999.5,
            ):
                raise SystemExit(f"{name}: unexpected world file {tfw}")
            a = np.asarray(Image.open(io.BytesIO(zf.read(name))), dtype=np.float32)
            head, row = zf.read(name[:-4] + ".csv").decode("utf-8").strip().splitlines()[:2]
            meta.append(dict(zip(head.split(";"), row.split(";"), strict=True)))
        if a.shape != (1000, 1000):
            raise SystemExit(f"{name}: unexpected size {a.shape}")
        j0 = int(n1 - (kn + 1) * 1000)
        i0 = int(ke * 1000 - e0)
        z[j0 : j0 + 1000, i0 : i0 + 1000] = a
    for m in meta:
        crs = (m.get("Koordinatenreferenzsystem_Lage"), m.get("Koordinatenreferenzsystem_Hoehe"))
        if crs != DGM_SRS:
            raise SystemExit(f"{product} {m.get('Kachelname')}: unexpected CRS {m}")
    log.info("%s: %d files, %d x %d m", product, len(entries), w, h)
    return Dgm(e0, n1, z, meta)


# ---- Terrarium tiles ----------------------------------------------------------------------------


def tile_range(bbox_ll: tuple[float, float, float, float], z: int) -> tuple[int, int, int, int]:
    """Tile x0, x1, y0, y1 (inclusive) covering a lon/lat bbox."""
    w, s, e, n = bbox_ll

    def txy(lon: float, lat: float) -> tuple[int, int]:
        k = 2**z
        x = int((lon + 180) / 360 * k)
        y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * k)
        return x, y

    x0, y0 = txy(w, n)
    x1, y1 = txy(e, s)
    return x0, x1, y0, y1


def pixel_lnglat(z: int, x: int, y: int, size: int = TILE_PX) -> tuple[np.ndarray, np.ndarray]:
    """Lon/lat of the pixel centres of a tile (MapLibre places DEM pixels at cell centres)."""
    k = (np.arange(size) + 0.5) / size
    mx = (x + k) / 2**z
    my = (y + k) / 2**z
    lon = mx * 360 - 180
    lat = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * my))))
    return np.meshgrid(lon, lat)


def decode_terrarium(img: Image.Image) -> np.ndarray:
    # Pillow is imported where tiles are read or written (only those commands need it)
    a = np.asarray(img.convert("RGB"), dtype=np.float64)
    return a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768


def read_terrarium(path: Path) -> np.ndarray:
    from PIL import Image

    return decode_terrarium(Image.open(path))


def encode_terrarium(h: np.ndarray) -> Image.Image:
    """Terrarium RGB, rounded to 1/256 m (3.9 mm steps, at most 2 mm off)."""
    from PIL import Image

    v = np.round((h + 32768) * 256).astype(np.int64)
    rgb = np.stack([v // 65536, (v // 256) % 256, v % 256], axis=-1).astype(np.uint8)
    return Image.fromarray(rgb, "RGB")


class Fallback:
    """Heights outside the DGM1 area from the illustrated map's Mapterhorn tiles (one zoom)."""

    def __init__(self, dem_dir: Path, z: int, bbox_ll: tuple[float, float, float, float]):
        x0, x1, y0, y1 = tile_range(bbox_ll, z)
        x0, x1, y0, y1 = x0 - 1, x1 + 1, y0 - 1, y1 + 1
        rows = []
        for ty in range(y0, y1 + 1):
            row = []
            for tx in range(x0, x1 + 1):
                row.append(self._tile(dem_dir, z, tx, ty))
            rows.append(np.hstack(row))
        self.h = np.vstack(rows)
        self.z, self.x0, self.y0 = z, x0, y0

    @staticmethod
    def _tile(dem_dir: Path, z: int, x: int, y: int) -> np.ndarray:
        """A tile, or the matching quarter of its parent enlarged (nearest) where it is missing."""
        p = dem_dir / str(z) / str(x) / f"{y}.webp"
        if p.exists():
            return read_terrarium(p)
        if z <= 8:
            raise SystemExit(f"missing fallback DEM tile {p}")
        parent = Fallback._tile(dem_dir, z - 1, x // 2, y // 2)
        half = TILE_PX // 2
        q = parent[(y % 2) * half : (y % 2 + 1) * half, (x % 2) * half : (x % 2 + 1) * half]
        return np.repeat(np.repeat(q, 2, axis=0), 2, axis=1)

    def sample(self, lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
        k = 2**self.z
        mx = (lon + 180) / 360 * k
        my = (1 - np.arcsinh(np.tan(np.radians(lat))) / np.pi) / 2 * k
        fx = (mx - self.x0) * TILE_PX - 0.5
        fy = (my - self.y0) * TILE_PX - 0.5
        i = np.clip(np.floor(fx).astype(np.int64), 0, self.h.shape[1] - 2)
        j = np.clip(np.floor(fy).astype(np.int64), 0, self.h.shape[0] - 2)
        tx, ty = fx - i, fy - j
        top = self.h[j, i] * (1 - tx) + self.h[j, i + 1] * tx
        bot = self.h[j + 1, i] * (1 - tx) + self.h[j + 1, i + 1] * tx
        return top * (1 - ty) + bot * ty


def dgm_extent(dgm: Dgm) -> tuple[float, float, float, float]:
    """E/N extent of the nodes with data (half a metre beyond the outer nodes)."""
    rows = np.flatnonzero(~np.isnan(dgm.z).all(axis=1))
    cols = np.flatnonzero(~np.isnan(dgm.z).all(axis=0))
    return (dgm.e0 + cols[0], dgm.n1 - rows[-1] - 1, dgm.e0 + cols[-1] + 1, dgm.n1 - rows[0])


def dgm_bbox_ll(dgm: Dgm) -> tuple[float, float, float, float]:
    e0, n0, e1, n1 = dgm_extent(dgm)
    lon, lat = TO_LL.transform(np.array([e0, e1, e0, e1]), np.array([n0, n0, n1, n1]))
    return float(lon.min()), float(lat.min()), float(lon.max()), float(lat.max())


def build_dem(
    dgm: Dgm, fallback: Fallback | None, out: Path, zooms: range, subdir: str = "dem"
) -> dict:
    """Terrarium tiles over the DGM1 (or DOM1) area; pixels outside it from the fallback tiles."""
    bbox = dgm_bbox_ll(dgm)
    ranges, n_tiles, n_bytes, filled = {}, 0, 0, 0
    for z in zooms:
        x0, x1, y0, y1 = tile_range(bbox, z)
        ranges[str(z)] = [x0, x1, y0, y1]
        for x in range(x0, x1 + 1):
            for y in range(y0, y1 + 1):
                lon, lat = pixel_lnglat(z, x, y)
                e, n = TO_M.transform(lon, lat)
                h = dgm.sample(e, n)
                gap = np.isnan(h)
                if gap.any():
                    if fallback is None:
                        raise SystemExit(f"tile {z}/{x}/{y} leaves the DGM1 area; need --fallback")
                    h[gap] = fallback.sample(lon[gap], lat[gap])
                    filled += int(gap.sum())
                img = encode_terrarium(h)
                p = out / subdir / str(z) / str(x) / f"{y}.webp"
                p.parent.mkdir(parents=True, exist_ok=True)
                img.save(p, "WEBP", lossless=True, quality=100, method=4)
                if n_tiles == 0:  # lossless means lossless: check one round trip
                    back = read_terrarium(p)
                    if not np.array_equal(back, decode_terrarium(img)):
                        raise SystemExit("WebP round trip changed the heights")
                n_tiles += 1
                n_bytes += p.stat().st_size
        log.info("%s z%d: %d tiles", subdir, z, (x1 - x0 + 1) * (y1 - y0 + 1))
    return {
        "tileSize": TILE_PX,
        "encoding": "terrarium",
        "minzoom": zooms.start,
        "maxzoom": zooms.stop - 1,
        "ranges": ranges,
        "bbox": [round(v, 6) for v in bbox],
        "tiles": n_tiles,
        "bytes": n_bytes,
        "fallback_pixels": filled,
    }


# ---- LoD2 ---------------------------------------------------------------------------------------

LOD2_NAME = re.compile(r"LoD2_32_(\d+)_(\d+)_1_BW\.gml$")


def ring_coords(ring: ET.Element) -> np.ndarray:
    pl = ring.find(f"{G}posList")
    if pl is None:
        vals = [float(v) for p in ring.iter(f"{G}pos") for v in p.text.split()]
    else:
        vals = [float(v) for v in pl.text.split()]
    a = np.array(vals, dtype=np.float64).reshape(-1, 3)
    if len(a) > 1 and np.array_equal(a[0], a[-1]):
        a = a[:-1]
    return a


def triangulate(rings: list[np.ndarray]) -> np.ndarray:
    """Triangles of one planar 3D polygon as indices into the stacked ring vertices.

    The polygon is projected onto the coordinate plane its normal is closest to (no rotation, so
    the 3D vertices stay exactly the LoD2 ones), then triangulated: quads directly, everything
    else by a constrained Delaunay triangulation that respects holes. Every triangle keeps the
    orientation of its polygon (CityGML: outer surfaces face outwards), so the viewer can light
    it from its normal alone.
    """
    tris, normal = _triangulate(rings)
    if len(tris) == 0:
        return tris
    pts = np.vstack(rings)
    a, b, c = pts[tris[:, 0]], pts[tris[:, 1]], pts[tris[:, 2]]
    flip = np.cross(b - a, c - a) @ normal < 0
    tris[flip] = tris[flip][:, [0, 2, 1]]
    return tris


def _triangulate(rings: list[np.ndarray]) -> tuple[np.ndarray, np.ndarray]:
    """Triangles in any orientation and the polygon's Newell normal."""
    none = (np.empty((0, 3), dtype=np.int64), np.zeros(3))
    ext = rings[0]
    if len(ext) < 3:
        return none
    nx = ny = nz = 0.0  # Newell normal
    for a, b in zip(ext, np.roll(ext, -1, axis=0), strict=True):
        nx += (a[1] - b[1]) * (a[2] + b[2])
        ny += (a[2] - b[2]) * (a[0] + b[0])
        nz += (a[0] - b[0]) * (a[1] + b[1])
    newell = np.array([nx, ny, nz])
    normal = np.abs(newell)
    if normal.max() < 1e-9:
        return none
    keep = [k for k in range(3) if k != int(normal.argmax())]
    flat = [r[:, keep] for r in rings]
    if len(rings) == 1 and len(ext) == 3:
        return np.array([[0, 1, 2]]), newell
    if len(rings) == 1 and len(ext) == 4:
        p = flat[0]

        def area(i: int, j: int, k: int) -> float:
            return (p[j, 0] - p[i, 0]) * (p[k, 1] - p[i, 1]) - (p[k, 0] - p[i, 0]) * (
                p[j, 1] - p[i, 1]
            )

        if area(0, 1, 2) * area(0, 2, 3) > 0:
            return np.array([[0, 1, 2], [0, 2, 3]]), newell
        return np.array([[1, 2, 3], [1, 3, 0]]), newell
    index = {}
    base = 0
    for r in flat:
        for k, (u, v) in enumerate(r):
            index.setdefault((u, v), base + k)
        base += len(r)
    try:
        poly = shapely.Polygon(flat[0], flat[1:])
        tris = shapely.constrained_delaunay_triangles(poly)
    except shapely.errors.GEOSException:
        return none
    out = []
    for t in shapely.get_parts(tris):
        c = shapely.get_coordinates(t)[:3]
        try:
            out.append([index[(u, v)] for u, v in c])
        except KeyError:  # a vertex GEOS added (invalid polygon): drop the triangle
            continue
    return np.array(out, dtype=np.int64).reshape(-1, 3), newell


@dataclass
class Building:
    gml_id: str
    function: str | None
    roof: str | None
    measured: float | None
    address: str | None
    polys: list[tuple[int, list[np.ndarray]]]  # (class, rings)
    unit_roofs: list[str]


def read_building(el: ET.Element, roof_index: dict[str, int]) -> Building:
    units = [el, *el.findall(f"{B}consistsOfBuildingPart/{B}BuildingPart")]
    polys: list[tuple[int, list[np.ndarray]]] = []
    roofs: list[str] = []
    heights = []
    for u in units:
        rt = u.findtext(f"{B}roofType") or el.findtext(f"{B}roofType") or "9999"
        mh = u.findtext(f"{B}measuredHeight")
        if mh is not None:
            heights.append(float(mh))
        if u is not el or len(units) == 1:
            roofs.append(rt)
        for bb in u.findall(f"{B}boundedBy"):
            for surf in bb:
                kind = surf.tag.rsplit("}", 1)[-1]
                if kind == "WallSurface":
                    cls = WALL
                elif kind == "GroundSurface":
                    cls = GROUND
                elif kind == "RoofSurface":
                    cls = ROOF + roof_index.setdefault(rt, len(roof_index))
                else:  # ClosureSurface: virtual, closes open sides; not drawn
                    continue
                for poly in surf.iter(f"{G}Polygon"):
                    rings = [ring_coords(r) for r in poly.iter(f"{G}LinearRing")]
                    polys.append((cls, rings))
    street = el.findtext(f".//{XAL}ThoroughfareName")
    number = el.findtext(f".//{XAL}ThoroughfareNumber")
    address = f"{street} {number}" if street and number else street
    main = el.findtext(f"{B}roofType") or (Counter(roofs).most_common(1)[0][0] if roofs else None)
    return Building(
        gml_id=el.get(f"{G}id"),
        function=el.findtext(f"{B}function"),
        roof=main,
        measured=max(heights) if heights else None,
        address=address,
        polys=polys,
        unit_roofs=roofs,
    )


def block_polys(b: Building) -> list[tuple[int, list[np.ndarray]]]:
    """A building without roof surfaces: walls and a flat roof at ground + measured height."""
    out = []
    for cls, rings in b.polys:
        if cls != GROUND:
            continue
        ring = rings[0]
        top = ring.copy()
        top[:, 2] = ring[:, 2].min() + (b.measured or 0.0)
        out.append((ROOF, [top]))
        for a, c in zip(ring, np.roll(ring, -1, axis=0), strict=True):
            ta, tc = a.copy(), c.copy()
            ta[2] = tc[2] = top[0, 2]
            out.append((WALL, [np.array([a, c, tc, ta])]))
    return out


def lnglat_poly(e0: float, n0: float) -> tuple[list[float], list[float], float]:
    """Quadratic fit of EPSG:25832 (local km) to lon/lat over the tile; residual in metres."""
    u, v = np.meshgrid(np.linspace(-0.3, 1.3, 33), np.linspace(-0.3, 1.3, 33))
    u, v = u.ravel(), v.ravel()
    lon, lat = TO_LL.transform(e0 + u * 1000, n0 + v * 1000)
    a = np.stack([np.ones_like(u), u, v, u * u, u * v, v * v], axis=1)
    c_lon = np.linalg.lstsq(a, lon, rcond=None)[0]
    c_lat = np.linalg.lstsq(a, lat, rcond=None)[0]
    e, n = TO_M.transform(a @ c_lon, a @ c_lat)
    resid = float(np.hypot(e - (e0 + u * 1000), n - (n0 + v * 1000)).max())
    return c_lon.tolist(), c_lat.tolist(), resid


def write_tile(
    path: Path,
    header: dict,
    pos: np.ndarray,
    tri: np.ndarray,
    tri_b: np.ndarray,
    tri_c: np.ndarray,
    edges: np.ndarray,
) -> int:
    """Binary tile, little endian, every block 4-byte aligned:

    "RL3D", uint32 version, uint32 header length, header JSON (UTF-8, space padded),
    Float32 positions [v*3] (x, y relative to the 1 km origin, z absolute),
    Uint32 triangle indices [t*3], Uint16 building index [t], Uint8 class [t] (padded),
    Uint32 edge indices [e*2] (polygon outlines, without triangulation diagonals).
    Typed-array views on this buffer go straight into three.js, no parser.
    """
    hj = json.dumps(header, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    hj += b" " * (-len(hj) % 4)
    cls = tri_c.astype(np.uint8).tobytes()
    cls += b"\0" * (-len(cls) % 4)
    tb = tri_b.astype(np.uint16).tobytes()
    tb += b"\0" * (-len(tb) % 4)
    blob = b"".join(
        [
            MAGIC,
            struct.pack("<II", VERSION, len(hj)),
            hj,
            pos.astype("<f4").tobytes(),
            tri.astype("<u4").tobytes(),
            tb,
            cls,
            edges.astype("<u4").tobytes(),
        ]
    )
    path.write_bytes(blob)
    return len(blob)


def read_tile(path: Path) -> tuple[dict, dict[str, np.ndarray]]:
    buf = path.read_bytes()
    if buf[:4] != MAGIC:
        raise SystemExit(f"{path}: not an RL3D tile")
    _, hl = struct.unpack_from("<II", buf, 4)
    header = json.loads(buf[12 : 12 + hl])
    off = 12 + hl
    c = header["counts"]
    out = {}
    for name, dt, n in [
        ("pos", "<f4", c["v"] * 3),
        ("tri", "<u4", c["t"] * 3),
        ("tri_b", "<u2", c["t"]),
        ("tri_c", "u1", c["t"]),
        ("edges", "<u4", c["e"] * 2),
    ]:
        a = np.frombuffer(buf, dtype=dt, count=n, offset=off)
        out[name] = a
        off += a.nbytes + (-a.nbytes % 4)
    out["pos"] = out["pos"].reshape(-1, 3)
    out["tri"] = out["tri"].reshape(-1, 3)
    out["edges"] = out["edges"].reshape(-1, 2)
    return header, out


def build_tile(gml: io.IOBase, e0: float, n0: float, path: Path, stats: Counter) -> dict:
    roof_index: dict[str, int] = {}
    verts: dict[tuple[float, float, float], int] = {}
    tris, tri_b, tri_c = [], [], []
    edges: set[tuple[int, int]] = set()
    buildings = []
    max_err = 0.0
    for ev, el in ET.iterparse(gml, events=("start", "end")):
        if ev == "start":
            if el.tag == f"{G}Envelope" and el.get("srsName") not in (None, LOD2_SRS):
                raise SystemExit(f"{path.name}: unexpected srsName {el.get('srsName')}")
            continue
        if el.tag != f"{B}Building":
            continue
        b = read_building(el, roof_index)
        el.clear()
        stats["buildings"] += 1
        stats["units"] += len(b.unit_roofs)
        stats["units_roof_9999"] += sum(r == "9999" for r in b.unit_roofs)
        polys = b.polys
        if not any(c >= ROOF for c, _ in polys):
            polys = [p for p in polys if p[0] == GROUND] + block_polys(b)
            roof = roof_index.setdefault(b.roof or "9999", len(roof_index))
            polys = [(ROOF + roof if c == ROOF else c, r) for c, r in polys]
            stats["blocks_from_measured_height"] += 1
        if not any(c >= ROOF for c, _ in polys):
            stats["buildings_without_geometry"] += 1
            continue
        bi = len(buildings)
        ground = [r[0][:, 2].min() for c, r in polys if c == GROUND]
        roofz = np.concatenate([r[0][:, 2] for c, r in polys if c >= ROOF])
        buildings.append(
            [
                b.gml_id,
                b.function,
                b.roof,
                None if b.measured is None else round(b.measured, 3),
                round(float(min(ground)), 3) if ground else None,
                round(float(roofz.min()), 3),
                round(float(roofz.max()), 3),
                b.address,
            ]
        )
        for cls, rings in polys:
            stats["polygons"] += 1
            t = triangulate(rings)
            if len(t) == 0:
                stats["polygons_degenerate"] += 1
                continue
            stacked = np.vstack(rings)
            ids = np.empty(len(stacked), dtype=np.int64)
            for k, (x, y, z) in enumerate(stacked):
                key = (x - e0, y - n0, z)
                ids[k] = verts.setdefault(key, len(verts))
            tris.append(ids[t])
            tri_b.append(np.full(len(t), bi))
            tri_c.append(np.full(len(t), cls))
            base = 0
            for r in rings:
                n = len(r)
                a = ids[base : base + n]
                bnext = np.roll(a, -1)
                for p, q in zip(a.tolist(), bnext.tolist(), strict=True):
                    if p != q:
                        edges.add((p, q) if p < q else (q, p))
                base += n
    if len(buildings) > 65535:
        raise SystemExit(f"{path.name}: more than 65535 buildings in one tile")
    pos = np.array(list(verts.keys()), dtype=np.float64).reshape(-1, 3)
    if len(pos):
        max_err = float(np.abs(pos.astype(np.float32).astype(np.float64) - pos).max())
    tri = np.vstack(tris) if tris else np.empty((0, 3), dtype=np.int64)
    tb = np.concatenate(tri_b) if tri_b else np.empty(0, dtype=np.int64)
    tc = np.concatenate(tri_c) if tri_c else np.empty(0, dtype=np.int64)
    ed = np.array(sorted(edges), dtype=np.int64).reshape(-1, 2)
    c_lon, c_lat, resid = lnglat_poly(e0, n0)
    roof_types = [r for r, _ in sorted(roof_index.items(), key=lambda kv: kv[1])]
    header = {
        "origin": [e0, n0],
        "crs": "EPSG:25832 + DHHN2016 (z absolute)",
        "lnglat": {"terms": "1,u,v,u2,uv,v2; u,v = local km", "lon": c_lon, "lat": c_lat},
        "counts": {"v": len(pos), "t": len(tri), "e": len(ed), "b": len(buildings)},
        "roof_types": roof_types,
        "fields": [
            "id",
            "function",
            "roof",
            "measured_height",
            "ground_z",
            "eave_z",
            "ridge_z",
            "address",
        ],
        "buildings": buildings,
    }
    size = write_tile(path, header, pos, tri, tb, tc, ed)
    lon, lat = TO_LL.transform(pos[:, 0] + e0, pos[:, 1] + n0) if len(pos) else ([], [])
    stats["triangles"] += len(tri)
    stats["vertices"] += len(pos)
    return {
        "file": f"b/{path.name}",
        "origin": [e0, n0],
        "bbox": [
            round(float(np.min(lon)), 6),
            round(float(np.min(lat)), 6),
            round(float(np.max(lon)), 6),
            round(float(np.max(lat)), 6),
        ]
        if len(pos)
        else None,
        "buildings": len(buildings),
        "triangles": len(tri),
        "bytes": size,
        "float32_max_error_m": max_err,
        "lnglat_fit_max_error_m": resid,
    }


# ---- build --------------------------------------------------------------------------------------


def lgl_info(zips: list[Path]) -> dict:
    """Data dates and licence named in the LoD2 delivery (INFO_OpenData_LoD2_*.txt)."""
    with zipfile.ZipFile(zips[0]) as zf:
        names = [n for n in zf.namelist() if "INFO_OpenData" in n]
        licence = [n.rsplit("/", 1)[-1] for n in zf.namelist() if n.endswith(".pdf")]
        text = zf.read(names[0]).decode("cp1252") if names else ""
    keep = [
        ln.strip().lstrip("\x95\u2022 ").strip()
        for ln in text.splitlines()
        if any(k in ln for k in ("Aktualit", "Koordinatenreferenz", "Auslesedatum"))
    ]
    return {"info": keep, "licence_files": licence}


def build(args: argparse.Namespace) -> None:
    t0 = time.time()
    raw = Path(args.lgl)
    out = Path(args.out)
    manifest = json.loads((raw / "manifest.json").read_text())
    sources = []
    for f in manifest["files"]:
        if not f["file"].startswith(("lod2/", "dgm1/")):
            continue  # DOP20 and DOM1 are checked by their own steps
        p = raw / f["file"]
        digest = sha256(p)
        if digest != f["sha256"]:
            raise SystemExit(f"{p}: SHA-256 differs from data/raw/lgl/manifest.json")
        sources.append({k: f[k] for k in ("file", "url", "bytes", "sha256", "fetched_at")})
    lod2 = sorted(raw.glob("lod2/*.zip"))
    dgm_zips = sorted(raw.glob("dgm1/*.zip"))
    out.mkdir(parents=True, exist_ok=True)

    dgm = read_dgm(dgm_zips)
    previous = out / "manifest.json"
    if getattr(args, "keep_dem", False) and previous.exists():
        dem = json.loads(previous.read_text())["dem"]  # buildings only; tiles stay as they are
    else:
        fallback = (
            Fallback(Path(args.fallback), args.fallback_zoom, dgm_bbox_ll(dgm))
            if args.fallback
            else None
        )
        dem = build_dem(dgm, fallback, out, range(args.minzoom, args.maxzoom + 1))
    t_dem = time.time() - t0
    log.info("DEM done in %.0f s (%d tiles, %.1f MB)", t_dem, dem["tiles"], dem["bytes"] / 1e6)

    stats: Counter = Counter()
    tiles = []
    (out / "b").mkdir(exist_ok=True)
    for zp in lod2:
        with zipfile.ZipFile(zp) as zf:
            for name in sorted(zf.namelist()):
                m = LOD2_NAME.search(name)
                if not m:
                    continue
                e0, n0 = int(m[1]) * 1000.0, int(m[2]) * 1000.0
                with zf.open(name) as gml:
                    tiles.append(build_tile(gml, e0, n0, out / "b" / f"{m[1]}_{m[2]}.bin", stats))
                log.info("LoD2 %s: %d buildings", name.rsplit("/", 1)[-1], tiles[-1]["buildings"])
    t_all = time.time() - t0
    ae0, an0, ae1, an1 = dgm_extent(dgm)
    corners = TO_LL.transform([ae0, ae1, ae1, ae0], [an0, an0, an1, an1])
    dates = sorted({m.get("Aktualitaet") for m in dgm.meta if m.get("Aktualitaet")})
    accuracy = sorted({m.get("Genauigkeit") for m in dgm.meta if m.get("Genauigkeit")})
    info = lgl_info(lod2)
    result = {
        "generated_by": "web/scripts/make-lgl3d.py",
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "licence": manifest["licence"],
        "attribution": manifest["attribution"],
        "licence_files": info["licence_files"],
        "crs": {
            "position": "EPSG:25832 (ETRS89 / UTM 32N)",
            "height": "DHHN2016 (NHN)",
            "lod2_srsName": LOD2_SRS,
            "dgm1": "/".join(DGM_SRS),
        },
        "data_date": {
            "lod2_delivery": info["info"],
            "dgm1_aktualitaet": dates,
            "dgm1_genauigkeit_m": accuracy,
        },
        "sources": sources,
        "area": {
            "utm": [ae0, an0, ae1, an1],
            "lnglat": [[round(x, 7), round(y, 7)] for x, y in zip(*corners, strict=True)],
        },
        "origin_lnglat": [round(v, 7) for v in TO_LL.transform(ae0, an0)],
        "dem": dem,
        "tiles": tiles,
        # ALKIS code lists (German, as published) for the building card
        "labels": {"function": FUNCTIONS, "roof": ROOF_TYPES},
        "counts": dict(stats),
        "bytes": {"dem": dem["bytes"], "buildings": sum(t["bytes"] for t in tiles)},
        "run": {
            "seconds": round(t_all, 1),
            "dem_seconds": round(t_dem, 1),
            "peak_rss_mb": round(peak_rss_mb()),
        },
    }
    if previous.exists():  # the DOM1 relief and the aerial image have their own steps: keep them
        old = json.loads(previous.read_text())
        result.update({k: old[k] for k in ("dom", "dop") if k in old})
    (out / "manifest.json").write_text(json.dumps(result, indent=1, ensure_ascii=False))
    log.info(
        "done in %.0f s, peak %.0f MB: %d buildings, %d triangles, %.1f MB buildings, %.1f MB DEM",
        t_all,
        peak_rss_mb(),
        stats["buildings"],
        stats["triangles"],
        result["bytes"]["buildings"] / 1e6,
        dem["bytes"] / 1e6,
    )


# ---- DOP20 aerial image -------------------------------------------------------------------------

DOP_NAME = re.compile(r"dop20rgb_32_(\d+)_(\d+)_1_bw_(\d{4})\.tif$")
DOP_PX = 0.2  # metres per pixel (Bodenpixelgroesse 20 cm, world file)


class DopSource:
    """The 1 km DOP20 tiles (5000 x 5000 RGB, EPSG:25832), read on demand with a small cache."""

    def __init__(self, zips: list[Path], cache: int = 12):
        self.index: dict[tuple[int, int], tuple[Path, str, float, float]] = {}
        self.meta: list[dict] = []
        for zp in zips:
            with zipfile.ZipFile(zp) as zf:
                names = zf.namelist()
                for name in names:
                    m = DOP_NAME.search(name)
                    if not m:
                        continue
                    tfw = [float(v) for v in zf.read(name[:-4] + ".tfw").decode().split()]
                    if tfw[0] != DOP_PX or tfw[3] != -DOP_PX or tfw[1] or tfw[2]:
                        raise SystemExit(f"{name}: unexpected world file {tfw}")
                    # centre of the upper left pixel
                    self.index[(int(m[1]), int(m[2]))] = (zp, name, tfw[4], tfw[5])
                    head, row = zf.read(name[:-4] + ".csv").decode().strip().splitlines()[:2]
                    meta = dict(zip(head.split(";"), row.split(";"), strict=True))
                    if meta.get("Koordinatenreferenzsystem_Lage") != "25832":
                        raise SystemExit(f"{name}: unexpected CRS {meta}")
                    self.meta.append(meta)
        if not self.index:
            raise SystemExit("no DOP20 .tif files found")
        self.cache: dict[tuple[int, int], np.ndarray] = {}
        self.order: list[tuple[int, int]] = []
        self.size = cache

    def tile(self, key: tuple[int, int]) -> np.ndarray | None:
        if key not in self.index:
            return None
        if key not in self.cache:
            from PIL import Image

            zp, name, _, _ = self.index[key]
            with zipfile.ZipFile(zp) as zf:
                img = Image.open(io.BytesIO(zf.read(name))).convert("RGB")
            self.cache[key] = np.asarray(img)
            self.order.append(key)
            if len(self.order) > self.size:
                self.cache.pop(self.order.pop(0), None)
        return self.cache[key]

    def sample(self, e: np.ndarray, n: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """Bilinear RGB at E/N and whether the point has data (inside one of the 1 km tiles)."""
        out = np.zeros(e.shape + (3,), dtype=np.float32)
        ok = np.zeros(e.shape, dtype=bool)
        ke = np.floor(e / 1000).astype(np.int64)
        kn = np.floor(n / 1000).astype(np.int64)
        for key in set(zip(ke.ravel().tolist(), kn.ravel().tolist(), strict=True)):
            img = self.tile(key)
            if img is None:
                continue
            sel = (ke == key[0]) & (kn == key[1])
            _, _, x0, y0 = self.index[key]
            fx = np.clip((e[sel] - x0) / DOP_PX, 0, img.shape[1] - 1.001)
            fy = np.clip((y0 - n[sel]) / DOP_PX, 0, img.shape[0] - 1.001)
            i, j = fx.astype(np.int64), fy.astype(np.int64)
            tx, ty = (fx - i)[:, None], (fy - j)[:, None]
            a = img[j, i] * (1 - tx) + img[j, i + 1] * tx
            b = img[j + 1, i] * (1 - tx) + img[j + 1, i + 1] * tx
            out[sel] = a * (1 - ty) + b * ty
            ok[sel] = True
        return out, ok


def save_rgba(
    rgb: np.ndarray, alpha: np.ndarray, path: Path, quality: int, lossless: bool = False
) -> int:
    from PIL import Image

    path.parent.mkdir(parents=True, exist_ok=True)
    a = np.dstack([np.clip(rgb + 0.5, 0, 255).astype(np.uint8), alpha.astype(np.uint8)])
    img = Image.fromarray(a, "RGBA") if alpha.min() < 255 else Image.fromarray(a[..., :3], "RGB")
    img.save(path, "WEBP", quality=quality, method=4, lossless=lossless)
    return path.stat().st_size


def known_source(raw: Path, zp: Path) -> dict:
    """The download record of a ZIP from data/raw/lgl/manifest.json, its SHA-256 checked."""
    known = {f["file"]: f for f in json.loads((raw / "manifest.json").read_text())["files"]}
    rel = str(zp.resolve().relative_to(raw.resolve()))
    if rel not in known or sha256(zp) != known[rel]["sha256"]:
        raise SystemExit(f"{zp}: not in data/raw/lgl/manifest.json or SHA-256 differs")
    return {k: known[rel][k] for k in ("file", "url", "bytes", "sha256", "fetched_at")}


def dop_zip(raw: Path, out: Path, zp: Path, quality: int) -> dict:
    """One DOP20 ZIP → z18 tiles; where a tile already holds a neighbour ZIP's pixels, the new
    pixels fill only its transparent part. Appends the source to dop/sources.jsonl."""
    from PIL import Image

    t0 = time.time()
    source = known_source(raw, zp)
    src = DopSource([zp])
    keys = list(src.index)
    e0 = min(k[0] for k in keys) * 1000.0
    n0 = min(k[1] for k in keys) * 1000.0
    e1 = (max(k[0] for k in keys) + 1) * 1000.0
    n1 = (max(k[1] for k in keys) + 1) * 1000.0
    lon, lat = TO_LL.transform([e0, e1, e0, e1], [n0, n0, n1, n1])
    zmax = 18
    x0, x1, y0, y1 = tile_range((min(lon), min(lat), max(lon), max(lat)), zmax)
    root = out / "dop"
    tiles = 0
    for y in range(y0, y1 + 1):
        for x in range(x0, x1 + 1):
            lo, la = pixel_lnglat(zmax, x, y)
            e, n = TO_M.transform(lo, la)
            rgb, ok = src.sample(e, n)
            if not ok.any():
                continue
            path = root / str(zmax) / str(x) / f"{y}.webp"
            alpha = ok * 255.0
            if path.exists():  # seam: keep what the neighbour ZIP already put there
                old = np.asarray(Image.open(path).convert("RGBA")).astype(np.float32)
                keep = old[..., 3] > 127
                rgb[keep] = old[..., :3][keep]
                alpha = np.maximum(alpha, old[..., 3])
            save_rgba(rgb, alpha, path, quality)
            tiles += 1
    record = {
        **source,
        "utm": [e0, n0, e1, n1],
        "date": sorted({m.get("Aktualitaet") for m in src.meta if m.get("Aktualitaet")}),
        "z18_tiles": tiles,
        "seconds": round(time.time() - t0, 1),
    }
    root.mkdir(parents=True, exist_ok=True)
    with (root / "sources.jsonl").open("a") as f:
        f.write(json.dumps(record) + "\n")
    log.info(
        "DOP %s: %d z18 tiles in %.0f s, peak %.0f MB",
        zp.name,
        tiles,
        time.time() - t0,
        peak_rss_mb(),
    )
    return record


def dop_pyramid(out: Path, minzoom: int, quality: int) -> dict:
    """z17..minzoom from the z18 tiles on disk (2 x 2 children, box filter); `dop` in the
    manifest with the sources, flight dates, coverage, counts and sizes."""
    from PIL import Image

    t0 = time.time()
    root = out / "dop"
    zmax = 18
    present = {(int(p.parent.name), int(p.stem)) for p in (root / str(zmax)).glob("*/*.webp")}
    zooms = {zmax: len(present)}
    for z in range(zmax - 1, minzoom - 1, -1):
        child, present = present, set()
        for px, py in sorted({(x // 2, y // 2) for x, y in child}):
            canvas = Image.new("RGBA", (2 * TILE_PX, 2 * TILE_PX), (0, 0, 0, 0))
            for dx in (0, 1):
                for dy in (0, 1):
                    cx, cy = 2 * px + dx, 2 * py + dy
                    if (cx, cy) in child:
                        im = Image.open(root / str(z + 1) / str(cx) / f"{cy}.webp").convert("RGBA")
                        canvas.paste(im, (dx * TILE_PX, dy * TILE_PX))
            small = np.asarray(canvas.resize((TILE_PX, TILE_PX), Image.Resampling.BOX))
            save_rgba(
                small[..., :3].astype(np.float32),
                small[..., 3],
                root / str(z) / str(px) / f"{py}.webp",
                quality,
            )
            present.add((px, py))
        zooms[z] = len(present)
        log.info("DOP z%d: %d tiles", z, len(present))
    sources = {}
    for line in (root / "sources.jsonl").read_text().splitlines():
        r = json.loads(line)
        sources[r["file"]] = r  # the last run of a ZIP counts
    e0 = min(r["utm"][0] for r in sources.values())
    n0 = min(r["utm"][1] for r in sources.values())
    e1 = max(r["utm"][2] for r in sources.values())
    n1 = max(r["utm"][3] for r in sources.values())
    lon, lat = TO_LL.transform([e0, e1, e0, e1], [n0, n0, n1, n1])
    size = sum(p.stat().st_size for p in root.glob("*/*/*.webp"))
    dop_meta = {
        "tileSize": TILE_PX,
        "format": "webp",
        "minzoom": minzoom,
        "maxzoom": zmax,
        "bbox": [round(min(lon), 6), round(min(lat), 6), round(max(lon), 6), round(max(lat), 6)],
        "date": sorted({d for r in sources.values() for d in r["date"]}),
        "tiles_per_zoom": {str(k): v for k, v in sorted(zooms.items())},
        "tiles": sum(zooms.values()),
        "bytes": size,
        "quality": quality,
        "sources": sorted(sources.values(), key=lambda r: r["file"]),
        "pyramid_seconds": round(time.time() - t0, 1),
        "zip_seconds": round(sum(r["seconds"] for r in sources.values()), 1),
    }
    manifest_path = out / "manifest.json"
    manifest = json.loads(manifest_path.read_text())
    manifest["dop"] = dop_meta
    manifest_path.write_text(json.dumps(manifest, indent=1, ensure_ascii=False))
    log.info(
        "DOP pyramid in %.0f s: %d tiles, %.0f MB", time.time() - t0, dop_meta["tiles"], size / 1e6
    )
    return dop_meta


def dop(args: argparse.Namespace) -> None:
    """DOP20 → Web Mercator tiles (512 px WebP) z{minzoom}-18; z18 is 0.198 m per pixel at
    Tübingen, the DOP20's 0.2 m. `dop` does every ZIP in data/raw/lgl/dop20/ and the pyramid;
    `dop-zip --zip` one ZIP (so a large area can be done ZIP by ZIP); `dop-pyramid` the rest."""
    raw, out = Path(args.lgl), Path(args.out)
    if args.command in ("dop", "dop-zip"):
        zips = [Path(args.zip)] if args.command == "dop-zip" else sorted(raw.glob("dop20/*.zip"))
        if args.command == "dop":
            (out / "dop" / "sources.jsonl").unlink(missing_ok=True)
        for zp in zips:
            dop_zip(raw, out, zp, args.quality)
    if args.command in ("dop", "dop-pyramid"):
        dop_pyramid(out, args.dop_minzoom, args.quality)


def dom(args: argparse.Namespace) -> None:
    """DOM1 (surface with buildings and trees) → Terrarium tiles in dom/ for the map's relief
    shading (hillshade); `dom` in the manifest."""
    t0 = time.time()
    raw, out = Path(args.lgl), Path(args.out)
    zips = sorted(raw.glob("dom1/*.zip"))
    sources = [known_source(raw, zp) for zp in zips]
    surface = read_grid_tif(zips, DOM_NAME, "DOM1")
    fallback = (
        Fallback(Path(args.fallback), args.fallback_zoom, dgm_bbox_ll(surface))
        if args.fallback
        else None
    )
    meta = build_dem(surface, fallback, out, range(args.dom_minzoom, args.maxzoom + 1), "dom")
    meta["date"] = sorted({m.get("Aktualitaet") for m in surface.meta if m.get("Aktualitaet")})
    meta["sources"] = sources
    meta["run"] = {"seconds": round(time.time() - t0, 1), "peak_rss_mb": round(peak_rss_mb())}
    manifest_path = out / "manifest.json"
    manifest = json.loads(manifest_path.read_text())
    manifest["dom"] = meta
    manifest_path.write_text(json.dumps(manifest, indent=1, ensure_ascii=False))
    log.info(
        "DOM done in %.0f s, peak %.0f MB: %d tiles, %.0f MB",
        time.time() - t0,
        peak_rss_mb(),
        meta["tiles"],
        meta["bytes"] / 1e6,
    )


# ---- shared helpers for the extra layers --------------------------------------------------------

BASE_GEOJSON = ROOT / "web/public/basemap/illustrated/base.geojson"


def update_manifest(out: Path, key: str, value: dict) -> None:
    """Set one section of data/lgl3d/manifest.json, read right before the write (other commands
    may run at the same time and own other sections)."""
    path = out / "manifest.json"
    manifest = json.loads(path.read_text())
    manifest[key] = value
    path.write_text(json.dumps(manifest, indent=1, ensure_ascii=False))


def to_utm(g: shapely.Geometry) -> shapely.Geometry:
    return shapely.transform(g, lambda c: np.column_stack(TO_M.transform(c[:, 0], c[:, 1])))


def base_polygons(kinds: set[str]) -> list[shapely.Polygon]:
    """Polygons of the illustrated basemap with these `kind`s, in EPSG:25832."""
    out = []
    for f in json.loads(BASE_GEOJSON.read_text())["features"]:
        if f["properties"].get("kind") in kinds and "Polygon" in f["geometry"]["type"]:
            g = to_utm(shapely.geometry.shape(f["geometry"]))
            out.extend(getattr(g, "geoms", [g]))
    return out


def raster_mask(polys: list[shapely.Polygon], e0: float, n1: float, w: int, h: int) -> np.ndarray:
    """1 m mask (row j = N n1 - j - 0.5, column i = E e0 + i + 0.5) of the polygons, holes open."""
    from PIL import Image, ImageDraw

    img = Image.new("1", (w, h), 0)
    draw = ImageDraw.Draw(img)
    box = shapely.box(e0, n1 - h, e0 + w, n1)

    def px(ring: shapely.LinearRing) -> list[tuple[float, float]]:
        c = np.asarray(ring.coords)
        return list(zip((c[:, 0] - e0 - 0.5).tolist(), (n1 - c[:, 1] - 0.5).tolist(), strict=True))

    for p in polys:
        if not p.intersects(box):
            continue
        draw.polygon(px(p.exterior), fill=1)
        for hole in p.interiors:
            draw.polygon(px(hole), fill=0)
    return np.asarray(img, dtype=bool)


def building_mask(out: Path, e0: float, n1: float, w: int, h: int) -> np.ndarray:
    """1 m mask of the LoD2 ground polygons of our building tiles (b/), one metre wider."""
    from PIL import Image, ImageDraw

    img = Image.new("1", (w, h), 0)
    draw = ImageDraw.Draw(img)
    for ke in range(int(e0 // 1000), int((e0 + w) // 1000)):
        for kn in range(int((n1 - h) // 1000), int(n1 // 1000)):
            p = out / "b" / f"{ke}_{kn}.bin"
            if not p.exists():
                continue
            _, d = read_tile(p)
            pos = d["pos"].astype(np.float64)
            cols = pos[:, 0] + ke * 1000 - e0 - 0.5
            rows = n1 - (pos[:, 1] + kn * 1000) - 0.5
            for a, b, c in d["tri"][d["tri_c"] == GROUND]:
                draw.polygon([(cols[a], rows[a]), (cols[b], rows[b]), (cols[c], rows[c])], fill=1)
    m = np.asarray(img, dtype=bool)
    grown = m.copy()
    grown[1:] |= m[:-1]
    grown[:-1] |= m[1:]
    grown[:, 1:] |= m[:, :-1]
    grown[:, :-1] |= m[:, 1:]
    return grown


def tile_bbox_ll(ke: int, kn: int) -> list[float]:
    lon, lat = TO_LL.transform(
        [ke * 1000, ke * 1000 + 1000, ke * 1000, ke * 1000 + 1000],
        [kn * 1000, kn * 1000, kn * 1000 + 1000, kn * 1000 + 1000],
    )
    return [round(min(lon), 6), round(min(lat), 6), round(max(lon), 6), round(max(lat), 6)]


# ---- trees from the normalised surface model ----------------------------------------------------

TREE_MAGIC = b"RLTR"
TREE_MIN_H = 3.0  # nDOM above this (outside buildings) counts as a crown
TREE_TOP_MIN_H = 4.0  # lowest crown top that becomes a tree
TREE_WINDOW = 7  # a top is the highest point within 7 x 7 m: crowns stand >= 3 m apart
TREE_MAX_R = 8  # metres, longest crown radius searched
TREE_EDGE = 0.55  # the crown ends where the nDOM falls below this share of the top height
DIRS = [(1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1), (1, -1)]


def find_trees(
    ndom: np.ndarray, blocked: np.ndarray
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Crown tops in a normalised surface model (DOM1 - DGM1, 1 m): rows, columns, heights and
    crown radii. A top is the highest crown pixel within TREE_WINDOW; the radius is the mean
    distance in 8 directions to where the nDOM drops below TREE_EDGE of the top (or a building)."""
    veg = (ndom >= TREE_MIN_H) & ~blocked
    h, w = ndom.shape
    jj, ii = np.mgrid[0:h, 0:w]
    # deterministic tie-breaker for flat tops, far below the 1 cm resolution of the DOM1
    score = np.where(veg, ndom + ((ii * 7 + jj * 13) % 97) * 1e-6, -1.0)
    k = TREE_WINDOW // 2
    pad = np.pad(score, k, constant_values=-1.0)
    mx = np.lib.stride_tricks.sliding_window_view(pad, (TREE_WINDOW, TREE_WINDOW)).max(axis=(2, 3))
    top = veg & (score == mx) & (ndom >= TREE_TOP_MIN_H)
    j, i = np.nonzero(top)
    ht = ndom[j, i]
    reach = np.zeros((len(j), len(DIRS)))
    for d, (dx, dy) in enumerate(DIRS):
        step = math.hypot(dx, dy)
        alive = np.ones(len(j), dtype=bool)
        for s in range(1, TREE_MAX_R + 1):
            jy = np.clip(j + dy * s, 0, h - 1)
            ix = np.clip(i + dx * s, 0, w - 1)
            end = (ndom[jy, ix] < TREE_EDGE * ht) | blocked[jy, ix]
            reach[alive & end, d] = (s - 0.5) * step
            alive &= ~end
        reach[alive, d] = TREE_MAX_R
    r = np.clip(reach.mean(axis=1), 1.0, np.minimum(TREE_MAX_R, 0.45 * ht + 1.0))
    return j, i, ht, r


def write_trees(path: Path, header: dict, rows: np.ndarray) -> int:
    """ "RLTR", uint32 version, uint32 header length, header JSON (space padded to 4 bytes),
    Float32 [count * 5]: x, y (metres from the 1 km origin, EPSG:25832), ground z (DGM1,
    DHHN2016), height above ground and crown radius (m)."""
    hj = json.dumps(header, separators=(",", ":")).encode()
    hj += b" " * (-len(hj) % 4)
    blob = TREE_MAGIC + struct.pack("<II", VERSION, len(hj)) + hj + rows.astype("<f4").tobytes()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(blob)
    return len(blob)


def trees(args: argparse.Namespace) -> None:
    """Single trees from nDOM = DOM1 - DGM1 (both 1 m, DHHN2016) outside LoD2 buildings and
    outside the basemap's forests (drawn as relief there), one t/{E}_{N}.bin per 1 km; `trees`
    in the manifest. Each 2 km ZIP pair is done alone, so the memory stays small."""
    t0 = time.time()
    raw, out = Path(args.lgl), Path(args.out)
    forests = base_polygons({"forest"})
    tiles, total, size, dates = [], 0, 0, set()
    for dgm_zip in sorted(raw.glob("dgm1/*.zip")):
        dom_zip = raw / "dom1" / dgm_zip.name.replace("dgm1_", "dom1_")
        if not dom_zip.exists():
            log.warning("trees: no DOM1 for %s", dgm_zip.name)
            continue
        ground = read_dgm([dgm_zip])
        surface = read_grid_tif([dom_zip], DOM_NAME, "DOM1")
        if (ground.e0, ground.n1, ground.z.shape) != (surface.e0, surface.n1, surface.z.shape):
            raise SystemExit(f"{dgm_zip.name}: DGM1 and DOM1 grids differ")
        dates |= {m.get("Aktualitaet") for m in surface.meta if m.get("Aktualitaet")}
        h, w = ground.z.shape
        ndom = np.nan_to_num(surface.z - ground.z, nan=0.0)
        blocked = building_mask(out, ground.e0, ground.n1, w, h) | raster_mask(
            forests, ground.e0, ground.n1, w, h
        )
        j, i, ht, r = find_trees(ndom, blocked)
        e = ground.e0 + i + 0.5
        n = ground.n1 - j - 0.5
        z = ground.z[j, i]
        ok = np.isfinite(z)
        for ke in range(int(ground.e0 // 1000), int((ground.e0 + w) // 1000)):
            for kn in range(int((ground.n1 - h) // 1000), int(ground.n1 // 1000)):
                sel = ok & (e // 1000 == ke) & (n // 1000 == kn)
                rows = np.column_stack(
                    [e[sel] - ke * 1000, n[sel] - kn * 1000, z[sel], ht[sel], r[sel]]
                ).round(2)
                lon, lat, _ = lnglat_poly(ke * 1000.0, kn * 1000.0)
                header = {
                    "origin": [ke * 1000.0, kn * 1000.0],
                    "lnglat": {"lon": lon, "lat": lat},
                    "count": int(sel.sum()),
                }
                name = f"t/{ke}_{kn}.bin"
                nbytes = write_trees(out / name, header, rows)
                tiles.append(
                    {
                        "file": name,
                        "origin": header["origin"],
                        "bbox": tile_bbox_ll(ke, kn),
                        "count": header["count"],
                        "bytes": nbytes,
                    }
                )
                total += header["count"]
                size += nbytes
        log.info("trees %s: %d, peak %.0f MB", dgm_zip.name, len(j), peak_rss_mb())
    update_manifest(
        out,
        "trees",
        {
            "tiles": tiles,
            "count": total,
            "bytes": size,
            "date": sorted(dates),
            "params": {
                "min_height_m": TREE_MIN_H,
                "top_min_height_m": TREE_TOP_MIN_H,
                "window_m": TREE_WINDOW,
                "crown_edge_share": TREE_EDGE,
                "max_radius_m": TREE_MAX_R,
                "excluded": "LoD2 ground polygons (+1 m) and forest polygons of base.geojson",
            },
            "run": {"seconds": round(time.time() - t0, 1), "peak_rss_mb": round(peak_rss_mb())},
        },
    )
    log.info("trees done in %.0f s: %d trees, %.1f MB", time.time() - t0, total, size / 1e6)


# ---- slope of the streets -----------------------------------------------------------------------

SLOPE_PIECE_M = 20.0  # streets are cut into pieces of at most this length
SLOPE_MIN = 3.0  # flatter pieces are not written (percent)
SLOPE_GAP_M = 12.0  # pieces this close to water or rail are left out: bridges read as dips
SLOPE_MAX = {"major": 15.0, "minor": 30.0, "path": 30.0}  # steeper = an overpass in the DGM1


def slope(args: argparse.Namespace) -> None:
    """Gradient of every street of the basemap from the DGM1: pieces of <= 20 m, heights at both
    ends (bilinear, 1 m), written to slope.geojson when >= 3 %; `slope` in the manifest. The DGM1
    is the bare ground, so pieces near rivers and rail (bridges, underpasses) are skipped."""
    t0 = time.time()
    raw, out = Path(args.lgl), Path(args.out)
    lines, classes, gaps = [], [], []
    for f in json.loads(BASE_GEOJSON.read_text())["features"]:
        kind, cls, geom = f["properties"].get("kind"), f["properties"].get("class"), f["geometry"]
        if kind in ("water", "rail") or (kind == "waterway" and cls != "stream"):
            gaps.append(to_utm(shapely.geometry.shape(geom)))
        if kind == "road" and geom["type"] == "LineString" and len(geom["coordinates"]) > 1:
            lines.append(to_utm(shapely.geometry.shape(geom)))
            classes.append(cls or "minor")
    starts, ends, piece_class = [], [], []
    for line, cls in zip(lines, classes, strict=True):
        c = np.asarray(line.coords)[:, :2]
        along = np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(c, axis=0).T))])
        k = max(1, math.ceil(along[-1] / SLOPE_PIECE_M))
        d = np.linspace(0, along[-1], k + 1)
        pts = np.column_stack([np.interp(d, along, c[:, 0]), np.interp(d, along, c[:, 1])])
        starts.append(pts[:-1])
        ends.append(pts[1:])
        piece_class += [cls] * k
    a, b = np.concatenate(starts), np.concatenate(ends)
    pieces = shapely.linestrings(np.stack([a, b], axis=1))
    near = np.zeros(len(pieces), dtype=bool)
    index = shapely.STRtree(shapely.buffer(np.array(gaps, dtype=object), SLOPE_GAP_M))
    near[np.unique(index.query(pieces, predicate="intersects")[0])] = True
    za = np.full(len(a), np.nan)
    zb = np.full(len(b), np.nan)
    for zp in sorted(raw.glob("dgm1/*.zip")):
        dgm = read_dgm([zp])
        for pts, z in ((a, za), (b, zb)):
            s = dgm.sample(pts[:, 0], pts[:, 1])
            z[np.isfinite(s)] = s[np.isfinite(s)]
    length = np.hypot(*(b - a).T)
    grade = np.abs(zb - za) / np.maximum(length, 0.1) * 100
    cap = np.array([SLOPE_MAX.get(c, 30.0) for c in piece_class])
    measured = np.isfinite(grade) & ~near & (length >= 5)
    keep = measured & (grade >= SLOPE_MIN) & (grade <= cap)
    lon_a, lat_a = TO_LL.transform(a[keep, 0], a[keep, 1])
    lon_b, lat_b = TO_LL.transform(b[keep, 0], b[keep, 1])
    features = [
        {
            "type": "Feature",
            "properties": {"g": round(float(g), 1)},
            "geometry": {
                "type": "LineString",
                "coordinates": [[round(x0, 6), round(y0, 6)], [round(x1, 6), round(y1, 6)]],
            },
        }
        for g, x0, y0, x1, y1 in zip(grade[keep], lon_a, lat_a, lon_b, lat_b, strict=True)
    ]
    path = out / "slope.geojson"
    fc = {"type": "FeatureCollection", "features": features}
    path.write_text(json.dumps(fc, separators=(",", ":")))
    update_manifest(
        out,
        "slope",
        {
            "file": "slope.geojson",
            "pieces": len(pieces),
            "measured": int(measured.sum()),
            "written": len(features),
            "skipped_near_water_or_rail": int(near.sum()),
            "skipped_too_steep": int((measured & (grade > cap)).sum()),
            "bytes": path.stat().st_size,
            "params": {
                "piece_m": SLOPE_PIECE_M,
                "min_percent": SLOPE_MIN,
                "gap_m": SLOPE_GAP_M,
                "max_percent": SLOPE_MAX,
            },
            "run": {"seconds": round(time.time() - t0, 1), "peak_rss_mb": round(peak_rss_mb())},
        },
    )
    log.info(
        "slope done in %.0f s: %d of %d pieces >= %.0f %%, %.1f MB",
        time.time() - t0,
        len(features),
        len(pieces),
        SLOPE_MIN,
        path.stat().st_size / 1e6,
    )


# ---- topographic map (DTK10) --------------------------------------------------------------------

TOPO_NAME = re.compile(r"dtk10_32(\d{3})_(\d{4})_5_bw_col\.tif$")
TOPO_PX = 0.5  # metres per pixel of the DTK10 sheets
TOPO_ZMAX = 17  # 0.40 m per pixel at Tübingen


class TopoSource:
    """The 5 km DTK10 colour sheets (10000 x 10000 palette images, EPSG:25832), read on demand;
    kept as palette indices (100 MB per sheet instead of 300 MB RGB)."""

    def __init__(self, zips: list[Path], cache: int = 4):
        self.index: dict[tuple[int, int], tuple[Path, str, float, float]] = {}
        self.meta: list[dict] = []
        for zp in zips:
            with zipfile.ZipFile(zp) as zf:
                for name in zf.namelist():
                    m = TOPO_NAME.search(name)
                    if not m:
                        continue
                    tfw = [float(v) for v in zf.read(name[:-4] + ".tfw").decode().split()]
                    ke, kn = int(m[1]), int(m[2])
                    centre = (ke * 1000 + TOPO_PX / 2, (kn + 5) * 1000 - TOPO_PX / 2)
                    if tfw[:4] != [TOPO_PX, 0.0, 0.0, -TOPO_PX] or not np.allclose(
                        tfw[4:], centre, atol=1e-3
                    ):
                        raise SystemExit(f"{name}: unexpected world file {tfw}")
                    csv_name = name.replace("_col.tif", ".csv")
                    head, row = zf.read(csv_name).decode().strip().splitlines()[:2]
                    keys = [k.strip() for k in head.split(";")]
                    meta = dict(zip(keys, [v.strip() for v in row.split(";")], strict=True))
                    if meta.get("Georeferenzierung") != "25832":
                        raise SystemExit(f"{name}: unexpected CRS {meta}")
                    self.meta.append(meta)
                    self.index[(ke, kn)] = (zp, name, *centre)
        if not self.index:
            raise SystemExit("no DTK10 _col.tif sheets found")
        self.cache: dict[tuple[int, int], tuple[np.ndarray, np.ndarray]] = {}
        self.order: list[tuple[int, int]] = []
        self.size = cache

    def sheet(self, key: tuple[int, int]) -> tuple[np.ndarray, np.ndarray] | None:
        if key not in self.index:
            return None
        if key not in self.cache:
            from PIL import Image

            zp, name, _, _ = self.index[key]
            with zipfile.ZipFile(zp) as zf:
                Image.MAX_IMAGE_PIXELS = 2 * 10000 * 10000  # official sheets, not a bomb
                img = Image.open(io.BytesIO(zf.read(name)))
                img.load()
            if img.mode != "P":
                img = img.convert("RGB").quantize(256)
            pal = np.asarray(img.getpalette()[: 3 * 256], dtype=np.float32)
            pal = np.pad(pal, (0, 768 - len(pal))).reshape(256, 3)
            self.cache[key] = (np.asarray(img), pal)
            self.order.append(key)
            if len(self.order) > self.size:
                self.cache.pop(self.order.pop(0), None)
        return self.cache[key]

    def sample(self, e: np.ndarray, n: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """Bilinear RGB (between the palette colours) and whether the point is on a sheet."""
        out = np.zeros(e.shape + (3,), dtype=np.float32)
        ok = np.zeros(e.shape, dtype=bool)
        ke = (np.floor(e / 5000) * 5).astype(np.int64)
        kn = (np.floor(n / 5000) * 5).astype(np.int64)
        for key in set(zip(ke.ravel().tolist(), kn.ravel().tolist(), strict=True)):
            s = self.sheet(key)
            if s is None:
                continue
            idx, pal = s
            sel = (ke == key[0]) & (kn == key[1])
            _, _, x0, y0 = self.index[key]
            fx = np.clip((e[sel] - x0) / TOPO_PX, 0, idx.shape[1] - 1.001)
            fy = np.clip((y0 - n[sel]) / TOPO_PX, 0, idx.shape[0] - 1.001)
            i, j = fx.astype(np.int64), fy.astype(np.int64)
            tx, ty = (fx - i)[:, None], (fy - j)[:, None]
            a = pal[idx[j, i]] * (1 - tx) + pal[idx[j, i + 1]] * tx
            b = pal[idx[j + 1, i]] * (1 - tx) + pal[idx[j + 1, i + 1]] * tx
            out[sel] = a * (1 - ty) + b * ty
            ok[sel] = True
        return out, ok


def downsample(root: Path, zmax: int, minzoom: int, save) -> dict[int, int]:
    """Zooms zmax-1..minzoom from the tiles on disk (2 x 2 children, box filter)."""
    from PIL import Image

    present = {(int(p.parent.name), int(p.stem)) for p in (root / str(zmax)).glob("*/*.webp")}
    zooms = {zmax: len(present)}
    for z in range(zmax - 1, minzoom - 1, -1):
        child, present = present, set()
        for px, py in sorted({(x // 2, y // 2) for x, y in child}):
            canvas = Image.new("RGBA", (2 * TILE_PX, 2 * TILE_PX), (0, 0, 0, 0))
            for dx in (0, 1):
                for dy in (0, 1):
                    cx, cy = 2 * px + dx, 2 * py + dy
                    if (cx, cy) in child:
                        im = Image.open(root / str(z + 1) / str(cx) / f"{cy}.webp").convert("RGBA")
                        canvas.paste(im, (dx * TILE_PX, dy * TILE_PX))
            small = np.asarray(canvas.resize((TILE_PX, TILE_PX), Image.Resampling.BOX))
            save(
                small[..., :3].astype(np.float32),
                small[..., 3],
                root / str(z) / str(px) / f"{py}.webp",
            )
            present.add((px, py))
        zooms[z] = len(present)
        log.info("%s z%d: %d tiles", root.name, z, len(present))
    return zooms


def topo(args: argparse.Namespace) -> None:
    """DTK10 colour sheets → Web Mercator tiles (512 px, lossless WebP: lines and lettering stay
    sharp) z{topo-minzoom}-17 in topo/; `topo` in the manifest."""
    t0 = time.time()
    raw, out = Path(args.lgl), Path(args.out)
    zips = sorted(raw.glob("dtk10/*.zip"))
    sources = [known_source(raw, zp) for zp in zips]
    src = TopoSource(zips)
    root = out / "topo"
    done: set[tuple[int, int]] = set()
    for ke, kn in sorted(src.index):  # sheet by sheet, so the sheet cache holds
        lon, lat = TO_LL.transform(
            [ke * 1000, (ke + 5) * 1000, ke * 1000, (ke + 5) * 1000],
            [kn * 1000, kn * 1000, (kn + 5) * 1000, (kn + 5) * 1000],
        )
        x0, x1, y0, y1 = tile_range((min(lon), min(lat), max(lon), max(lat)), TOPO_ZMAX)
        for y in range(y0, y1 + 1):
            for x in range(x0, x1 + 1):
                if (x, y) in done:
                    continue
                lo, la = pixel_lnglat(TOPO_ZMAX, x, y)
                e, n = TO_M.transform(lo, la)
                rgb, ok = src.sample(e, n)
                if not ok.any():
                    continue
                save_rgba(rgb, ok * 255.0, root / str(TOPO_ZMAX) / str(x) / f"{y}.webp", 100, True)
                done.add((x, y))
        log.info(
            "topo sheet %d_%d: %d tiles so far, peak %.0f MB", ke, kn, len(done), peak_rss_mb()
        )
    zooms = downsample(
        root, TOPO_ZMAX, args.topo_minzoom, lambda rgb, a, p: save_rgba(rgb, a, p, 100, True)
    )
    e0 = min(k[0] for k in src.index) * 1000
    n0 = min(k[1] for k in src.index) * 1000
    e1 = (max(k[0] for k in src.index) + 5) * 1000
    n1 = (max(k[1] for k in src.index) + 5) * 1000
    lon, lat = TO_LL.transform([e0, e1, e0, e1], [n0, n0, n1, n1])
    size = sum(p.stat().st_size for p in root.glob("*/*/*.webp"))
    update_manifest(
        out,
        "topo",
        {
            "tileSize": TILE_PX,
            "format": "webp",
            "lossless": True,
            "minzoom": args.topo_minzoom,
            "maxzoom": TOPO_ZMAX,
            "bbox": [
                round(min(lon), 6),
                round(min(lat), 6),
                round(max(lon), 6),
                round(max(lat), 6),
            ],
            "date": sorted(
                {m["Spitzenaktualitaet"] for m in src.meta if m.get("Spitzenaktualitaet")}
            ),
            "tiles_per_zoom": {str(k): v for k, v in sorted(zooms.items())},
            "tiles": sum(zooms.values()),
            "bytes": size,
            "sources": sources,
            "run": {"seconds": round(time.time() - t0, 1), "peak_rss_mb": round(peak_rss_mb())},
        },
    )
    log.info(
        "topo done in %.0f s: %d tiles, %.0f MB", time.time() - t0, sum(zooms.values()), size / 1e6
    )


# ---- download and the whole build (the server, notes N48) ---------------------------------------

# product → (folder on opengeodata.lgl-bw.de, file name, sheet size in km, grid origin E, N in km):
# the 2 km sheets start at odd eastings and even northings (493, 5366), the 5 km ones at 0 (490)
PRODUCTS = {
    "lod2": ("lod2", "LoD2_32_{e}_{n}_2_bw.zip", 2, 1, 0),
    "dgm1": ("dgm", "dgm1_32_{e}_{n}_2_bw.zip", 2, 1, 0),
    "dom1": ("dom1", "dom1_32_{e}_{n}_2_bw.zip", 2, 1, 0),
    "dop20": ("dop20", "dop20rgb_32_{e}_{n}_2_bw.zip", 2, 1, 0),
    "dtk10": ("dtk10", "dtk10_32{e}_{n}_5_bw.zip", 5, 0, 0),
}


def read_config(path: Path) -> dict:
    """A config file, on top of the one it `extends` (top-level sections replace)."""
    import yaml

    cfg = yaml.safe_load(path.read_text())
    if "extends" in cfg:
        cfg = {**read_config(path.parent / cfg.pop("extends")), **cfg}
    return cfg


def lgl_config(path: Path) -> tuple[dict, dict]:
    """`lgl3d` (area and download address) and `download` (retries) of the config."""
    cfg = read_config(path)
    return cfg["lgl3d"], cfg.get("download", {})


def sheets(cfg: dict, product: str) -> list[tuple[str, Path, str]]:
    """(URL, file under data/raw/lgl, relative name) of every sheet of a product in the area."""
    folder, pattern, size, oe, on = PRODUCTS[product]
    e0, n0, e1, n1 = cfg["area_km"]
    out = []
    for e in range(e0 - (e0 - oe) % size, e1, size):
        for n in range(n0 - (n0 - on) % size, n1, size):
            name = pattern.format(e=e, n=n)
            out.append(
                (f"{cfg['base_url']}/{folder}/{name}", Path(product) / name, f"{product}/{name}")
            )
    return out


def fetch_one(raw: Path, url: str, rel: Path, dl: dict) -> dict:
    """Download one ZIP (resumed, retried on network errors and 5xx), check it opens as a ZIP and
    record URL, size, SHA-256 and time in data/raw/lgl/manifest.json; an intact one is kept."""
    import httpx

    path = raw / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    mpath = raw / "manifest.json"
    manifest = json.loads(mpath.read_text()) if mpath.exists() else {"files": []}
    files = {f["file"]: f for f in manifest["files"]}
    if (
        path.exists()
        and zipfile.is_zipfile(path)
        and files.get(str(rel), {}).get("bytes") == path.stat().st_size
    ):
        return files[str(rel)]
    part = path.with_suffix(".part")
    retries, backoff, timeout = (
        dl.get("retries", 4),
        dl.get("backoff_s", 5),
        dl.get("timeout_s", 60),
    )
    for attempt in range(retries + 1):
        try:
            have = part.stat().st_size if part.exists() else 0
            headers = {"Range": f"bytes={have}-"} if have else {}
            with httpx.stream(
                "GET", url, headers=headers, timeout=timeout, follow_redirects=True
            ) as r:
                if r.status_code == 416:  # already complete
                    break
                r.raise_for_status()
                with part.open("ab" if r.status_code == 206 else "wb") as f:
                    for chunk in r.iter_bytes(1 << 20):
                        f.write(chunk)
            break
        except (httpx.TransportError, httpx.HTTPStatusError) as e:
            status = getattr(getattr(e, "response", None), "status_code", 0)
            if attempt == retries or (400 <= status < 500 and status not in (408, 429)):
                raise SystemExit(f"{url}: download failed ({e})") from e
            log.warning("%s: %s, retry %d", url, e, attempt + 1)
            time.sleep(backoff * 2**attempt)
    if not zipfile.is_zipfile(part):
        part.unlink(missing_ok=True)
        raise SystemExit(f"{url}: not a ZIP file")
    part.replace(path)
    record = {
        "file": str(rel),
        "url": url,
        "bytes": path.stat().st_size,
        "sha256": sha256(path),
        "fetched_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    files[str(rel)] = record
    manifest.update(
        source="LGL Baden-Württemberg, Open GeoData (opengeodata.lgl-bw.de)",
        licence="Datenlizenz Deutschland – Namensnennung – Version 2.0",
        attribution="Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0",
        files=sorted(files.values(), key=lambda f: f["file"]),
    )
    tmp = mpath.with_suffix(".tmp")
    tmp.write_text(json.dumps(manifest, indent=2, ensure_ascii=False))
    tmp.replace(mpath)
    log.info("fetched %s (%.0f MB)", rel, record["bytes"] / 1e6)
    return record


def fetch(args: argparse.Namespace) -> None:
    """Download LoD2, DGM1, DOM1 and DTK10 of the configured area (`lgl3d` in the config);
    the DOP20 comes ZIP by ZIP in `all`."""
    cfg, dl = lgl_config(Path(args.config))
    raw = Path(args.lgl)
    for product in ("lod2", "dgm1", "dom1", "dtk10"):
        for url, rel, _ in sheets(cfg, product):
            fetch_one(raw, url, rel, dl)


def run_all(args: argparse.Namespace) -> None:
    """Everything, resumable: download, terrain and buildings, DOM1 relief, trees, slopes, DTK10,
    then the DOP20 ZIP by ZIP (each deleted after tiling), the aerial pyramid and `.complete`.
    A step that finished leaves `.done/<step>` and is skipped on the next run; one run at a
    time (lock file)."""
    import fcntl

    out, raw = Path(args.out), Path(args.lgl)
    out.mkdir(parents=True, exist_ok=True)
    lock = (out / ".lock").open("w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise SystemExit("another make-lgl3d.py all is running") from None
    done = out / ".done"
    done.mkdir(exist_ok=True)
    t0 = time.time()
    # a new area (config `lgl3d`) redoes every step; downloads already there are kept (N50)
    cfg, _ = lgl_config(Path(args.config))
    area = done / "area.json"
    if area.exists() and json.loads(area.read_text()) != cfg["area_km"]:
        log.info("area changed from %s to %s: building again", area.read_text(), cfg["area_km"])
        for marker in done.iterdir():
            marker.unlink()
        (out / ".complete").unlink(missing_ok=True)
    area.write_text(json.dumps(cfg["area_km"]))

    def step(name: str, fn) -> None:
        if (done / name).exists():
            log.info("%s: done before, skipped", name)
            return
        t = time.time()
        fn(args)
        (done / name).write_text(json.dumps({"seconds": round(time.time() - t, 1)}))

    step("fetch", fetch)
    step("build", build)
    step("dom", dom)
    step("trees", trees)
    step("slope", slope)
    step("topo", topo)

    def aerial(a: argparse.Namespace) -> None:
        cfg, dl = lgl_config(Path(a.config))
        tiled = set()
        jsonl = out / "dop" / "sources.jsonl"
        if jsonl.exists():
            tiled = {json.loads(line)["file"] for line in jsonl.read_text().splitlines()}
        for url, rel, name in sheets(cfg, "dop20"):
            if name in tiled:
                continue
            fetch_one(raw, url, rel, dl)
            dop_zip(raw, out, raw / rel, a.quality)
            (raw / rel).unlink()  # 240 MB each; the SHA-256 stays in the manifest
        dop_pyramid(out, a.dop_minzoom, a.quality)

    step("dop", aerial)
    (out / ".complete").write_text(time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))
    log.info("all done in %.0f s, peak %.0f MB", time.time() - t0, peak_rss_mb())


# ---- check --------------------------------------------------------------------------------------


class TileSampler:
    """Heights from our Terrarium tiles the way MapLibre samples them (cell centres, bilinear,
    neighbour tiles across edges: DEMData.sampleBilinear after backfillBorder)."""

    def __init__(self, root: Path, z: int):
        self.root, self.z, self.cache = root, z, {}

    def tile(self, x: int, y: int) -> np.ndarray:
        if (x, y) not in self.cache:
            p = self.root / "dem" / str(self.z) / str(x) / f"{y}.webp"
            self.cache[(x, y)] = read_terrarium(p) if p.exists() else None
        return self.cache[(x, y)]

    def px(self, gx: int, gy: int) -> float:
        t = self.tile(gx // TILE_PX, gy // TILE_PX)
        return math.nan if t is None else t[gy % TILE_PX, gx % TILE_PX]

    def sample(self, lon: float, lat: float) -> float:
        k = 2**self.z
        gx = (lon + 180) / 360 * k * TILE_PX - 0.5
        gy = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * k * TILE_PX - 0.5
        i, j = math.floor(gx), math.floor(gy)
        tx, ty = gx - i, gy - j
        a, b = self.px(i, j), self.px(i + 1, j)
        c, d = self.px(i, j + 1), self.px(i + 1, j + 1)
        return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty


# buildings for the hand check, found by a point inside their OSM footprint
# (university.geojson, the landmarks of the illustrated map) or, for the Schloss, whose OSM point
# lies in the courtyard, by its ALKIS function (Schloss) and address (Burgsteige 11)
HAND = [
    ("Stiftskirche", "DEBW_001000szxBi"),
    ("Schloss Hohentübingen", "DEBW_001000szxJu"),
    ("Neue Aula", "DEBW_001000szxJz"),
    ("Hörsaalzentrum Morgenstelle", "DEBW_001000szyaq"),
    ("Wohnhaus Südstadt", "DEBW_001000szAfv"),
]


def check(args: argparse.Namespace) -> None:
    out = Path(args.out)
    m = json.loads((out / "manifest.json").read_text())
    dgm = read_dgm(sorted(Path(args.lgl).glob("dgm1/*.zip")))
    # 1. building bases: every vertex of every ground polygon vs the DGM1 at that point. Only
    # buildings (31001_*): canopies and bridges (51xxx, 53xxx) have their underside in the air.
    dz, low, worst = [], [], []
    tiles = {}
    skipped = 0
    for t in m["tiles"]:
        header, a = read_tile(out / t["file"])
        tiles[t["file"]] = (header, a)
        e0, n0 = header["origin"]
        ground = a["tri"][a["tri_c"] == GROUND]
        gb = a["tri_b"][a["tri_c"] == GROUND]
        vid, first = np.unique(ground.ravel(), return_index=True)
        bid = np.repeat(gb, 3)[first]
        p = a["pos"][vid].astype(np.float64)
        d = p[:, 2] - dgm.sample(p[:, 0] + e0, p[:, 1] + n0)
        fn = np.array([(b[1] or "").startswith("31001") for b in header["buildings"]], dtype=bool)
        skipped += int((~fn).sum())
        ok = ~np.isnan(d) & fn[bid]
        dz.append(d[ok])
        for b in np.unique(bid[ok]):
            sel = ok & (bid == b)
            terr = p[sel, 2] - d[sel]
            row = header["buildings"][b]
            # LoD2 BW: one flat ground polygon; compare its height with the lowest terrain corner
            low.append(row[4] - terr.min())
            worst.append((float(d[sel].max()), float(terr.max() - terr.min()), row))
    dz = np.concatenate(dz)
    ad = np.abs(dz)
    low = np.abs(np.array(low))
    worst.sort(key=lambda w: -w[0])
    off = [w for w in worst if w[0] > 0.3]
    on_slope = sum(1 for w in off if w[1] > 0.3)
    print("1. Building base vs DGM1 at all footprint corners (buildings only)")
    print(f"   corners {len(dz)}, buildings {len(worst)}, structures left out {skipped}")
    print(
        f"   signed median {np.median(dz):+.3f} m, median |dz| {np.median(ad):.3f} m, "
        f"P95 |dz| {np.percentile(ad, 95):.3f} m, max {ad.max():.2f} m"
    )
    print(
        f"   corners within 0.3 m: {np.mean(ad <= 0.3) * 100:.1f} %; base below the terrain "
        f"(buried): {np.mean(dz < -0.3) * 100:.1f} %; above it by > 0.3 m (floating): "
        f"{np.mean(dz > 0.3) * 100:.2f} %"
    )
    print(
        f"   ground height vs the lowest terrain corner: median {np.median(low):.3f} m, "
        f"P95 {np.percentile(low, 95):.3f} m"
    )
    print(
        f"   buildings with a corner > 0.3 m above the terrain: {len(off)}, of these "
        f"{on_slope} on ground that varies > 0.3 m under the footprint (slope)"
    )
    print("   highest corners above the terrain:")
    for w in worst[:6]:
        b = w[2]
        print(
            f"   - {b[0]} {b[7] or ''} ({FUNCTIONS.get(b[1], b[1])}): {w[0]:+.2f} m, "
            f"terrain range under footprint {w[1]:.2f} m"
        )
    # 2. terrain tiles vs DGM1 at random points
    rng = np.random.default_rng(20261207)
    ae0, an0, ae1, an1 = dgm_extent(dgm)
    e = ae0 + 2 + rng.random(args.points) * (ae1 - ae0 - 4)
    n = an0 + 2 + rng.random(args.points) * (an1 - an0 - 4)
    ref = dgm.sample(e, n)
    lon, lat = TO_LL.transform(e, n)
    print(f"2. Terrain tiles vs DGM1 at {args.points} random points")
    for z in (m["dem"]["maxzoom"], m["dem"]["maxzoom"] - 1, m["dem"]["minzoom"]):
        ts = TileSampler(out, z)
        got = np.array([ts.sample(a, b) for a, b in zip(lon, lat, strict=True)])
        err = got - ref
        print(
            f"   z{z}: RMSE {np.sqrt(np.nanmean(err**2)):.3f} m, P95 |d| "
            f"{np.nanpercentile(np.abs(err), 95):.3f} m, max {np.nanmax(np.abs(err)):.3f} m"
        )
    # 3. hand check
    print("3. Five buildings (LoD2 values; the map's building card shows the same fields)")
    rows = {b[0]: b for header, _ in tiles.values() for b in header["buildings"]}
    for label, gid in HAND:
        if gid not in rows:
            print(f"   - {label}: {gid} not in the data")
            continue
        _, fn, rt, mh, gz, ez, rz, addr = rows[gid]
        print(
            f"   - {label}: {gid} {addr or ''}; {FUNCTIONS.get(fn, fn)}; "
            f"{ROOF_TYPES.get(rt, rt)}; measuredHeight {mh} m; ground {gz} m, eave {ez} m, "
            f"ridge {rz} m NHN; ridge - ground {rz - gz:.2f} m"
        )


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    p.add_argument(
        "command",
        choices=[
            "build",
            "dop",
            "dop-zip",
            "dop-pyramid",
            "dom",
            "trees",
            "slope",
            "topo",
            "check",
            "fetch",
            "all",
        ],
    )
    p.add_argument("--lgl", default=str(ROOT / "data/raw/lgl"), help="downloaded LGL ZIPs")
    p.add_argument("--out", default=str(ROOT / "data/lgl3d"), help="output folder")
    p.add_argument(
        "--fallback",
        default=str(ROOT / "web/public/basemap/illustrated/dem"),
        help="Terrarium tiles for pixels outside the DGM1 area ('' = none)",
    )
    p.add_argument("--fallback-zoom", type=int, default=12)
    p.add_argument("--minzoom", type=int, default=13)
    p.add_argument("--maxzoom", type=int, default=16)
    p.add_argument("--keep-dem", action="store_true", help="build: keep the existing DEM tiles")
    p.add_argument("--dop-minzoom", type=int, default=12, help="dop: lowest zoom")
    p.add_argument("--dom-minzoom", type=int, default=12, help="dom: lowest zoom")
    p.add_argument("--zip", help="dop-zip: the DOP20 ZIP to tile")
    p.add_argument("--quality", type=int, default=82, help="dop: WebP quality")
    p.add_argument("--topo-minzoom", type=int, default=12, help="topo: lowest zoom")
    p.add_argument(
        "--config",
        default=os.environ.get("REACH_CONFIG", str(ROOT / "config/config.yaml")),
        help="fetch, all: config with the `lgl3d` area and download settings",
    )
    p.add_argument("--points", type=int, default=1000, help="check: random terrain points")
    args = p.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    commands = {
        "build": build,
        "dom": dom,
        "trees": trees,
        "slope": slope,
        "topo": topo,
        "check": check,
        "fetch": fetch,
        "all": run_all,
    }
    commands.get(args.command, dop)(args)


if __name__ == "__main__":
    main()
