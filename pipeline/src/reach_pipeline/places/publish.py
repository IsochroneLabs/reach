"""The crawled place details for the run schema (notes N40): `place_media` and `place_photos`.

`places/crawl.py` writes snapshots to `data/places/<snapshot>/` (a full crawl and its resumed
parts). `publish` takes every snapshot (newest wins per destination), keeps the matched places
of the run's destinations and labels, and loads them with the run. Without a snapshot the two
tables stay empty, so a run on a computer or server that never crawled has no Google data.
"""

from __future__ import annotations

import hashlib
from pathlib import Path

import pandas as pd

from reach_pipeline.opening_hours import open_at

MEDIA_COLUMNS = [
    "destination_id",
    "provider",
    "name",
    "address",
    "place_url",
    "rating",
    "review_count",
    "rating_counts",
    "opening_hours",
    "website",
    "match_distance_m",
    "categories",
    "business_status",
    "open_in_window",
    "fetched_at",
]
PHOTO_COLUMNS = ["destination_id", "photo_index", "content_type", "bytes"]


def snapshot_files(root: Path) -> list[Path]:
    """The snapshot files `read` takes, for the inputs of `publish`: a new crawl republishes."""
    return sorted([*root.glob("*/places.parquet"), *root.glob("*/photos.parquet")])


def _pg_array(counts: object) -> str | None:
    """Reviews per star as the text COPY takes for `integer[]`; None where the source has none."""
    if counts is None or isinstance(counts, float):
        return None
    return "{" + ",".join(str(int(c)) for c in counts) + "}"  # type: ignore[attr-defined]


def empty() -> tuple[pd.DataFrame, pd.DataFrame]:
    return pd.DataFrame(columns=MEDIA_COLUMNS), pd.DataFrame(columns=PHOTO_COLUMNS)


def read(
    root: Path,
    ids_types: pd.DataFrame,
    windows: dict[str, tuple[int, int]],
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Media and photos of the run's destinations from all snapshots under `root`.

    `ids_types` has `destination_id` and `destination_type` of the run (destinations and
    labels); `windows` maps a type to (weekday, minute) of its trip window for `open_in_window`.
    """
    snaps = sorted(p.parent for p in root.glob("*/places.parquet"))
    if not snaps:
        return empty()
    newest_first = list(reversed(snaps))
    places = pd.concat(
        [pd.read_parquet(s / "places.parquet").assign(_snap=s.name) for s in newest_first]
    )
    # a search that failed (no readable answer) says nothing about the place: an older answer stays
    places = places[places["status"].ne("failed")]
    places = places.drop_duplicates("destination_id")  # the newest answer per place
    places = places[places["status"].eq("matched")]
    types = ids_types.drop_duplicates("destination_id").set_index("destination_id")
    places = places[places["destination_id"].isin(types.index)].copy()
    run_type = places["destination_id"].map(types["destination_type"])
    places["open_in_window"] = pd.array(
        [
            open_at(hours, *windows[t]) if t in windows and isinstance(hours, str) else None
            for hours, t in zip(places["opening_hours"], run_type, strict=True)
        ],
        dtype="boolean",
    )
    media = places.reindex(columns=MEDIA_COLUMNS).reset_index(drop=True)
    # counts are whole numbers; missing ones made the column float (437.0) in the snapshot
    media["review_count"] = pd.to_numeric(media["review_count"]).round().astype("Int64")
    media["rating_counts"] = media["rating_counts"].map(_pg_array).astype(object)
    media["rating_counts"] = media["rating_counts"].where(media["rating_counts"].notna(), None)

    photos = []
    for s in newest_first:
        path = s / "photos.parquet"
        if path.exists():
            photos.append(pd.read_parquet(path).assign(_snap=s.name))
    if not photos:
        return media, pd.DataFrame(columns=PHOTO_COLUMNS)
    frame = pd.concat(photos)
    # only the photos of the snapshot that gave the published answer, nothing mixed
    answer = places.set_index("destination_id")["_snap"]
    frame = frame[frame["_snap"].eq(frame["destination_id"].map(answer))]
    frame = frame.drop_duplicates(["destination_id", "photo_index"])
    # snapshots before N52 hold the same photo twice; the API counts on indexes 0, 1, 2, …
    frame = frame.assign(_hash=[hashlib.sha256(b).hexdigest() for b in frame["bytes"]])
    frame = frame.sort_values(["destination_id", "photo_index"])
    frame = frame.drop_duplicates(["destination_id", "_hash"])
    frame["photo_index"] = frame.groupby("destination_id").cumcount()
    return media, frame.reindex(columns=PHOTO_COLUMNS).reset_index(drop=True)
