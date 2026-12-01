"""Points of interest of a trip list: where each destination is, the campus share, the OSM
details (opening hours, website, wheelchair) and the place details crawled from Google Maps
(photos, rating, number of reviews, address, opening hours) so the app can show and label the
places it routes to (notes N29, N40). Details come from `current.destination_details` and
`current.place_media`; runs without those tables give points only.
"""

from __future__ import annotations

from typing import Any
from urllib.parse import quote

from reach_api.db import Database
from reach_api.fit import campus_weights
from reach_api.model import CAMPUS, Model

Q_DETAILS_EXIST = "SELECT to_regclass('current.destination_details') IS NOT NULL AS ok"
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
Q_MEDIA_EXIST = "SELECT to_regclass('current.place_media') IS NOT NULL AS ok"
Q_MEDIA = """
SELECT pm.destination_id, pm.name, pm.address, pm.place_url, pm.rating, pm.review_count,
       pm.opening_hours, pm.website, pm.open_in_window, pm.categories, pm.business_status,
       (SELECT count(*)::int FROM current.place_photos pp
        WHERE pp.destination_id = pm.destination_id) AS photos
FROM current.place_media pm
WHERE pm.destination_id = ANY(%(ids)s)
"""


def campus_shares(model: Model, profile: dict[str, Any]) -> dict[str, float]:
    """`campus_site:<id>` → share of the student's campus time (weights normalised to 1)."""
    weights = campus_weights(model, profile)
    total = sum(w for _, w in weights) or 1.0
    return {f"{CAMPUS}:{site}": w / total for site, w in weights if w > 0}


async def decorate(
    db: Database, model: Model, profile: dict[str, Any], trips: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Add `point`, campus `share` and OSM details to each trip (in place, also returned)."""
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
        if t["destination_id"] in media:
            add_media(t, media[t["destination_id"]])
        if t["destination_id"] in shares:
            t["share"] = round(shares[t["destination_id"]], 3)
    return trips


async def _media(db: Database, ids: list[str]) -> dict[str, dict[str, Any]]:
    """The crawled place details of the destinations, if the run has them (notes N40)."""
    exists = await db.fetch(Q_MEDIA_EXIST)
    if not (exists and exists[0]["ok"]):
        return {}
    return {r["destination_id"]: r for r in await db.fetch(Q_MEDIA, {"ids": ids})}


def add_media(trip: dict[str, Any], m: dict[str, Any]) -> None:
    """Photos, rating, reviews, address and the credit link of a place on a trip (in place).

    OSM opening hours stay when OSM has them (they describe the place we route to); the source's
    hours fill the gap, with their own `open_in_window`.
    """
    if m.get("rating") is not None:
        trip["rating"] = round(float(m["rating"]), 1)
    if m.get("review_count") is not None:
        trip["review_count"] = int(m["review_count"])
    if m.get("photos"):
        dest = quote(trip["destination_id"], safe="")
        trip["photos"] = [f"/photos/{dest}/{i}" for i in range(int(m["photos"]))]
    for key in ("address", "place_url", "business_status"):
        if m.get(key):
            trip[key] = m[key]
    if m.get("categories"):
        trip["category"] = str(m["categories"]).split("; ")[0]
    if m.get("website") and not trip.get("website"):
        trip["website"] = m["website"]
    if m.get("opening_hours") and not trip.get("opening_hours"):
        trip["opening_hours"] = m["opening_hours"]
        trip["opening_hours_source"] = "google_maps"
        if m.get("open_in_window") is not None:
            trip["open_in_window"] = bool(m["open_in_window"])
