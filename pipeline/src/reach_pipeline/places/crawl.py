"""Crawl the place details of the run's destinations (notes N38).

    uv run python -m reach_pipeline.places.crawl [--config PATH] [--max N] [--refresh] [--since ID]

What it does, for every destination and label of the latest run:

1. ask Google for the place (name + city; a place without a name as "<category> <nearest
   street>, city") and take the answer closest to our point that shares a word of the name and,
   where the config has words for the type, one of Google's categories (notes N40),
2. write what Google says (rating, number of reviews, opening hours, website) and download up
   to `photos_per_destination` photos in our own size,
3. write `data/places/<snapshot_id>/places.parquet` (the details) and `photos.parquet` (the
   photos as bytes).

Polite: one request at a time, `place_media.request_interval_s` apart, a plain user agent and
no account. The crawl stops with a clear error when Google blocks it, and it can be continued:
a destination that is already in the last snapshot is not asked again (unless `--refresh`).

**The data is Google's and the photos belong to the people who took them** (notes N38): the
crawl is a demo step, it is switched off in the config and it is not part of `make refresh`.
"""

from __future__ import annotations

import argparse
import logging
import re
import time
from collections.abc import Callable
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
    "categories",
    "business_status",
    "query",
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


def category_words(media: PlaceMedia, dtype: str, label: object) -> list[str] | None:
    """The category words of a place: of "type:label" if the config has them, else of the type;
    None if neither (a type nobody configured yet: matched by name and distance only)."""
    if isinstance(label, str) and label and f"{dtype}:{label}" in media.categories:
        return media.categories[f"{dtype}:{label}"]
    return media.categories.get(dtype)


def category_matches(categories: list[str], words: list[str]) -> bool:
    """Does one of the source's categories contain one of the words?"""
    lowered = [c.lower() for c in categories]
    return any(w.lower() in c for c in lowered for w in words)


def search_word(cfg: Config, dtype: str, label: object) -> str:
    """What to search for a place without a name: its sport or hobby category ("Tennis",
    "Klettern"), else its type ("Park"), in German as Google is asked in German."""
    labels = cfg.destination_labels
    if isinstance(label, str) and label and labels is not None:
        for group in (labels.sport.categories, labels.hobby.categories):
            if label in group:
                return re.split(r",| und ", group[label].label.de)[0].strip()
    return cfg.destination_types[dtype].label.de


def nearest_streets(places: gpd.GeoDataFrame, vdir: Path, max_m: float) -> pd.Series:
    """Street of the nearest address within `max_m` metres, per place (index of `places`)."""
    path = vdir / "addresses.parquet"
    if places.empty or not path.exists():
        return pd.Series(pd.NA, index=places.index, dtype="object")
    addresses = gpd.read_parquet(path, columns=["street", "geometry"]).to_crs(places.crs)
    near = gpd.sjoin_nearest(
        places[["geometry"]], addresses, how="left", max_distance=max_m, distance_col="d"
    )
    near = near[~near.index.duplicated(keep="first")]
    return near["street"].reindex(places.index)


def query_of(cfg: Config, row: Any, street: object) -> str | None:
    """The search text of a place; None for a place without a name and without a street."""
    city = cfg.study_area.city_name
    name = str(row.name or "").strip()
    if name:
        return f"{name}, {city}"
    if not isinstance(street, str) or not street:
        return None
    return f"{search_word(cfg, row.destination_type, row.label)} {street}, {city}"


def choose(row: Any, candidates: list, media: PlaceMedia) -> tuple[float, Any, str]:
    """The candidate of the place: (distance, candidate or None, status). The status says why
    nothing matched: no_match, or category_mismatch when only the category was wrong."""
    name = str(row.name or "").strip()
    words = category_words(media, row.destination_type, row.label)
    if name:
        limit = media.max_match_distance_m
    elif words is not None:
        limit = media.unnamed_max_match_distance_m
    else:
        limit = media.unchecked_max_match_distance_m
    best: tuple[float, Any] | None = None
    wrong_category = False
    for candidate in candidates:
        if not candidate.name or (name and not name_matches(name, candidate.name)):
            continue
        distance = distance_m(candidate.lon, candidate.lat, row.geometry)
        if distance > limit:
            continue
        if words is not None and not category_matches(candidate.categories, words):
            wrong_category = True
            continue
        if best is None or distance < best[0]:
            best = (distance, candidate)
    if best is None:
        return 0.0, None, "category_mismatch" if wrong_category else "no_match"
    return best[0], best[1], "matched"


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
    """Every destination and label of the run, of every type (also types added later): the
    places we ask Google about. Places without a name are kept; they are searched by category
    and street (`query_of`)."""
    cols = ["destination_id", "destination_type", "name", "label", "geometry"]
    frames = [gpd.read_parquet(vdir / "destinations.parquet").reindex(columns=cols)]
    labels = vdir / "destination_labels.parquet"
    if labels.exists():
        frames.append(gpd.read_parquet(labels).reindex(columns=cols))
    out = gpd.GeoDataFrame(pd.concat(frames, ignore_index=True), geometry="geometry", crs=CRS)
    # a place with several points (a park with several entrances) is asked about once
    out = out.drop_duplicates("destination_id")
    out["name"] = out["name"].fillna("").astype(str).str.strip()
    if limit:
        out = out.head(limit)
    return out


def previous(root: Path, since: str | None = None) -> pd.DataFrame | None:
    """The rows of all earlier snapshots (newest wins), so a second run does not ask again.

    `since` (a snapshot id) leaves out older snapshots: a refresh that stopped goes on without
    taking the answers of the crawl it refreshes.
    """
    snaps = sorted(
        s for s in root.glob("*/places.parquet") if since is None or s.parent.name >= since
    )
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
    since: str | None = None,
    sleep: Callable[[float], None] = time.sleep,
) -> Path:
    """Crawl the places of the latest run and write a snapshot."""
    media = cfg.place_media
    if media is None or not media.enabled:
        raise StageValidationError(
            "place_media.enabled is false in the config; nothing to do (notes N38)"
        )
    vdir = latest_run(cfg)
    places = wanted(cfg, vdir, max_destinations or media.max_destinations or None)
    root = cfg.data_dir / SNAPSHOTS
    done = previous(root, since)
    known: set[str] = set()
    if done is not None and not refresh:
        # a place whose search failed is asked again; an answer without a match is not
        known = set(done.loc[done["status"].ne("failed"), "destination_id"])

    snapshot_id = datetime.now(UTC).replace(microsecond=0).strftime("%Y%m%dT%H%M%SZ")
    out_dir = root / snapshot_id
    out_dir.mkdir(parents=True, exist_ok=True)

    own = client or GoogleMaps(
        interval_s=media.request_interval_s,
        timeout_s=media.timeout_s,
        user_agent=media.user_agent,
    )
    rows: list[dict[str, Any]] = []
    photos: list[dict[str, Any]] = []
    matched = skipped = failures = pauses = logged = 0
    todo = int((~places["destination_id"].isin(known)).sum())
    unnamed = places["name"].eq("")
    streets = nearest_streets(places[unnamed], vdir, media.unnamed_street_max_m)
    unchecked = sorted(
        set(places["destination_type"]) - {k.split(":")[0] for k in media.categories}
    )
    unknown = sorted({k.split(":")[0] for k in media.categories} - set(cfg.destination_types))
    log.info(
        "places: %d places to ask about (%d without a name), %d known from earlier snapshots",
        todo,
        int((unnamed & ~places["destination_id"].isin(known)).sum()),
        len(known),
    )
    if unchecked:
        log.warning(
            "places: no category words for %s: matched by name and distance only", unchecked
        )
    if unknown:
        log.warning("places: category words for types the config does not have: %s", unknown)
    try:
        for row in places.itertuples():
            destination_id = row.destination_id
            if destination_id in known:
                skipped += 1
                continue
            # progress and a write every 25 places asked, matched or not (a crash loses little)
            if rows and len(rows) % 25 == 0 and len(rows) != logged:
                logged = len(rows)
                log.info("places: %d / %d places, %d matched", len(rows), todo, matched)
                write(out_dir, rows, photos)
            query = query_of(cfg, row, streets.get(row.Index))
            candidates = []
            failed = False
            try:
                if query is not None:
                    candidates = own.search(query, photo_limit=media.photos_per_destination)
            except Blocked:
                raise
            except Exception as exc:  # noqa: BLE001 - one place may fail without stopping
                log.warning("places: %s failed: %s", destination_id, exc)
                failed = True
            failures = failures + 1 if failed else 0
            if failures > media.max_consecutive_failures and pauses < media.max_pauses:
                pauses += 1
                write(out_dir, rows, photos)
                log.warning(
                    "places: %d searches in a row failed; waiting %.0f s (pause %d of %d)",
                    failures,
                    media.failure_pause_s,
                    pauses,
                    media.max_pauses,
                )
                sleep(media.failure_pause_s)
                failures = 0
            elif failures > media.max_consecutive_failures:
                raise ExternalError(
                    f"places: {failures} searches in a row failed; stopped so as not to keep "
                    "asking Google (run again later: the crawl continues where it stopped)"
                )
            distance, place, status = choose(row, candidates, media)
            if failed:
                status = "failed"  # asked again by the next run
            elif query is None:
                status = "no_query"  # no name and no street nearby: nothing to search for
            now = datetime.now(UTC).isoformat()
            if place is None:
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
                        "status": status,
                        "categories": None,
                        "business_status": None,
                        "query": query,
                        "fetched_at": now,
                    }
                )
                continue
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
                    "categories": "; ".join(place.categories) or None,
                    "business_status": place.business_status,
                    "query": query,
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
    ap.add_argument(
        "--since",
        help="only snapshots from this id on count as asked (go on with a refresh that stopped)",
    )
    args = ap.parse_args(argv)
    cfg = load_config(Path(args.config))
    try:
        run(cfg, max_destinations=args.max, refresh=args.refresh, since=args.since)
    except (ExternalError, StageValidationError) as exc:
        log.error("%s", exc)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
