"""Points of interest of a trip list: where each destination is, the campus share, the OSM
details (opening hours, website, wheelchair) and the place details crawled from Google Maps
(photos, rating, number of reviews, address, opening hours) so the app can show and label the
places it routes to (notes N29, N40). Details come from `current.destination_details` and
`current.place_media`; runs without those tables give points only. The crawled details are
added only when `place_media.enabled` is on (notes N43). `places()` lists every place
of every type (not the campus) with the same details, for the map's place pins (notes N42).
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
# rating_counts through jsonb: NULL instead of an error on runs published before N52
Q_MEDIA = """
SELECT pm.destination_id, pm.name, pm.address, pm.place_url, pm.rating, pm.review_count,
       to_jsonb(pm) -> 'rating_counts' AS rating_counts,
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
    db: Database,
    model: Model,
    profile: dict[str, Any],
    trips: list[dict[str, Any]],
    with_media: bool = False,
) -> list[dict[str, Any]]:
    """Add `point`, campus `share` and OSM details to each trip (in place, also returned); the
    crawled place details only `with_media` (`place_media.enabled`, notes N43)."""
    ids = sorted({t["destination_id"] for t in trips})
    if not ids:
        return trips
    exists = await db.fetch(Q_DETAILS_EXIST)
    with_details = bool(exists and exists[0]["ok"])
    rows = await db.fetch(Q_POINTS_DETAILS if with_details else Q_POINTS, {"ids": ids})
    info = {r["destination_id"]: r for r in rows}
    media = await _media(db, ids) if with_media else {}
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
    if m.get("rating_counts"):
        trip["rating_counts"] = [int(c) for c in m["rating_counts"]]
    if m.get("photos"):
        dest = quote(trip["destination_id"], safe="")
        trip["photos"] = [f"/photos/{dest}/{i}" for i in range(int(m["photos"]))]
    for key in ("address", "place_url", "business_status"):
        if m.get(key):
            trip[key] = m[key]
    if m.get("name") and not trip.get("name"):
        trip["source_name"] = m["name"]  # the source's name of a place OSM has no name for
    if m.get("categories"):
        trip["category"] = str(m["categories"]).split("; ")[0]
    if m.get("website") and not trip.get("website"):
        trip["website"] = m["website"]
    if m.get("opening_hours") and not trip.get("opening_hours"):
        trip["opening_hours"] = m["opening_hours"]
        trip["opening_hours_source"] = "google_maps"
        if m.get("open_in_window") is not None:
            trip["open_in_window"] = bool(m["open_in_window"])


_PLACES = """
SELECT destination_id, destination_type, name, NULL::text AS label, geom, 0 AS src
FROM current.destinations WHERE destination_type <> %(campus)s
UNION ALL
SELECT destination_id, destination_type, name, label, geom, 1 AS src
FROM current.destination_labels WHERE offered
"""
_DETAILS_COLS = "dd.opening_hours, dd.website, dd.wheelchair, dd.open_in_window"
_MEDIA_COLS = """pm.name AS m_name, pm.address, pm.place_url, pm.rating, pm.review_count,
       to_jsonb(pm) -> 'rating_counts' AS rating_counts,
       pm.opening_hours AS m_opening_hours, pm.website AS m_website,
       pm.open_in_window AS m_open_in_window, pm.categories, pm.business_status,
       COALESCE(ph.photos, 0) AS photos"""
_MEDIA_JOIN = """LEFT JOIN current.place_media pm USING (destination_id)
LEFT JOIN (SELECT destination_id, count(*)::int AS photos FROM current.place_photos
           GROUP BY destination_id) ph USING (destination_id)"""


def places_query(with_details: bool, with_media: bool) -> str:
    """Every place with its point, OSM details and crawled details (where the run has them)."""
    cols = [
        "p.destination_id",
        "p.destination_type",
        "p.name",
        "p.label",
        "p.src",
        "ST_X(ST_Transform(p.geom, 4326)) AS lon",
        "ST_Y(ST_Transform(p.geom, 4326)) AS lat",
    ]
    joins = []
    if with_details:
        cols.append(_DETAILS_COLS)
        joins.append("LEFT JOIN current.destination_details dd USING (destination_id)")
    if with_media:
        cols.append(_MEDIA_COLS)
        joins.append(_MEDIA_JOIN)
    return f"SELECT {', '.join(cols)}\nFROM ({_PLACES}) p\n" + "\n".join(joins)


def merge_places(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """One entry per place: the brand, group and category rows of a place share its point.

    The entry takes the id of the row with crawled details (else the plain destination), so its
    photo URLs match; `labels` collects the labels of all its rows.
    """
    groups: dict[tuple, list[dict[str, Any]]] = {}
    for r in rows:
        if r.get("lon") is None:
            continue
        key = (r["destination_type"], round(float(r["lon"]), 6), round(float(r["lat"]), 6))
        groups.setdefault(key, []).append(r)
    out = []
    for (dtype, lon, lat), members in groups.items():
        base = min(
            members,
            key=lambda r: (
                r.get("rating") is None and not r.get("photos"),
                r["src"],
                r["destination_id"],
            ),
        )
        place: dict[str, Any] = {
            "destination_id": base["destination_id"],
            "destination_type": dtype,
            "name": next((r["name"] for r in [base, *members] if r.get("name")), None),
            "labels": sorted({r["label"] for r in members if r.get("label")}),
            "point": [lon, lat],
        }
        for key in DETAILS:
            value = next((r[key] for r in [base, *members] if r.get(key)), None)
            if value:
                place[key] = value
        if base.get("open_in_window") is not None:
            place["open_in_window"] = bool(base["open_in_window"])
        media = {
            "rating": base.get("rating"),
            "review_count": base.get("review_count"),
            "rating_counts": base.get("rating_counts"),
            "photos": base.get("photos"),
            "name": base.get("m_name"),
            "address": base.get("address"),
            "place_url": base.get("place_url"),
            "business_status": base.get("business_status"),
            "categories": base.get("categories"),
            "website": base.get("m_website"),
            "opening_hours": base.get("m_opening_hours"),
            "open_in_window": base.get("m_open_in_window"),
        }
        add_media(place, media)
        out.append(place)
    return sorted(out, key=lambda p: p["destination_id"])


async def places(db: Database, with_media: bool = False) -> list[dict[str, Any]]:
    """Every place of the run except the campus, with details (GET /api/places, notes N42); the
    crawled place details only `with_media` (`place_media.enabled`, notes N43)."""
    details = await db.fetch(Q_DETAILS_EXIST)
    media = await db.fetch(Q_MEDIA_EXIST) if with_media else []
    sql = places_query(bool(details and details[0]["ok"]), bool(media and media[0]["ok"]))
    return merge_places(await db.fetch(sql, {"campus": CAMPUS}))
