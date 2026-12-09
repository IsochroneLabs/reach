"""Reference data, address search, fit and cell detail (data contract v1.1.0, S1.10).

Shapes match `web/src/api/types.ts`. POST bodies are never logged (AGENTS.md rule 9); the fit
cache keys only on the run and the profile (the weight vector).
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from reach_api import db as q
from reach_api.deps import Deps, deps, place_rate_limited, rate_limited
from reach_api.fit import ProfileError, cell_summary, fit_response
from reach_api.model import MODES, Model
from reach_api.otp import OtpError
from reach_api.place import place_detail
from reach_api.pois import Q_MEDIA_EXIST, decorate, places
from reach_api.valhalla import NoRouteError, ValhallaError, costing_options

router = APIRouter(prefix="/api")
D = Annotated[Deps, Depends(deps)]


class _Body(BaseModel):
    # Infinity and NaN are no valid input anywhere (review N10: NaN shares broke the JSON answer).
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


def _unique(values: list[Any]) -> list[Any]:
    """Duplicates add no information but multiply the work (security review H1)."""
    return list(dict.fromkeys(values))


class Preference(_Body):
    importance: int = Field(ge=0, le=3)
    fine_time_min: float | None = Field(default=None, gt=0, le=180)


class Labels(_Body):
    """Favourite supermarkets (F2.5); the only label kind in the profile. Each one must name a
    published label (fit.validate), so the list is bounded by the run after deduplication."""

    grocery: list[Annotated[str, Field(max_length=100)]] | None = None

    @field_validator("grocery")
    @classmethod
    def _dedupe(cls, value: list[str] | None) -> list[str] | None:
        return None if value is None else _unique(value)


class FitRequest(_Body):
    programme: str | None = Field(default=None, max_length=100)
    # Days per week at each campus site.
    campus_days: dict[str, Annotated[float, Field(ge=0, le=7)]] | None = None
    modes: list[Literal["walk", "bike", "transit", "bike_transit"]] = Field(min_length=1)
    # Every key must be a published type or category (fit.validate, before any work is done).
    destinations: dict[str, Preference]
    labels: Labels | None = None
    area_level: Literal["district", "teilort"] | None = None

    @field_validator("modes")
    @classmethod
    def _dedupe_modes(cls, value: list[str]) -> list[str]:
        return _unique(value)

    def profile(self) -> dict[str, Any]:
        return self.model_dump(exclude_none=True)


def fit_key(run_id: str, profile: dict[str, Any]) -> str:
    """Cache key: run and a digest of the normalised profile, so its size never depends on the
    request (review M2)."""
    blob = json.dumps(profile, sort_keys=True, separators=(",", ":")).encode()
    return f"{run_id}:{hashlib.sha256(blob).hexdigest()}"


class SearchRequest(_Body):
    q: str = Field(max_length=200)


class PlaceRequest(_Body):
    """F4.5: a point in EPSG:4326 and the student profile; no cache (O25)."""

    point: tuple[float, float]
    profile: FitRequest

    @field_validator("point")
    @classmethod
    def _point(cls, value: tuple[float, float]) -> tuple[float, float]:
        lon, lat = value
        if not (-180 <= lon <= 180 and -90 <= lat <= 90):
            raise ValueError("point must be [lon, lat] in EPSG:4326")
        return value


def _lonlat(value: tuple[float, float], name: str) -> tuple[float, float]:
    lon, lat = value
    if not (-180 <= lon <= 180 and -90 <= lat <= 90):
        raise ValueError(f"{name} must be [lon, lat] in EPSG:4326")
    return value


class RouteRequest(_Body):
    """F4.5: one walk or bike route from a point to a published destination, or (N49) to a point
    the student chose (an own destination: an address, kept only in the browser)."""

    origin: tuple[float, float]
    destination_id: str | None = Field(default=None, max_length=100)
    destination: tuple[float, float] | None = None
    mode: Literal["walk", "bike"]

    @field_validator("origin")
    @classmethod
    def _origin(cls, value: tuple[float, float]) -> tuple[float, float]:
        return _lonlat(value, "origin")

    @field_validator("destination")
    @classmethod
    def _destination(cls, value: tuple[float, float] | None) -> tuple[float, float] | None:
        return None if value is None else _lonlat(value, "destination")

    @model_validator(mode="after")
    def _one_target(self) -> RouteRequest:
        if (self.destination_id is None) == (self.destination is None):
            raise ValueError("give either destination_id or destination")
        return self


async def _model(d: Deps) -> Model:
    return await d.models.get()


def _label(row: dict) -> dict[str, str]:
    return {"en": row["label_en"], "de": row["label_de"]}


@router.get("/meta")
async def meta(d: D) -> dict[str, Any]:
    m = await _model(d)
    sources = await d.db.fetch(q.Q_SOURCES, [m.run_id])
    windows = await d.db.fetch(q.Q_WINDOWS)
    b = (await d.db.fetch(q.Q_BOUNDS))[0]
    return {
        "run_id": m.run_id,
        "sources": [
            {"source": s["source"], "date": str(s["date"])}
            | ({"valid_to": str(s["gtfs_valid_to"])} if s["source"] == "gtfs" else {})
            for s in sources
            if s["source"] in ("osm", "gtfs", "zensus")
        ],
        "trip_windows": [
            {
                "trip_window": w["trip_window"],
                "weekday": w["weekday"],
                "time": w["time"],
                "kind": w["kind"],
                "direction": w["direction"],
                "reference_date": str(w["reference_date"]),
            }
            for w in windows
        ],
        "bounds": [[b["w"], b["s"]], [b["e"], b["n"]]],
        "modes": m.modes,
    }


@router.get("/destination-types")
async def destination_types(d: D) -> list[dict[str, Any]]:
    m = await _model(d)
    out = []
    for dtype, row in m.types.iterrows():
        item = {
            "destination_type": dtype,
            "label": {"en": row["label_en"], "de": row["label_de"]},
            "trip_window": row["trip_window"],
            "fine_time_min": float(row["fine_time_min"]),
        }
        labs = m.labels[m.labels["destination_type"] == dtype] if len(m.labels) else m.labels
        if len(labs):
            item["labels"] = [
                {
                    "label": r["label"],
                    "kind": r["label_kind"] if r["label_kind"] != "religion" else "group",
                    "name": m.label_names.get(
                        f"{dtype}:{r['label']}",
                        {"en": r["label"].replace("_", " ").title()}
                        | {"de": r["label"].replace("_", " ").title()},
                    ),
                    "destinations": int(r["destinations"]),
                }
                for r in labs.to_dict("records")
            ]
        out.append(item)
    return out


@router.get("/label-destinations")
async def label_destinations(d: D) -> list[dict[str, Any]]:
    rows = await d.db.fetch(q.Q_LABEL_DESTINATIONS)
    merged: dict[tuple, dict] = {}
    for r in rows:
        # one entry per place: brand and group rows of the same supermarket share a point
        key = (r["destination_type"], round(r["lon"], 6), round(r["lat"], 6))
        item = merged.setdefault(
            key,
            {
                "destination_id": r["destination_id"],
                "destination_type": r["destination_type"],
                "labels": [],
                "name": r["name"] or None,
                "point": [round(r["lon"], 6), round(r["lat"], 6)],
            },
        )
        item["labels"].append(r["label"])
    return list(merged.values())


@router.get("/places")
async def all_places(d: D) -> list[dict[str, Any]]:
    """Every place of every type except the campus, with OSM and crawled details (notes N42).

    The same list for everyone: the app picks the places of the student's types in the browser,
    so the profile never reaches the server.
    """
    return await places(d.db, with_media=d.config.place_media.enabled)


@router.get("/campus-sites")
async def campus_sites(d: D) -> list[dict[str, Any]]:
    m = await _model(d)
    rows = await d.db.fetch(q.Q_SITES)
    progs = m.programmes
    return [
        {
            "site_id": r["site_id"],
            "name": r["name"],
            "address": r["address"],
            "area": r["area"],
            "programmes": sorted(p for p, sites in progs["sites"].items() if r["site_id"] in sites),
            "point": [round(r["lon"], 6), round(r["lat"], 6)],
            "default_share": float(r["default_share"]),
        }
        for r in rows
    ]


@router.get("/programmes")
async def programmes(d: D) -> list[dict[str, Any]]:
    m = await _model(d)
    return [
        {
            "programme": p,
            "label": _label(row),
            "degree": row["degree"],
            "basis": row["basis"],
            "sites": list(row["sites"]),
        }
        | ({"shares": list(row["shares"])} if _has(row.get("shares")) else {})
        for p, row in m.programmes.sort_index().iterrows()
    ]


def _has(value: Any) -> bool:
    return isinstance(value, (list, tuple)) and len(value) > 0


def persona_profile(raw: dict[str, Any]) -> dict[str, Any]:
    dests = {
        k: ({"importance": v} if isinstance(v, int) else dict(v))
        for k, v in (raw.get("destinations") or {}).items()
    }
    prof: dict[str, Any] = {"modes": raw.get("modes", ["walk"]), "destinations": dests}
    for key in ("programme", "campus_days", "labels"):
        if raw.get(key):
            prof[key] = raw[key]
    return prof


@router.get("/personas")
async def personas(d: D) -> list[dict[str, Any]]:
    return [
        {"persona": k, "label": v.get("label", {"en": k, "de": k}), "profile": persona_profile(v)}
        for k, v in d.personas.items()
    ]


def _words(text: str) -> list[str]:
    t = text.lower()
    t = t.replace("straße", "str").replace("strasse", "str").replace("str.", "str")
    words = [w for w in re.split(r"[^a-z0-9äöüß]+", t) if w]
    return [f"%{w.replace('%', '').replace('_', '')}%" for w in words]


@router.post("/addresses/search", dependencies=[Depends(rate_limited)])
async def search(body: SearchRequest, d: D) -> list[dict[str, Any]]:
    cfg = d.config.api.address_search
    words = _words(body.q)
    if len(body.q.strip()) < cfg.min_chars or not words:
        raise HTTPException(422, f"q: at least {cfg.min_chars} characters")
    rows = await d.db.fetch(q.Q_SEARCH, [words, cfg.limit])
    return [
        {
            "label": r["label"],
            "cell_id": r["cell_id"],
            "point": [round(r["lon"], 6), round(r["lat"], 6)],
        }
        for r in rows
    ]


@router.post("/fit", dependencies=[Depends(rate_limited)])
async def fit(body: FitRequest, d: D) -> Any:
    m = await _model(d)
    profile = body.profile()
    key = fit_key(m.run_id, profile)
    cached = d.fit_cache.get(key)
    if cached is not None:
        return json.loads(cached)
    f = d.config.api.fit
    try:
        # vectorised over all cells: off the event loop, so other requests keep being served
        out = await run_in_threadpool(fit_response, m, profile, f.a, f.p)
    except ProfileError as exc:
        raise HTTPException(422, str(exc)) from exc
    d.fit_cache.put(key, json.dumps(out))
    return out


def _min(s: Any) -> int | None:
    return None if s is None else int(round(s / 60))


@router.post("/cell/{cell_id}", dependencies=[Depends(rate_limited)])
async def cell(cell_id: str, body: FitRequest, d: D) -> dict[str, Any]:
    m = await _model(d)
    if cell_id not in m.cell_index:
        raise HTTPException(404, f"cell {cell_id} not found")
    f = d.config.api.fit
    try:
        summary = await run_in_threadpool(cell_summary, m, body.profile(), cell_id, f.a, f.p)
    except ProfileError as exc:
        raise HTTPException(422, str(exc)) from exc
    wanted = {dest: key for key, ids in summary["targets"].items() for dest in ids}
    rows = await d.db.fetch(q.Q_CELL_TRIPS, [cell_id, list(wanted)])
    modes = set(body.modes) | {"walk", "bike", "transit"}
    trips = []
    for r in rows:
        if r["mode"] not in modes:
            continue
        key = wanted[r["destination_id"]]
        trip = {
            "destination_type": key,
            "destination_id": r["destination_id"],
            "name": m.names.get(r["destination_id"]) or None,
            "mode": r["mode"],
            "trip_window": r["trip_window"],
            "minutes": _min(r["time_s"]),
        }
        if r["mode"] in ("transit", "bike_transit"):
            walk_only = bool(r["walk_only"]) or r["first_stop"] is None
            trip["legs"] = {
                "access_min": 0 if walk_only else _min(r["access_s"]),
                "wait_min": 0 if walk_only else _min(r["wait_s"]),
                "in_vehicle_min": 0 if walk_only else _min(r["in_vehicle_s"]),
                "egress_min": 0 if walk_only else _min(r["egress_s"]),
                "transfers": 0 if walk_only else int(r["transfers"] or 0),
                "first_stop": None if walk_only else r["first_stop"],
                "first_route": None if walk_only else r["first_route"],
                "walk_only": walk_only,
                "last_departure": (
                    r["departure"] if r["trip_window"] == "night_return" and not walk_only else None
                ),
            }
        trips.append(trip)
    order = {k: i for i, k in enumerate(summary["targets"])}
    trips.sort(
        key=lambda t: (
            order.get(t["destination_type"], 99),
            t["destination_id"],
            MODES.index(t["mode"]),
        )
    )
    await decorate(d.db, m, body.profile(), trips, with_media=d.config.place_media.enabled)
    ci = m.cell_index[cell_id]
    district = m.district[ci]
    return {
        "cell_id": cell_id,
        "district": m.district_names.get(district) if district else None,
        "point": [round(float(m.point[ci, 0]), 6), round(float(m.point[ci, 1]), 6)],
        "populated": bool(m.populated[ci]),
        "trips": trips,
        "fit": summary["fit"],
        "reasons": summary["reasons"],
        "fit_parts": summary["fit_parts"],
    }


@router.post("/place", dependencies=[Depends(place_rate_limited)])
async def place(body: PlaceRequest, d: D) -> dict[str, Any]:
    """F4.5: exact times from one point (listing address or dropped pin), no cache. Gives up
    after `api.place.timeout_s` (review M1); the pending engine calls are cancelled."""
    model = await _model(d)
    f = d.config.api.fit
    try:
        return await asyncio.wait_for(
            place_detail(d, model, body.profile.profile(), body.point, f.a, f.p),
            timeout=d.config.api.place.timeout_s,
        )
    except TimeoutError as exc:
        raise HTTPException(504, "the live check took too long, try fewer destinations") from exc
    except ProfileError as exc:
        raise HTTPException(422, str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except NoRouteError as exc:
        raise HTTPException(422, str(exc)) from exc
    except (ValhallaError, OtpError) as exc:
        raise HTTPException(503, str(exc)) from exc


Q_PHOTO = """
SELECT content_type, bytes FROM current.place_photos
WHERE destination_id = %(id)s AND photo_index = %(index)s
"""


@router.get("/photos/{destination_id}/{photo_index}")
async def photo(destination_id: str, photo_index: int, d: D) -> Response:
    """One photo of a place (notes N40), from the run: the browser never asks the source.
    Off unless `place_media.enabled` (notes N43)."""
    if not d.config.place_media.enabled:
        raise HTTPException(404, "place photos are switched off (place_media.enabled)")
    exists = await d.db.fetch(Q_MEDIA_EXIST)
    if not (exists and exists[0]["ok"]):
        raise HTTPException(404, "this run has no place photos")
    rows = await d.db.fetch(Q_PHOTO, {"id": destination_id, "index": photo_index})
    if not rows:
        raise HTTPException(404, "photo not found")
    return Response(
        content=bytes(rows[0]["bytes"]),
        media_type=rows[0]["content_type"] or "image/jpeg",
        headers={"Cache-Control": "public, max-age=86400"},
    )


@router.post("/route", dependencies=[Depends(rate_limited)])
async def route(body: RouteRequest, d: D) -> dict[str, Any]:
    """Geometry of one walk or bike route (F4.5); transit has no geometry in the API yet."""
    if body.destination is not None:
        target = body.destination
    else:
        rows = await d.db.fetch(
            q.Q_DESTINATION_POINT, [body.destination_id, body.destination_id, body.destination_id]
        )
        if not rows:
            raise HTTPException(404, f"destination {body.destination_id} not found")
        target = (float(rows[0]["lon"]), float(rows[0]["lat"]))
    profile = d.config.routing_profiles[body.mode]
    try:
        feature = await d.valhalla.route(
            body.origin,
            target,
            profile.costing or "",
            costing_options(profile),
        )
    except NoRouteError as exc:
        raise HTTPException(422, str(exc)) from exc
    except ValhallaError as exc:
        raise HTTPException(503, str(exc)) from exc
    feature["properties"]["mode"] = body.mode
    return feature
