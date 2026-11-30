"""Points of interest of a trip list: where each destination is, the campus share, the OSM
details (opening hours, website, wheelchair) and the place media of a third-party source
(rating, photos, opening hours) so the app can show and label the places it routes to
(notes N29/N32).

The OSM details come from `current.destination_details`, the media from `current.place_media`;
older runs without those tables give points only.
"""

from __future__ import annotations

from typing import Any
from urllib.parse import quote

from reach_api.db import Database
from reach_api.fit import campus_weights
from reach_api.model import CAMPUS, Model

Q_DETAILS_EXIST = "SELECT to_regclass('current.destination_details') IS NOT NULL AS ok"
Q_MEDIA_EXIST = "SELECT to_regclass('current.place_media') IS NOT NULL AS ok"
_POINTS = """
SELECT destination_id, geom FROM current.destinations WHERE destination_id = ANY(%(ids)s)
UNION ALL
SELECT destination_id, geom FROM current.destination_labels WHERE destination_id = ANY(%(ids)s)
"""
Q_POINTS = f"""
SELECT p.destination_id,
       ST_X(ST_Transform(p.geom, 4326)) AS lon, ST_Y(ST_Transform(p.geom, 4326)) AS lat
FROM ({_POINTS}) p
"""
Q_POINTS_DETAILS = f"""
SELECT p.destination_id,
       ST_X(ST_Transform(p.geom, 4326)) AS lon, ST_Y(ST_Transform(p.geom, 4326)) AS lat,
       dd.opening_hours, dd.website, dd.wheelchair, dd.open_in_window
FROM ({_POINTS}) p
LEFT JOIN current.destination_details dd USING (destination_id)
"""
DETAILS = ("opening_hours", "website", "wheelchair")
Q_PLACE_MEDIA = """
SELECT destination_id, rating, review_count, opening_hours, website, place_url,
       place_name, provider, media_open, photos
FROM current.place_media
WHERE destination_id = ANY(%(ids)s)
"""


def campus_shares(model: Model, profile: dict[str, Any]) -> dict[str, float]:
    """`campus_site:<id>` → share of the student's campus time (weights normalised to 1)."""
    weights = campus_weights(model, profile)
    total = sum(w for _, w in weights) or 1.0
    return {f"{CAMPUS}:{site}": w / total for site, w in weights if w > 0}


async def decorate(
    db: Database, model: Model, profile: dict[str, Any], trips: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Add `point`, campus `share`, OSM details and place media to each trip.

    The media wins over the OSM details where both say something: the source knows the rating
    and the photos, and its opening hours are the ones of the business, not of the building.
    """
    ids = sorted({t["destination_id"] for t in trips})
    if not ids:
        return trips
    exists = await db.fetch(Q_DETAILS_EXIST)
    with_details = bool(exists and exists[0]["ok"])
    rows = await db.fetch(Q_POINTS_DETAILS if with_details else Q_POINTS, {"ids": ids})
    info = {r["destination_id"]: r for r in rows}
    media = await _media(db, ids)
    shares = campus_shares(model, profile)
    for t in trips:
        r = info.get(t["destination_id"])
        if r is not None and r.get("lon") is not None:
            t["point"] = [round(float(r["lon"]), 6), round(float(r["lat"]), 6)]
            for key in DETAILS:
                if r.get(key):
                    t[key] = r[key]
            if r.get("open_in_window") is not None:
                t["open_in_window"] = bool(r["open_in_window"])
        m = media.get(t["destination_id"])
        if m is not None:
            _add_media(t, m)
        if t["destination_id"] in shares:
            t["share"] = round(shares[t["destination_id"]], 3)
    return trips


async def _media(db: Database, ids: list[str]) -> dict[str, dict[str, Any]]:
    """The place media of the destinations, if the run has it (notes N32)."""
    exists = await db.fetch(Q_MEDIA_EXIST)
    if not (exists and exists[0]["ok"]):
        return {}
    rows = await db.fetch(Q_PLACE_MEDIA, {"ids": ids})
    return {r["destination_id"]: r for r in rows}


def _add_media(trip: dict[str, Any], media: dict[str, Any]) -> None:
    """The media of a place on a trip: the rating, the photos and the opening hours."""
    if media.get("rating") is not None:
        trip["rating"] = round(float(media["rating"]), 1)
    if media.get("review_count") is not None:
        trip["review_count"] = int(media["review_count"])
    photos = int(media.get("photos") or 0)
    if photos:
        trip["photos"] = [
            f"/photos/{quote(trip['destination_id'], safe='')}/{index}" for index in range(photos)
        ]
    if media.get("place_url"):
        trip["place_url"] = media["place_url"]
    if media.get("provider"):
        trip["place_source"] = media["provider"]
    if media.get("opening_hours"):
        trip["opening_hours"] = media["opening_hours"]
        trip["opening_hours_source"] = media["provider"]
    if media.get("media_open") is not None:
        trip["open_in_window"] = bool(media["media_open"])
