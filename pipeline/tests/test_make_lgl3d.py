"""web/scripts/make-lgl3d.py on a small LGL excerpt (notes N46).

Fixture `fixtures/lgl3d/`: three houses of the Südstadt (Fürststraße 109, 111, 113; roof forms
Mischform, unknown 9999, Pultdach) copied byte for byte from LoD2_32_504_5372_1_BW.gml, and the
DGM1 nodes around them (E 504180-504220, N 5372740-5372770) from dgm1_32_504_5372_1_bw_2020.xyz;
LGL, www.lgl-bw.de, dl-de/by-2-0.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
FIX = Path(__file__).parent / "fixtures" / "lgl3d"
GML = FIX / "LoD2_32_504_5372_1_BW.gml"
B = "{http://www.opengis.net/citygml/building/1.0}"
G = "{http://www.opengis.net/gml}"


def load_script():
    spec = importlib.util.spec_from_file_location("make_lgl3d", ROOT / "web/scripts/make-lgl3d.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules["make_lgl3d"] = mod
    spec.loader.exec_module(mod)
    return mod


def pack(raw: Path) -> Path:
    """The fixture packed like the LGL download (ZIPs and manifest.json) into `raw`.

    Also regenerates the browser-test data (web/tests/fixtures/lgl3d, no DEM tiles):
        uv run --package reach-pipeline python pipeline/tests/test_make_lgl3d.py
    """
    raw = Path(raw)
    (raw / "lod2").mkdir(parents=True, exist_ok=True)
    (raw / "dgm1").mkdir(exist_ok=True)
    lod2 = raw / "lod2" / "LoD2_32_503_5372_2_bw.zip"
    with zipfile.ZipFile(lod2, "w") as zf:
        zf.writestr(f"LoD2_32_503_5372_2_bw/{GML.name}", GML.read_bytes())
    dgm = raw / "dgm1" / "dgm1_32_503_5372_2_bw.zip"
    with zipfile.ZipFile(dgm, "w") as zf:
        for name in ("dgm1_32_504_5372_1_bw_2020.xyz", "dgm1_32_504_5372_1_bw_2020.csv"):
            zf.writestr(f"dgm1_32_503_5372_2_bw/{name}", (FIX / name).read_bytes())
    files = [
        {
            "file": str(p.relative_to(raw)),
            "url": "fixture",
            "bytes": p.stat().st_size,
            "sha256": hashlib.sha256(p.read_bytes()).hexdigest(),
            "fetched_at": "fixture",
        }
        for p in (lod2, dgm)
    ]
    (raw / "manifest.json").write_text(
        json.dumps(
            {
                "licence": "Datenlizenz Deutschland – Namensnennung – Version 2.0",
                "attribution": "Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0",
                "files": files,
            }
        )
    )
    return dgm


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    """The fixture packed like the LGL download, built into a temporary folder."""
    # the script reads and writes WebP tiles with Pillow, which (like for make-illustrated.py) is
    # not a declared dependency yet: without it the tests that run the script are skipped (N46)
    pytest.importorskip("PIL")
    mod = load_script()
    raw = tmp_path_factory.mktemp("raw")
    dgm = pack(raw)
    out = tmp_path_factory.mktemp("lgl3d")
    args = argparse.Namespace(
        lgl=str(raw),
        out=str(out),
        fallback=str(ROOT / "web/public/basemap/illustrated/dem"),
        fallback_zoom=12,
        minzoom=16,
        maxzoom=16,
    )
    mod.build(args)
    manifest = json.loads((out / "manifest.json").read_text())
    header, arrays = mod.read_tile(out / manifest["tiles"][0]["file"])
    dgm_grid = mod.read_dgm([dgm])
    return mod, out, manifest, header, arrays, dgm_grid


def lod2_vertices() -> dict[str, np.ndarray]:
    """All polygon vertices of wall, roof and ground surfaces per building, as in the file."""
    out = {}
    for _, el in ET.iterparse(GML):
        if el.tag == f"{B}Building":
            pts = []
            for kind in ("WallSurface", "RoofSurface", "GroundSurface"):
                for surf in el.iter(f"{B}{kind}"):
                    for pl in surf.iter(f"{G}posList"):
                        pts.append(np.array(pl.text.split(), dtype=np.float64).reshape(-1, 3))
            out[el.get(f"{G}id")] = np.vstack(pts)
    return out


def test_vertices_are_the_lod2_ones(built):
    _, _, _, header, a, _ = built
    e0, n0 = header["origin"]
    pos = a["pos"].astype(np.float64) + [e0, n0, 0]
    src = np.unique(np.vstack(list(lod2_vertices().values())), axis=0)
    # every LoD2 vertex is in the tile and nothing else: Float32 relative to the 1 km origin
    # keeps them to well below a millimetre, z absolute
    d = np.abs(pos[:, None, :] - src[None, :, :]).max(axis=2)
    assert d.min(axis=1).max() < 1e-4
    assert d.min(axis=0).max() < 1e-4
    assert len(pos) == len(src)


def test_roof_form_and_attributes_are_taken_over(built):
    _, _, manifest, header, a, _ = built
    rows = {b[0]: b for b in header["buildings"]}
    assert {k: v[2] for k, v in rows.items()} == {
        "DEBW_001000szAf0": "5000",
        "DEBW_001000szAg3": "9999",
        "DEBW_001000szzYR": "2100",
    }
    measured = {}
    for _, el in ET.iterparse(GML):
        if el.tag == f"{B}Building":
            measured[el.get(f"{G}id")] = float(el.findtext(f"{B}measuredHeight"))
    for gid, row in rows.items():
        assert row[1] == "31001_1010"  # Wohnhaus
        assert row[3] == pytest.approx(measured[gid], abs=1e-9)
        assert row[6] > row[5] >= row[4]  # ridge above eaves above ground
    # each roof triangle carries its building's roof form
    roof = a["tri_c"] >= 2
    forms = {header["roof_types"][c - 2] for c in a["tri_c"][roof]}
    assert forms == {"5000", "9999", "2100"}
    for t in np.flatnonzero(roof):
        assert header["roof_types"][a["tri_c"][t] - 2] == header["buildings"][a["tri_b"][t]][2]
    assert manifest["counts"]["buildings"] == 3
    assert manifest["counts"]["units_roof_9999"] == 1


def test_base_stands_on_the_terrain(built):
    _, _, _, header, a, dgm = built
    e0, n0 = header["origin"]
    ground = np.unique(a["tri"][a["tri_c"] == 1])
    p = a["pos"][ground].astype(np.float64)
    terrain = dgm.sample(p[:, 0] + e0, p[:, 1] + n0)
    dz = p[:, 2] - terrain
    assert not np.isnan(dz).any()
    # LoD2 BW: one flat ground polygon at the lowest terrain point of the footprint, so no
    # corner floats above the terrain and the lowest corner meets it (within the 0.3 m target)
    assert dz.max() < 0.3  # DGM1 accuracy is 0.15 m (metadata), the target 0.3 m
    bid = np.repeat(a["tri_b"][a["tri_c"] == 1], 3)
    corner_b = bid[np.unique(a["tri"][a["tri_c"] == 1].ravel(), return_index=True)[1]]
    for b in np.unique(corner_b):
        assert np.abs(dz[corner_b == b]).min() < 0.3


def test_terrain_tiles_match_the_dgm1(built):
    mod, out, manifest, _, _, dgm = built
    rng = np.random.default_rng(1)
    e = 504182 + rng.random(200) * 36
    n = 5372742 + rng.random(200) * 26
    lon, lat = mod.TO_LL.transform(e, n)
    ts = mod.TileSampler(out, 16)
    got = np.array([ts.sample(a, b) for a, b in zip(lon, lat, strict=True)])
    err = got - dgm.sample(e, n)
    assert np.sqrt(np.mean(err**2)) < 0.05
    assert manifest["dem"]["maxzoom"] == 16
    assert manifest["crs"]["height"].startswith("DHHN2016")


def test_triangulation_keeps_holes():
    mod = load_script()
    outer = np.array([[0, 0, 5], [10, 0, 5], [10, 10, 5], [0, 10, 5]], dtype=float)
    hole = np.array([[4, 4, 5], [4, 6, 5], [6, 6, 5], [6, 4, 5]], dtype=float)
    tris = mod.triangulate([outer, hole])
    pts = np.vstack([outer, hole])
    area = 0.0
    for i, j, k in tris:
        u, v = pts[j] - pts[i], pts[k] - pts[i]
        area += abs(u[0] * v[1] - u[1] * v[0]) / 2
    assert area == pytest.approx(100 - 4)


def test_triangles_keep_the_polygon_orientation():
    mod = load_script()
    # a wall facing south (outer normal -y) written counter-clockwise seen from outside
    wall = np.array([[0, 0, 0], [10, 0, 0], [10, 0, 3], [0, 0, 3]], dtype=float)
    for ring in (wall, wall[::-1]):
        tris = mod.triangulate([ring])
        a, b, c = ring[tris[:, 0]], ring[tris[:, 1]], ring[tris[:, 2]]
        n = np.cross(b - a, c - a)
        expected = np.sign(np.cross(ring[1] - ring[0], ring[2] - ring[0]))
        assert (np.sign(n) == expected).all()


def cone(shape: tuple[int, int], j: int, i: int, h: float, r: float) -> np.ndarray:
    jj, ii = np.mgrid[0 : shape[0], 0 : shape[1]]
    return np.clip(h * (1 - np.hypot(jj - j, ii - i) / r), 0, None)


def test_trees_are_the_crown_tops_outside_buildings():
    """Two crowns of 12 m and 8 m, and a 10 m building that is not a tree (N47)."""
    mod = load_script()
    shape = (80, 80)
    ndom = np.maximum(cone(shape, 20, 20, 12.0, 6.0), cone(shape, 50, 45, 8.0, 4.0))
    blocked = np.zeros(shape, dtype=bool)
    ndom[60:70, 60:72] = 10.0
    blocked[60:70, 60:72] = True
    j, i, h, r = mod.find_trees(ndom, blocked)
    found = sorted(zip(j.tolist(), i.tolist(), h.round(2).tolist(), strict=True))
    assert found == [
        (20, 20, 12.0),
        (50, 45, 8.0),
    ]
    # the crown ends where the height falls below 55 % of the top: a radius of 2.7 m for the
    # 6 m cone, 1.8 m for the 4 m one (in whole metres along 8 directions, so roughly)
    big, small = r[np.argsort(-h)]
    assert 2.0 <= big <= 3.6
    assert 1.0 <= small <= 2.6


def test_low_vegetation_and_close_tops_are_not_trees():
    mod = load_script()
    shape = (40, 40)
    # a 3.5 m hedge is vegetation but no tree; two tops 2 m apart are one crown
    ndom = np.full(shape, 3.5)
    ndom = np.maximum(ndom, cone(shape, 20, 20, 9.0, 5.0))
    ndom = np.maximum(ndom, cone(shape, 20, 22, 8.5, 5.0))
    j, _, h, _ = mod.find_trees(ndom, np.zeros(shape, dtype=bool))
    assert len(j) == 1 and h[0] == pytest.approx(9.0)


def test_tree_tiles_round_trip(tmp_path):
    mod = load_script()
    rows = np.array([[10.5, 20.5, 330.12, 12.3, 3.5], [999.5, 0.5, 401.0, 4.2, 1.0]])
    header = {"origin": [504000.0, 5372000.0], "lnglat": {"lon": [9], "lat": [48]}, "count": 2}
    n = mod.write_trees(tmp_path / "t.bin", header, rows)
    buf = (tmp_path / "t.bin").read_bytes()
    assert len(buf) == n and buf[:4] == b"RLTR"
    hl = int.from_bytes(buf[8:12], "little")
    assert json.loads(buf[12 : 12 + hl]) == header
    assert (12 + hl) % 4 == 0
    back = np.frombuffer(buf, dtype="<f4", offset=12 + hl).reshape(-1, 5)
    assert np.allclose(back, rows, atol=1e-4)


if __name__ == "__main__":  # regenerate web/tests/fixtures/lgl3d (see pack)
    import tempfile

    with tempfile.TemporaryDirectory() as tmp:
        pack(Path(tmp))
        mod = load_script()
        out = ROOT / "web/tests/fixtures/lgl3d"
        mod.build(
            argparse.Namespace(
                lgl=tmp,
                out=str(out),
                fallback="",
                fallback_zoom=12,
                minzoom=13,
                maxzoom=12,
            )
        )
