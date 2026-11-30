"""The place media of a snapshot for the run schema (notes N32).

`places/crawl.py` writes two parquet files per snapshot: the details of the places and the
photos as bytes. `publish` puts both into the run schema (`place_media`, `place_photos`), so
the app can show the photos and the rating of a destination (notes N29/N32).
"""

from __future__ import annotations

from pathlib import Path

import pandas as pd

from reach_pipeline.opening_hours import open_at

MEDIA_COLUMNS = [
    "destination_id",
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
    "open_in_window",
    "fetched_at",
]
PHOTO_COLUMNS = ["destination_id", "photo_index", "content_type", "source_url", "bytes"]


def newest_snapshot(root: Path) -> Path | None:
    """The directory of the newest snapshot, if there is one."""
    snaps = sorted(p for p in root.glob("*") if (p / "places.parquet").exists())
    return snaps[-1] if snaps else None


WEEKDAYS = (
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
)


def _windows(cfg) -> dict[str, tuple[int, int]]:
    """Destination type → (weekday 0 = Monday, minute of the day) of its trip window."""
    out = {}
    for dtype, t in cfg.destination_types.items():
        window = cfg.trip_windows[t.trip_window]
        hour, minute = (int(x) for x in window.time.split(":"))
        out[dtype] = (WEEKDAYS.index(window.weekday), hour * 60 + minute)
    return out


def read(snapshot: Path, cfg) -> tuple[pd.DataFrame, pd.DataFrame]:
    """The place media of a snapshot: the details (with `open_in_window`) and the photos.

    Only the places that were matched are published; the ones Google does not know stay out.
    """
    places = pd.read_parquet(snapshot / "places.parquet")
    photos = pd.read_parquet(snapshot / "photos.parquet")
    places = places[places["status"] == "matched"] if "status" in places.columns else places
    windows = _windows(cfg)
    dtype = places["destination_type"] if "destination_type" in places.columns else None
    open_in_window: list[bool | None] = []
    for i, hours in enumerate(places["opening_hours"]):
        window = windows.get(dtype.iloc[i]) if dtype is not None else None
        known = window is not None and isinstance(hours, str)
        open_in_window.append(open_at(hours, *window) if known else None)
    places = places.assign(open_in_window=pd.array(open_in_window, dtype="boolean"))
    media = places.reindex(columns=MEDIA_COLUMNS)
    photo_frame = photos.reindex(columns=PHOTO_COLUMNS) if len(photos) else photos
    return media, photo_frame
