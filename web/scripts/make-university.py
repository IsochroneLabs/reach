"""Build ``university.geojson`` from an ``osmium export`` stream (D5/N28, building level N35).

Keeps the university's buildings of the Tübingen extract: OSM buildings tagged as university
(``amenity=university``, ``building=university``, operator Universität / Universitätsklinikum
Tübingen) and every building that holds a teaching building of ``config/campus_buildings.csv``
(from Alma, N31) or a building of the official address list ``config/university_buildings.csv``
(N30), within 2.5 km of a campus area. Each footprint gets

- ``building_id``: the teaching building it belongs to (null if no course is taught there), which
  the app matches with the programme's campus sites;
- ``title``, ``address``, ``institutes``: from the official address list, for the info card;
- ``area``: the nearest campus area; ``name``: the OSM name.

Run with the pipeline environment after ``reach_pipeline.programmes build``:

    osmium tags-filter /tmp/tuebingen.osm.pbf -o /tmp/buildings.osm.pbf w/building
    osmium export /tmp/buildings.osm.pbf -f geojsonseq -o /tmp/buildings.geojsonseq \\
        --geometry-types=polygon -a type,id
    uv run --package reach-pipeline python web/scripts/make-university.py \\
        --input /tmp/buildings.geojsonseq --output web/public/basemap/university.geojson
"""

from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path

import shapely
import yaml
from pyproj import Transformer
from shapely.geometry import Point, shape
from shapely.strtree import STRtree

OPERATORS = ("universität tübingen", "universitätsklinikum tübingen")
# a teaching or official building point this close to a footprint belongs to it (address points
# sit at the entrance, often just outside the outline)
MATCH_M = 25.0
# a teaching building with no footprint that close gets the nearest footprint up to this distance
FALLBACK_M = 80.0
MAX_AREA_M = 2500.0
INSTITUTES_MAX = 6


def clean(coords, digits: int = 5) -> list[tuple[float, float]]:
    out: list[tuple[float, float]] = []
    for x, y in coords:
        point = (round(x, digits), round(y, digits))
        if not out or out[-1] != point:
            out.append(point)
    return out


def tidy(geom) -> dict | None:
    polygons = [geom] if geom.geom_type == "Polygon" else list(geom.geoms)
    rings = []
    for polygon in polygons:
        shell = clean(polygon.exterior.coords)
        if len(shell) < 4:
            continue
        holes = [h for ring in polygon.interiors if len(h := clean(ring.coords)) >= 4]
        rings.append([shell, *holes])
    if not rings:
        return None
    if len(rings) == 1:
        return {"type": "Polygon", "coordinates": rings[0]}
    return {"type": "MultiPolygon", "coordinates": rings}


def read_points(path: Path, project) -> list[tuple[Point, dict[str, str]]]:
    with path.open(encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    return [
        (Point(project(float(r["lon"]), float(r["lat"]))), r)
        for r in rows
        if r.get("lon") and r.get("lat")
    ]


def nearest_within(geom, points, tree: STRtree, limit: float) -> dict[str, str] | None:
    """The row of the point closest to ``geom`` within ``limit`` metres, if any."""
    if not points:
        return None
    hits = tree.query(geom.buffer(limit))
    best = min(hits, key=lambda i: geom.distance(points[i][0]), default=None)
    if best is None or geom.distance(points[best][0]) > limit:
        return None
    return points[best][1]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True, type=Path)
    ap.add_argument("--config", type=Path, default=Path("config/campus.yaml"))
    ap.add_argument("--output", type=Path, default=Path("web/public/basemap/university.geojson"))
    args = ap.parse_args()

    cfg = yaml.safe_load(args.config.read_text(encoding="utf-8"))
    project = Transformer.from_crs(4326, 25832, always_xy=True).transform
    areas = {key: Point(project(*value["point"])) for key, value in cfg["areas"].items()}
    teaching = read_points(args.config.parent / "campus_buildings.csv", project)
    official = read_points(args.config.parent / "university_buildings.csv", project)
    teaching_tree = STRtree([p for p, _ in teaching])
    official_tree = STRtree([p for p, _ in official])

    # every building footprint near a campus area, in metres
    footprints: list[tuple[object, object, dict, str]] = []
    with args.input.open(encoding="utf-8") as f:
        for line in f:
            line = line.lstrip("\x1e").strip()
            if not line:
                continue
            item = json.loads(line)
            tags = item["properties"]
            if "hochschule reutlingen" in (tags.get("name") or "").lower():
                continue
            geom = shape(item["geometry"])
            if geom.is_empty:
                continue
            metric = shapely.transform(geom, lambda x, y: project(x, y), interleaved=False)
            area, distance = min(
                ((k, metric.distance(p)) for k, p in areas.items()), key=lambda kv: kv[1]
            )
            if distance <= MAX_AREA_M:
                footprints.append((geom, metric, tags, area))

    teach_of = [nearest_within(m, teaching, teaching_tree, MATCH_M) for _, m, _, _ in footprints]
    # teaching buildings whose address point is further from the outline: nearest footprint
    found = {t["building_id"] for t in teach_of if t}
    footprint_tree = STRtree([m for _, m, _, _ in footprints])
    for point, row in teaching:
        if row["building_id"] in found:
            continue
        hits = [i for i in footprint_tree.query(point.buffer(FALLBACK_M)) if teach_of[i] is None]
        best = min(hits, key=lambda i: footprints[i][1].distance(point), default=None)
        if best is not None and footprints[best][1].distance(point) <= FALLBACK_M:
            teach_of[best] = row

    features = []
    counts = {"tagged": 0, "teaching": 0, "official": 0}
    seen_teaching: set[str] = set()
    for (geom, metric, tags, area), teach in zip(footprints, teach_of, strict=True):
        name = (tags.get("name") or "").strip()
        operator = (tags.get("operator") or "").lower()
        tagged = (
            tags.get("amenity") == "university"
            or tags.get("building") == "university"
            or any(op in operator for op in OPERATORS)
        )
        off = nearest_within(metric, official, official_tree, MATCH_M)
        if not (tagged or teach or off):
            continue
        geometry = tidy(geom.simplify(0.00002, preserve_topology=True))
        if geometry is None:
            continue
        institutes = list(
            dict.fromkeys(
                s.strip()
                for s in (off or {}).get("institutes", "").split(";")
                if sum(c.isalpha() for c in s) >= 3 and not s.strip().startswith("Eingang")
            )
        )
        features.append(
            {
                "type": "Feature",
                "properties": {
                    "building_id": teach["building_id"] if teach else None,
                    "title": (off or {}).get("title") or (teach or {}).get("name") or None,
                    "address": (off or {}).get("address") or (teach or {}).get("address") or None,
                    "institutes": institutes[:INSTITUTES_MAX],
                    "area": area,
                    "name": name or None,
                },
                "geometry": geometry,
            }
        )
        counts["tagged"] += tagged
        counts["teaching"] += teach is not None
        counts["official"] += off is not None
        if teach:
            seen_teaching.add(teach["building_id"])

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(
            {"type": "FeatureCollection", "features": features},
            ensure_ascii=False,
            separators=(",", ":"),
        ),
        encoding="utf-8",
    )
    missing = sorted({r["building_id"] for _, r in teaching} - seen_teaching)
    print(
        f"{len(features)} footprints, {args.output.stat().st_size / 1e6:.2f} MB: {counts}; "
        f"teaching buildings without a footprint: {missing or 'none'}"
    )


if __name__ == "__main__":
    main()
