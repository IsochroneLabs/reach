"""A local preview of the crawled place details (notes N38): one HTML page, never published.

    uv run python -m reach_pipeline.places.preview [--config PATH]

Joins every snapshot in `data/places/` (newest wins) with the destinations and labels of the
latest run and writes `data/places/preview/index.html` with the photos next to it. The page
shows, per place, our OSM name next to the entry of the source (name, distance, rating, number
of reviews, opening hours, website, photos), with a summary per destination type and a filter.
The data and the photos are the source's: the page stays on this computer.
"""

from __future__ import annotations

import argparse
import html
import logging
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd

from reach_pipeline.config import Config, load_config
from reach_pipeline.places.crawl import SNAPSHOTS, latest_run, previous

log = logging.getLogger(__name__)

EXT = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif"}


def ours(vdir: Path) -> pd.DataFrame:
    """Our places: id, type, OSM name (one row per destination id)."""
    frames = [gpd.read_parquet(vdir / "destinations.parquet")]
    labels = vdir / "destination_labels.parquet"
    if labels.exists():
        frames.append(gpd.read_parquet(labels))
    cols = ["destination_id", "destination_type", "name"]
    out = pd.concat([f[cols] for f in frames], ignore_index=True)
    return out.drop_duplicates("destination_id").rename(columns={"name": "osm_name"})


def photos_of(root: Path, out_dir: Path) -> dict[str, list[str]]:
    """Write the photos of all snapshots next to the page; destination id → file names."""
    photo_dir = out_dir / "photos"
    photo_dir.mkdir(parents=True, exist_ok=True)
    out: dict[str, list[str]] = {}
    for snap in sorted(root.glob("*/photos.parquet"), reverse=True):
        frame = pd.read_parquet(snap)
        for row in frame.itertuples():
            if row.destination_id in out and len(out[row.destination_id]) > row.photo_index:
                continue
            safe = "".join(c if c.isalnum() else "_" for c in row.destination_id)
            name = f"{safe}_{row.photo_index}.{EXT.get(row.content_type, 'jpg')}"
            (photo_dir / name).write_bytes(row.bytes)
            out.setdefault(row.destination_id, []).append(f"photos/{name}")
    return out


def _e(value: object) -> str:
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return ""
    return html.escape(str(value))


def page(table: pd.DataFrame, photos: dict[str, list[str]]) -> str:
    """The HTML of the preview."""
    summary = (
        table.assign(matched=table["status"].eq("matched"))
        .groupby("destination_type")
        .agg(
            places=("destination_id", "size"),
            asked=("status", "count"),
            matched=("matched", "sum"),
            rating=("rating", "mean"),
            hours=("opening_hours", "count"),
        )
        .sort_values("places", ascending=False)
    )
    head = "".join(
        f"<tr><td>{_e(t)}</td><td>{r.places}</td><td>{r.asked}</td><td>{int(r.matched)}</td>"
        f"<td>{'' if pd.isna(r.rating) else f'{r.rating:.1f}'}</td><td>{r.hours}</td></tr>"
        for t, r in summary.iterrows()
    )
    rows = []
    for r in table.sort_values(["destination_type", "osm_name"]).itertuples():
        stars = ""
        if not pd.isna(r.rating):
            stars = f"{'★' * round(r.rating)}{'☆' * (5 - round(r.rating))} {r.rating:.1f}"
            if not pd.isna(r.review_count):
                stars += f" ({int(r.review_count)})"
            counts = getattr(r, "rating_counts", None)
            if isinstance(counts, (list, np.ndarray)):
                stars += "".join(
                    f"<br><small>{n} ★ {int(c)}</small>"
                    for n, c in reversed(list(enumerate(counts, 1)))
                )
        imgs = "".join(
            f'<a href="{p}"><img src="{p}" loading="lazy" alt=""></a>'
            for p in photos.get(r.destination_id, [])
        )
        site = (
            f'<a href="{_e(r.website)}">{_e(r.website)}</a>' if isinstance(r.website, str) else ""
        )
        dist = "" if pd.isna(r.match_distance_m) else f"{r.match_distance_m:.0f} m"
        rows.append(
            f'<tr data-type="{_e(r.destination_type)}" data-status="{_e(r.status) or "not_asked"}">'
            f"<td>{_e(r.destination_type)}</td><td>{_e(r.osm_name)}</td>"
            f"<td>{_e(r.name)}<br><small>{_e(r.address)}</small></td><td>{dist}</td>"
            f"<td>{stars}</td><td><small>{_e(r.opening_hours)}</small></td>"
            f"<td><small>{site}</small></td><td class=ph>{imgs}</td>"
            f"<td>{_e(r.status) or 'not asked'}</td></tr>"
        )
    types = "".join(f"<option>{_e(t)}</option>" for t in summary.index)
    return f"""<!doctype html><html lang=en><meta charset=utf-8>
<meta name=viewport content="width=device-width,initial-scale=1">
<title>Place details preview (local)</title>
<style>
body{{font:14px/1.4 system-ui,sans-serif;margin:24px;color:#111}}
table{{border-collapse:collapse;width:100%}}td,th{{border-bottom:1px solid #ddd;padding:4px 6px;
vertical-align:top;text-align:left}}th{{position:sticky;top:0;background:#fff}}
.ph img{{height:72px;margin:0 4px 4px 0}}small{{color:#555}}
tr[data-status=no_match] td{{color:#888}}.bar{{margin:12px 0;display:flex;gap:12px}}
</style>
<h1>Place details preview</h1>
<p>Local only. Our OSM places next to the entries of the source; the data and the photos are
the source's. {len(table)} places, {int(table["status"].eq("matched").sum())} matched.</p>
<table><tr><th>type</th><th>places</th><th>asked</th><th>matched</th><th>mean rating</th>
<th>with hours</th></tr>{head}</table>
<div class=bar><label>type <select id=t><option value="">all</option>{types}</select></label>
<label>status <select id=s><option value="">all</option><option>matched</option>
<option>no_match</option><option value=not_asked>not asked</option></select></label></div>
<table id=places><tr><th>type</th><th>our name (OSM)</th><th>source name</th><th>distance</th>
<th>rating</th><th>hours</th><th>website</th><th>photos</th><th>status</th></tr>
{"".join(rows)}</table>
<script>
const t=document.getElementById('t'),s=document.getElementById('s')
function f(){{for(const r of document.querySelectorAll('#places tr[data-type]'))
r.hidden=(t.value&&r.dataset.type!==t.value)||(s.value&&r.dataset.status!==s.value)}}
t.onchange=s.onchange=f
</script></html>"""


def run(cfg: Config) -> Path:
    """Write the preview page and its photos; return the page path."""
    root = cfg.data_dir / SNAPSHOTS
    places = previous(root)
    base = ours(latest_run(cfg))
    detail = (
        places.drop(columns=["destination_type"], errors="ignore") if places is not None else None
    )
    table = base.merge(detail, on="destination_id", how="left") if detail is not None else base
    for col in (
        "name",
        "address",
        "rating",
        "review_count",
        "rating_counts",
        "opening_hours",
        "website",
    ):
        if col not in table.columns:
            table[col] = None
    for col in ("status", "match_distance_m"):
        if col not in table.columns:
            table[col] = None
    out_dir = root / "preview"
    out_dir.mkdir(parents=True, exist_ok=True)
    target = out_dir / "index.html"
    target.write_text(page(table, photos_of(root, out_dir)), encoding="utf-8")
    log.info("places: preview of %d places at %s", len(table), target)
    return target


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    ap = argparse.ArgumentParser(prog="reach_pipeline.places.preview")
    ap.add_argument("--config", default="config/config.yaml")
    args = ap.parse_args(argv)
    run(load_config(Path(args.config)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
