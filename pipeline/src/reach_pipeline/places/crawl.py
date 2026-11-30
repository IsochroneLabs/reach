"""Crawl the place details of the run's destinations (notes N31).

    uv run python -m reach_pipeline.places.crawl [--config PATH] [--max N] [--refresh]

What it does, for every destination and label of the latest run:

1. ask Google for the place (name + city) and take the answer that lies closest to our point
   (the point is the OSM one; a place further away than `max_match_distance_m` is not ours),
2. write what Google says (rating, number of reviews, opening hours, website) and download up
   to `photos_per_destination` photos in our own size,
3. write `data/places/<snapshot_id>/places.parquet` (the details) and `photos.parquet` (the
   photos as bytes).

Polite: one request at a time, `place_media.request_interval_s` apart, a plain user agent and
no account. The crawl stops with a clear error when Google blocks it, and it can be continued:
a destination that is already in the last snapshot is not asked again (unless `--refresh`).

**The data is Google's and the photos belong to the people who took them** (notes N31): the
crawl is a demo step, it is switched off in the config and it is not part of `make refresh`.
"""

from __future__ import annotations

import argparse
import logging
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import geopandas as gpd
import pandas as pd
from pyproj import Transformer

from reach_pipeline.config import Config, PlaceMedia, load_config
from reach_pipeline.errors import ExternalError, StageValidationError
from reach_pipeline.places.base import hours_to_osm
from reach_pipeline.places.google import Blocked, GoogleMaps, resized

log = logging.getLogger(__name__)

SNAPSHOTS = "places"
CRS = "EPSG:25832"
TO_PROJECTION = Transformer.from_crs("EPSG:4326", CRS, always_xy=True)
# the words that say nothing about a place
_STOP = {"der", "die", "das", "und", "am", "an", "bei", "für", "the", "and", "von", "im"}
PLACE_COLUMNS = [
    "destination_id",
    "destination_type",
    "provider",
    "name",
    "address",
    "place_id",
    "place_url",
    "rating",
    "review_count",
    "opening_hours",
    "website",
    "match_distance_m",
    "lon",
    "lat",
    "status",
    "fetched_at",
]
PHOTO_COLUMNS = ["destination_id", "photo_index", "source_url", "content_type", "bytes"]


def tokens(name: str) -> set[str]:
    """The words of a name that say something about the place."""
    words = re.split(r"[^0-9a-zäöüß]+", (name or "").lower())
    return {w for w in words if len(w) >= 4 and w not in _STOP}


def name_matches(ours: str, theirs: str) -> bool:
    """Do the two names talk about the same place?"""
    a, b = tokens(ours), tokens(theirs)
    return bool(a and b and (a & b))


def distance_m(lon: float, lat: float, point: Any) -> float:
    """How far a point in WGS84 is from our point in EPSG:25832 (metres)."""
    x, y = TO_PROJECTION.transform(lon, lat)
    return float(((x - point.x) ** 2 + (y - point.y) ** 2) ** 0.5)


def latest_run(cfg: Config) -> Path:
    """The validate directory of the newest run that has destinations."""
    runs = sorted((cfg.data_dir / "runs").glob("*/validate/destinations.parquet"))
    if not runs:
        raise StageValidationError(
            "places: no validate/destinations.parquet; run the pipeline first"
        )
    return runs[-1].parent


def wanted(cfg: Config, vdir: Path, limit: int | None) -> gpd.GeoDataFrame:
    """The destinations and labels of the run: the places we ask Google about."""
    frames = []
    dest = gpd.read_parquet(vdir / "destinations.parquet")
    frames.append(dest[["destination_id", "destination_type", "name", "geometry"]])
    labels = vdir / "destination_labels.parquet"
    if labels.exists():
        lab = gpd.read_parquet(labels)
        frames.append(lab[["destination_id", "destination_type", "name", "geometry"]])
    out = gpd.GeoDataFrame(pd.concat(frames, ignore_index=True), crs=CRS)
    # a place with several points (a park with several entrances) is asked about once; a place
    # without a name cannot be searched
    out = out.drop_duplicates("destination_id")
    out = out[out["name"].fillna("").astype(str).str.strip().str.len() > 0]
    if limit:
        out = out.head(limit)
    return out


def previous(root: Path) -> pd.DataFrame | None:
    """The rows of all earlier snapshots (newest wins), so a second run does not ask again."""
    snaps = sorted(root.glob("*/places.parquet"))
    if not snaps:
        return None
    frames = [pd.read_parquet(s) for s in reversed(snaps)]
    return pd.concat(frames, ignore_index=True).drop_duplicates("destination_id")


def write(out_dir: Path, rows: list[dict[str, Any]], photos: list[dict[str, Any]]) -> None:
    """Write the snapshot so far (also after a block or Ctrl-C: nothing asked is lost)."""
    pd.DataFrame(rows, columns=PLACE_COLUMNS).to_parquet(out_dir / "places.parquet", index=False)
    pd.DataFrame(photos, columns=PHOTO_COLUMNS).to_parquet(out_dir / "photos.parquet", index=False)


def download_photos(client: GoogleMaps, place, cfg: PlaceMedia) -> list[tuple[str, str, bytes]]:
    """The photos of a place: (source URL, content type, bytes)."""
    out: list[tuple[str, str, bytes]] = []
    for photo in place.photos[: cfg.photos_per_destination]:
        url = resized(photo.url, cfg.photo_width_px, cfg.photo_height_px)
        try:
            response = client.client.get(url)
        except Exception as exc:  # a photo that does not load is not a reason to stop
            log.warning("places: photo %s failed: %s", url[:80], exc)
            continue
        if response.status_code != 200 or not response.content:
            log.warning("places: photo %s → HTTP %s", url[:80], response.status_code)
            continue
        content_type = response.headers.get("content-type", "image/jpeg").split(";")[0]
        out.append((photo.url, content_type, response.content))
    return out


def run(
    cfg: Config,
    max_destinations: int | None = None,
    refresh: bool = False,
    client: GoogleMaps | None = None,
) -> Path:
    """Crawl the places of the latest run and write a snapshot."""
    media = cfg.place_media
    if media is None or not media.enabled:
        raise StageValidationError(
            "place_media.enabled is false in the config; nothing to do (notes N31)"
        )
    vdir = latest_run(cfg)
    places = wanted(cfg, vdir, max_destinations or media.max_destinations or None)
    root = cfg.data_dir / SNAPSHOTS
    done = previous(root)
    known: set[str] = set()
    if done is not None and not refresh:
        known = set(done["destination_id"])

    snapshot_id = datetime.now(UTC).replace(microsecond=0).strftime("%Y%m%dT%H%M%SZ")
    out_dir = root / snapshot_id
    out_dir.mkdir(parents=True, exist_ok=True)

    own = client or GoogleMaps(
        interval_s=media.request_interval_s,
        timeout_s=media.timeout_s,
        user_agent=media.user_agent,
    )
    city = cfg.study_area.city_name
    rows: list[dict[str, Any]] = []
    photos: list[dict[str, Any]] = []
    matched = skipped = 0
    todo = int((~places["destination_id"].isin(known)).sum())
    log.info("places: %d places to ask about, %d known from earlier snapshots", todo, len(known))
    try:
        for row in places.itertuples():
            destination_id = row.destination_id
            if destination_id in known:
                skipped += 1
                continue
            query = f"{row.name}, {city}"
            found = None
            try:
                candidates = own.search(query, photo_limit=media.photos_per_destination)
            except Blocked:
                raise
            except ExternalError as exc:
                # one place may fail without stopping the crawl
                log.warning("places: %s failed: %s", destination_id, exc)
                candidates = []
            except Exception as exc:
                log.warning("places: %s failed: %s", destination_id, exc)
                candidates = []
            for candidate in candidates:
                if not candidate.name or not name_matches(row.name, candidate.name):
                    continue
                distance = distance_m(candidate.lon, candidate.lat, row.geometry)
                if distance > media.max_match_distance_m:
                    continue
                if found is None or distance < found[0]:
                    found = (distance, candidate)
            now = datetime.now(UTC).isoformat()
            if found is None:
                rows.append(
                    {
                        "destination_id": destination_id,
                        "destination_type": row.destination_type,
                        "provider": media.provider,
                        "name": None,
                        "address": None,
                        "place_id": None,
                        "place_url": None,
                        "rating": None,
                        "review_count": None,
                        "opening_hours": None,
                        "website": None,
                        "match_distance_m": None,
                        "lon": None,
                        "lat": None,
                        "status": "no_match",
                        "fetched_at": now,
                    }
                )
                continue
            distance, place = found
            matched += 1
            rows.append(
                {
                    "destination_id": destination_id,
                    "destination_type": row.destination_type,
                    "provider": place.provider,
                    "name": place.name,
                    "address": place.address,
                    "place_id": place.place_id,
                    "place_url": place.place_url,
                    "rating": place.rating,
                    "review_count": place.review_count,
                    "opening_hours": hours_to_osm(place.hours),
                    "website": place.website,
                    "match_distance_m": round(distance, 1),
                    "lon": place.lon,
                    "lat": place.lat,
                    "status": "matched",
                    "fetched_at": now,
                }
            )
            for index, (url, content_type, data) in enumerate(download_photos(own, place, media)):
                photos.append(
                    {
                        "destination_id": destination_id,
                        "photo_index": index,
                        "source_url": url,
                        "content_type": content_type,
                        "bytes": data,
                    }
                )
            if len(rows) % 25 == 0:
                log.info("places: %d / %d places, %d matched", len(rows), todo, matched)
                write(out_dir, rows, photos)
    finally:
        if client is None:
            own.close()
        write(out_dir, rows, photos)
        log.info(
            "places: %s: %d places (%d matched, %d skipped, %d requests), %d photos",
            snapshot_id,
            len(rows),
            matched,
            skipped,
            own.requests,
            len(photos),
        )
    return out_dir


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    ap = argparse.ArgumentParser(prog="reach_pipeline.places.crawl")
    ap.add_argument("--config", default="config/config.yaml")
    ap.add_argument("--max", type=int, default=None, help="places to ask about")
    ap.add_argument(
        "--refresh", action="store_true", help="ask again about the places of the last snapshot"
    )
    args = ap.parse_args(argv)
    cfg = load_config(Path(args.config))
    try:
        run(cfg, max_destinations=args.max, refresh=args.refresh)
    except (ExternalError, StageValidationError) as exc:
        log.error("%s", exc)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
