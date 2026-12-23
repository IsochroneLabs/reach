"""Typed configuration: pydantic models for config/config.yaml and `load_config`."""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Iterable
from datetime import date
from pathlib import Path
from typing import Any, Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from reach_pipeline.errors import ConfigError


class _Model(BaseModel):
    # Unknown keys are typos, not extensions.
    model_config = ConfigDict(extra="forbid", frozen=True)


class AdminBoundary(_Model):
    admin_level: int
    ags: str = Field(min_length=1)


class StudyArea(_Model):
    city_name: str = Field(min_length=1)
    admin_boundary: AdminBoundary
    routing_buffer_m: float = Field(gt=0)
    clip_bbox: tuple[float, float, float, float] | None = None

    @field_validator("clip_bbox")
    @classmethod
    def _bbox_ordered(cls, v: tuple[float, float, float, float] | None):
        if v is not None and not (v[0] < v[2] and v[1] < v[3]):
            raise ValueError("clip_bbox must be [min_lon, min_lat, max_lon, max_lat]")
        return v


class Districts(_Model):
    admin_levels: list[int] = Field(min_length=1)
    coverage_tolerance_pct: float = Field(ge=0)

    @field_validator("admin_levels")
    @classmethod
    def _unique_levels(cls, v: list[int]):
        if len(set(v)) != len(v):
            raise ValueError(f"admin_levels must be unique, got {v}")
        return v


class RoutingProfile(_Model):
    """One routing profile (arch. §6.1): Valhalla for walk and bike, OpenTripPlanner for transit
    and bike + transit (O17)."""

    engine: Literal["valhalla", "otp"]
    # Valhalla only.
    costing: Literal["pedestrian", "bicycle"] | None = None
    speed_kmh: float = Field(gt=0)
    costing_options: dict[str, Any] = Field(default_factory=dict)
    # OTP only: how the first stop is reached (WALK, or BICYCLE_PARKING for bike + transit).
    access: Literal["WALK", "BICYCLE_PARKING"] | None = None

    @model_validator(mode="after")
    def _engine_fields(self):
        if self.engine == "valhalla" and (self.costing is None or self.access is not None):
            raise ValueError("valhalla profiles need a costing and take no access mode")
        if self.engine == "otp" and (self.access is None or self.costing is not None):
            raise ValueError("otp profiles need an access mode and take no costing")
        return self

    @field_validator("costing_options")
    @classmethod
    def _no_speed_option(cls, v: dict[str, Any]):
        # Speed has one source of truth: speed_kmh.
        clash = {"walking_speed", "cycling_speed"} & v.keys()
        if clash:
            raise ValueError(f"set the speed via speed_kmh, not {sorted(clash)}")
        return v


Weekday = Literal["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]


class TripWindow(_Model):
    """Weekday, local time, depart at / arrive by, and direction (meth. §5)."""

    weekday: Weekday
    time: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    mode: Literal["depart_at", "arrive_by"]
    direction: Literal["to", "back"]


class DateRange(_Model):
    model_config = ConfigDict(extra="forbid", frozen=True, populate_by_name=True)

    start: date = Field(alias="from")
    end: date = Field(alias="to")

    @model_validator(mode="after")
    def _ordered(self):
        if self.end < self.start:
            raise ValueError(f"date range {self.start} to {self.end}: 'to' before 'from'")
        return self

    def __contains__(self, day: date) -> bool:
        return self.start <= day <= self.end


class Calendar(_Model):
    """Holidays used to pick the reference date of each trip window (meth. §5)."""

    covered: DateRange
    public_holidays: list[date]
    school_holidays: list[DateRange]

    @model_validator(mode="after")
    def _inside_covered(self):
        outside = [str(d) for d in self.public_holidays if d not in self.covered]
        outside += [
            f"{r.start}..{r.end}"
            for r in self.school_holidays
            if r.start not in self.covered or r.end not in self.covered
        ]
        if outside:
            raise ValueError(f"holidays outside the covered range: {outside}")
        return self

    def is_holiday(self, day: date) -> bool:
        return day in self.public_holidays or any(day in r for r in self.school_holidays)


class Label(_Model):
    en: str = Field(min_length=1)
    de: str = Field(min_length=1)


def _check_tag_pairs(v: list[dict[str, str]]) -> list[dict[str, str]]:
    for tag in v:
        if len(tag) != 1 or not all(k and val for k, val in tag.items()):
            raise ValueError(f"each tag must be one non-empty key: value pair, got {tag}")
    return v


class DestinationType(_Model):
    """One destination type (meth. §3, docs/osm_tagging.md)."""

    label: Label
    # "osm": features matching `tags`; "campus": sites from config/campus.yaml; "labels": a
    # container whose destinations are the categories of destination_labels (sport, hobby).
    source: Literal["osm", "campus", "labels"] = "osm"
    tags: list[dict[str, str]] = Field(default_factory=list)
    # Conditions on the matched features, each one `key: value`; `;`-separated OSM values match
    # if any part matches. `require`: at least one must hold (empty = no restriction);
    # `exclude`: a feature matching any of them is dropped.
    require: list[dict[str, str]] = Field(default_factory=list)
    exclude: list[dict[str, str]] = Field(default_factory=list)
    location: Literal["point", "access_points"] | None = None
    # Nearest destinations stored per cell; null = all (labels containers: unused, leave out).
    nearest_k: int | None = Field(default=None, ge=1)
    trip_window: str
    fine_time_min: float = Field(gt=0)

    @field_validator("tags", "require", "exclude")
    @classmethod
    def _one_pair_per_tag(cls, v: list[dict[str, str]]):
        return _check_tag_pairs(v)

    @model_validator(mode="after")
    def _source_fields(self):
        if self.source == "osm" and (not self.tags or self.location is None):
            raise ValueError("source osm needs tags and a location")
        if self.source != "osm" and (self.tags or self.location is not None):
            raise ValueError(f"source {self.source} takes no tags or location")
        if self.source == "labels" and self.nearest_k is not None:
            raise ValueError("source labels takes no nearest_k")
        return self


class Brand(_Model):
    """A supermarket brand (meth. §3.1): matched by brand:wikidata, then by brand/name substring."""

    label: str = Field(min_length=1)
    wikidata: list[str] = Field(default_factory=list)
    names: list[str] = Field(default_factory=list)


class LabelGroup(_Model):
    """A supermarket group: matches by tag, by brand key or by a regex on the name."""

    label: Label
    tags: list[dict[str, str]] = Field(default_factory=list)
    brands: list[str] = Field(default_factory=list)
    name_patterns: list[str] = Field(default_factory=list)

    @field_validator("tags")
    @classmethod
    def _one_pair_per_tag(cls, v: list[dict[str, str]]):
        return _check_tag_pairs(v)

    @field_validator("name_patterns")
    @classmethod
    def _valid_regex(cls, v: list[str]):
        for pattern in v:
            try:
                re.compile(pattern)
            except re.error as exc:
                raise ValueError(f"invalid name pattern {pattern!r}: {exc}") from exc
        return v


class GroceryLabels(_Model):
    brand_min_stores: int = Field(ge=1)
    brands: dict[str, Brand] = Field(min_length=1)
    groups: dict[str, LabelGroup] = Field(min_length=1)
    fallback: str

    @model_validator(mode="after")
    def _references(self):
        unknown = sorted(
            f"{g}: {b}"
            for g, grp in self.groups.items()
            for b in grp.brands
            if b not in self.brands
        )
        if unknown:
            raise ValueError(f"groups name unknown brands {unknown}")
        fallback = self.groups.get(self.fallback)
        if fallback is None:
            raise ValueError(f"fallback group {self.fallback!r} is not a group")
        if fallback.tags or fallback.brands or fallback.name_patterns:
            raise ValueError(f"fallback group {self.fallback!r} must have no rules")
        return self


class Category(_Model):
    """A sport or hobby category: sport=* values, leisure values and/or tags."""

    label: Label
    sport: list[str] = Field(default_factory=list)
    leisure: list[str] = Field(default_factory=list)
    tags: list[dict[str, str]] = Field(default_factory=list)

    @field_validator("tags")
    @classmethod
    def _one_pair_per_tag(cls, v: list[dict[str, str]]):
        return _check_tag_pairs(v)

    @model_validator(mode="after")
    def _has_rule(self):
        if not (self.sport or self.leisure or self.tags):
            raise ValueError("a category needs sport values, leisure values or tags")
        return self


def _unique_values(categories: dict[str, Category], attr: str) -> None:
    owner: dict[str, str] = {}
    for name, cat in categories.items():
        for value in getattr(cat, attr):
            if value in owner:
                raise ValueError(f"{attr} value {value!r} in both {owner[value]} and {name}")
            owner[value] = name


class SportLabels(_Model):
    leisure: list[str] = Field(min_length=1)
    swimming_pool_access: list[str] = Field(default_factory=list)
    ignore_values: list[str] = Field(default_factory=list)
    categories: dict[str, Category] = Field(min_length=1)

    @model_validator(mode="after")
    def _consistent(self):
        _unique_values(self.categories, "sport")
        _unique_values(self.categories, "leisure")
        stray = sorted(
            v for c in self.categories.values() for v in c.leisure if v not in self.leisure
        )
        if stray:
            raise ValueError(f"category leisure values missing from sport.leisure: {stray}")
        return self


class HobbyLabels(_Model):
    categories: dict[str, Category] = Field(min_length=1)


class DestinationLabels(_Model):
    """Brands, groups and categories below destination types (meth. §3.1, arch. O22)."""

    min_destinations: int = Field(ge=1)
    nearest_k_label: int = Field(default=2, ge=1)
    cluster_radius_m: float = Field(gt=0)
    exclude_access: list[str] = Field(default_factory=list)
    grocery: GroceryLabels
    sport: SportLabels
    hobby: HobbyLabels
    religion_key: str = Field(min_length=1)

    @model_validator(mode="after")
    def _snake_case_keys(self):
        keys = [
            *self.grocery.brands,
            *self.grocery.groups,
            *self.sport.categories,
            *self.hobby.categories,
        ]
        bad = sorted(k for k in keys if not _ID_RE.match(k))
        if bad:
            raise ValueError(f"label ids must be lower snake_case, got {bad}")
        return self


class AccessPoints(_Model):
    spacing_m: float = Field(gt=0)
    max_points: int = Field(ge=1)
    walkable_highways: list[str] = Field(min_length=1)
    # Tolerance (m) of the park outline kept for display only (never used for routing).
    outline_simplify_m: float = Field(default=2.0, gt=0)


class AddressCells(_Model):
    """Which addressed OSM objects create address cells (arch. O13, A1)."""

    exclude_keys: list[str] = Field(default_factory=list)
    non_residential_buildings: list[str] = Field(default_factory=list)


class Source(_Model):
    url: str = Field(pattern=r"^https://")
    md5_url: str | None = Field(default=None, pattern=r"^https://")
    licence: str = Field(min_length=1)
    # Zip archives: members unpacked next to the archive (DuckDB does not read inside zips).
    members: list[str] = Field(default_factory=list)


class Sources(_Model):
    osm: Source
    gtfs: Source
    zensus: Source
    # Optional (second cut, meth. §8).
    zensus_rent: Source | None = None


class Download(_Model):
    retries: int = Field(ge=0)
    backoff_s: float = Field(ge=0)
    timeout_s: float = Field(gt=0)


LonLat = tuple[float, float]


class TilesVerify(_Model):
    route: tuple[LonLat, LonLat]
    costing: Literal["pedestrian", "bicycle"]
    max_detour_factor: float = Field(ge=1.0)


class Tiles(_Model):
    elevation: bool
    verify: TilesVerify


class Valhalla(_Model):
    # null = only $VALHALLA_URL (.env); no fallback to a guessed local port (notes N5).
    url: str | None = Field(default=None, pattern=r"^https?://")
    concurrency: int = Field(ge=1)
    timeout_s: float = Field(gt=0)
    retries: int = Field(ge=0)
    backoff_s: float = Field(ge=0)
    max_matrix_pairs: int = Field(ge=1)


class OtpVerify(_Model):
    """Transit trip `transit verify` must find in the served graph."""

    route: list[tuple[float, float]] = Field(min_length=2, max_length=2)
    trip_window: str
    max_minutes: float = Field(gt=0)


class Alma(_Model):
    """Public Alma timetable (F3.2, notes N23a): one reference teaching week, polite crawl."""

    base_url: str = Field(pattern=r"^https://")
    day_view_path: str = Field(min_length=1)
    user_agent: str = Field(min_length=1)
    semester: str = Field(min_length=1)  # as Alma writes it, e.g. "Wintersemester 2026/27"
    reference_week: date  # a Monday of the lecture period
    weekdays: int = Field(default=5, ge=1, le=7)
    rows_per_page: int = Field(gt=0)
    rate_limit_s: float = Field(ge=5)
    timeout_s: float = Field(gt=0)
    retries: int = Field(ge=0)
    backoff_s: float = Field(ge=0)
    course_detail_path: str = Field(default="", pattern=r"^(/.*\{unit_id\}.*)?$")
    course_rate_limit_s: float = Field(default=3, ge=2)  # course pages, Juju 27 Nov 2026

    @property
    def semester_key(self) -> str:
        return re.sub(r"[^a-z0-9]+", "_", self.semester.lower()).strip("_")

    @field_validator("reference_week")
    @classmethod
    def _monday(cls, v: date) -> date:
        if v.weekday() != 0:
            raise ValueError("reference_week must be a Monday")
        return v


class UniBuildings(_Model):
    """Official address list of the university buildings (notes N30): building name, institutes,
    address and map sheet, fetched once per semester to map Alma buildings to campus sites."""

    list_url: str = Field(pattern=r"^https://")
    user_agent: str = Field(min_length=1)
    rate_limit_s: float = Field(ge=2)
    timeout_s: float = Field(gt=0)
    retries: int = Field(ge=0)
    backoff_s: float = Field(ge=0)


class Otp(_Model):
    """OpenTripPlanner (O17): URL from $OTP_URL; queried per pair with bounded concurrency."""

    url: str | None = Field(default=None, pattern=r"^https?://")
    concurrency: int = Field(ge=1)
    timeout_s: float = Field(gt=0)
    retries: int = Field(ge=0)
    backoff_s: float = Field(ge=0)
    # Itineraries OTP returns per query; the best one is kept (meth. §4, M6).
    itineraries: int = Field(ge=1)
    # Graph build: Java heap and the extra days of service around the reference dates.
    build_heap: str = Field(pattern=r"^\d+[mg]$")
    serve_heap: str = Field(pattern=r"^\d+[mg]$")
    verify: OtpVerify


class TravelTimes(_Model):
    """Travel-time stage (S1.8, arch. §6.3)."""

    block_size_m: float = Field(gt=0)
    search_radius_m: float = Field(gt=0)
    transit_candidate_factor: int = Field(default=2, ge=1)
    transit_candidate_factor_label: int = Field(default=1, ge=1)
    modes: list[str] = Field(default_factory=lambda: ["walk", "bike", "transit"], min_length=1)
    otp_batch: int = Field(default=5000, ge=1)
    reliability_window_min: int = Field(default=60, ge=1, le=240)


class ShareLimits(_Model):
    """A share (0..1) that warns below `warn_below` and fails below `fail_below`."""

    warn_below: float = Field(ge=0, le=1)
    fail_below: float = Field(ge=0, le=1)

    @model_validator(mode="after")
    def _fail_not_above_warn(self):
        if self.fail_below > self.warn_below:
            raise ValueError("fail_below must be <= warn_below")
        return self


class ResultLimits(_Model):
    unreachable_warn_above: float = Field(ge=0, le=1)
    unreachable_fail_above: float = Field(ge=0, le=1)
    max_transit_kmh: float = Field(gt=0)


class Validation(_Model):
    population_tolerance_pct: float = Field(ge=0)
    official_population: int | None = Field(default=None, gt=0)
    min_scored_share: float = Field(ge=0, le=1)
    min_destinations_per_type: int = Field(ge=0)
    bike_not_slower_than_walk: ShareLimits
    results: ResultLimits


class Database(_Model):
    # Folder with roles.sql, migrations/ and run_schema.sql (relative to the working directory).
    sql_dir: Path
    connect_retries: int = Field(ge=0)
    backoff_s: float = Field(ge=0)


class Cleanup(_Model):
    keep_published_runs: int = Field(ge=1)


class Listings(_Model):
    """Daily listings job (arch. O24, notes N20); `enabled` switches the crawl on or off."""

    enabled: bool
    source: Literal["wg_gesucht"]
    base_url: str = Field(pattern=r"^https://")
    search_paths: dict[Literal["wg_room", "studio", "flat"], str] = Field(min_length=1)
    # None = every page the pagination links to (Juju 30 Nov 2026: all ads, the app filters)
    max_search_pages: int | None = Field(default=None, ge=1)
    request_interval_s: float = Field(ge=10)
    # On a block or captcha page: wait block_pause_s and try again, at most block_retries times;
    # then a partial snapshot is written and the next run continues (notes N39).
    block_pause_s: float = Field(default=900, ge=0)
    block_retries: int = Field(default=3, ge=0)
    # Network errors, timeouts and 5xx: try again after network_backoff_s * 2**attempt seconds,
    # at most network_retries times; then a partial snapshot as on a block (notes N39).
    network_retries: int = Field(default=3, ge=0)
    network_backoff_s: float = Field(default=30, ge=0)
    # Below this share of the ads the search says it has, the crawl warns (notes N39).
    min_complete_share: float = Field(default=0.95, gt=0, le=1)
    timeout_s: float = Field(gt=0)
    user_agent: str = Field(min_length=1)
    retention_days: int = Field(ge=0)
    keep_snapshots: int = Field(ge=1)
    description_max_chars: int = Field(ge=0)
    title_max_chars: int = Field(ge=1)
    # Geocoding (methodology §8.1): addresses of one street name closer than geocode_cluster_m
    # are one place; a point further than geocode_max_marker_m from the ad's own marker is not
    # trusted. geocode_default_city: the address-index city when the ad's district names none.
    geocode_cluster_m: float = Field(default=300, gt=0)
    geocode_max_marker_m: float = Field(default=1000, gt=0)
    geocode_default_city: str = Field(default="Tübingen", min_length=1)

    @field_validator("search_paths")
    @classmethod
    def _paged(cls, v: dict[str, str]):
        bad = sorted(k for k, path in v.items() if "{page}" not in path or not path.startswith("/"))
        if bad:
            raise ValueError(f"search paths need a leading / and a {{page}} placeholder: {bad}")
        return v


class PlaceMedia(_Model):
    """Place details (photos, rating, opening hours) of Google Maps, local preview (notes N38).

    The crawl is a step of its own: not part of `make refresh`, nothing goes into PostGIS. It
    stays switched off in the repository (Google's terms forbid scraping; the Places API needs
    a key and an account): a local copy of the config switches it on.
    """

    enabled: bool = False
    provider: Literal["google_maps"] = "google_maps"
    # Polite crawling: one request at a time, at least request_interval_s apart.
    request_interval_s: float = Field(default=1.5, ge=0.5)
    timeout_s: float = Field(default=30, gt=0)
    user_agent: str = Field(min_length=1)
    # A place of the source further away than this from our point is not our place.
    max_match_distance_m: float = Field(default=250, gt=0)
    # A place without a name is searched as "<category> <nearest street>, <city>" (the nearest
    # address within unnamed_street_max_m) and must lie this close: with category words for its
    # type unnamed_max_match_distance_m, without them unchecked_max_match_distance_m (notes N40).
    unnamed_street_max_m: float = Field(default=250, gt=0)
    unnamed_max_match_distance_m: float = Field(default=75, gt=0)
    unchecked_max_match_distance_m: float = Field(default=40, gt=0)
    # Names that share only a common word ("Praxis", "Kirche") or the start of a word (notes N52).
    weak_name_max_distance_m: float = Field(default=60, gt=0)
    generic_name_words: list[str] = Field(default_factory=list)
    # Types named after a person: a shared common word is not enough when the names differ.
    person_types: list[str] = Field(default_factory=list)
    # Destination type, or "type:label" for a sport/hobby category, → words of which one must
    # occur in one of the source's categories (case-insensitive). A type without words (e.g. a
    # new one) is still searched, by name and distance only.
    categories: dict[str, list[str]] = Field(default_factory=dict)
    photos_per_destination: int = Field(default=2, ge=0, le=10)
    photo_width_px: int = Field(default=640, ge=64, le=2000)
    photo_height_px: int = Field(default=360, ge=64, le=2000)
    # 0 = every destination of the run.
    max_destinations: int = Field(default=0, ge=0)
    retention_snapshots: int = Field(default=3, ge=1)
    # Searches in a row without a readable answer before the crawl stops (notes N40).
    max_consecutive_failures: int = Field(default=5, ge=1)
    # Then wait this long and go on, at most max_pauses times, before the crawl stops.
    failure_pause_s: float = Field(default=900, ge=0)
    max_pauses: int = Field(default=0, ge=0)


class Config(_Model):
    data_dir: Path
    # Time zone of the trip windows (meth. §5).
    timezone: str = "Europe/Berlin"
    study_area: StudyArea
    districts: Districts
    routing_profiles: dict[str, RoutingProfile] = Field(min_length=1)
    trip_windows: dict[str, TripWindow] = Field(min_length=1)
    calendar: Calendar
    destination_types: dict[str, DestinationType] = Field(min_length=1)
    # Optional: without it `validate` writes no destination_labels layer; validated when present.
    destination_labels: DestinationLabels | None = None
    access_points: AccessPoints
    address_cells: AddressCells
    # Features of one type with the same name closer than this merge into one destination.
    destination_merge_m: float = Field(default=75, gt=0)
    sources: Sources
    download: Download
    tiles: Tiles
    valhalla: Valhalla
    otp: Otp | None = None
    # Optional: the Alma crawl (`python -m reach_pipeline.alma`, F3.2); no stage depends on it.
    alma: Alma | None = None
    uni_buildings: UniBuildings | None = None
    travel_times: TravelTimes
    validation: Validation
    database: Database
    cleanup: Cleanup
    listings: Listings | None = None
    # Optional: the place details crawl (`python -m reach_pipeline.places.crawl`, notes N38).
    place_media: PlaceMedia | None = None
    # Read and validated by reach_api.settings; kept as is here.
    api: dict[str, Any] = Field(default_factory=dict)
    # Read by web/scripts/make-lgl3d.py (LGL 3D map data, notes N48); kept as is here.
    lgl3d: dict[str, Any] = Field(default_factory=dict)

    @field_validator("routing_profiles", "trip_windows", "destination_types")
    @classmethod
    def _snake_case_ids(cls, v: dict[str, Any]):
        bad = sorted(k for k in v if not _ID_RE.match(k))
        if bad:
            raise ValueError(f"ids must be lower snake_case, got {bad}")
        return v

    @model_validator(mode="after")
    def _modes_exist(self):
        unknown = sorted(set(self.travel_times.modes) - set(self.routing_profiles))
        if unknown:
            raise ValueError(f"travel_times.modes: unknown routing profiles {unknown}")
        return self

    @model_validator(mode="after")
    def _trip_windows_exist(self):
        unknown = sorted(
            f"{name}: {d.trip_window}"
            for name, d in self.destination_types.items()
            if d.trip_window not in self.trip_windows
        )
        if unknown:
            raise ValueError(f"destination_types: unknown trip windows {unknown}")
        return self


_ID_RE = re.compile(r"^[a-z][a-z0-9_]*$")


def _deep_merge(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
    merged = dict(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key] = _deep_merge(merged[key], value)
        else:
            merged[key] = value
    return merged


def _read_yaml(path: Path, seen: tuple[Path, ...] = ()) -> tuple[dict[str, Any], list[Path]]:
    """Merged data of `path` and its `extends` chain, plus the files read (child first)."""
    if path.resolve() in seen:
        raise ConfigError(f"circular 'extends' in {path}")
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    except FileNotFoundError as exc:
        raise ConfigError(f"config file not found: {path}") from exc
    except OSError as exc:
        raise ConfigError(f"cannot read config file {path}: {exc}") from exc
    except yaml.YAMLError as exc:
        raise ConfigError(f"invalid YAML in {path}: {exc}") from exc
    if not isinstance(data, dict):
        raise ConfigError(f"{path}: top level must be a mapping")
    parent = data.pop("extends", None)
    if parent is None:
        return data, [path]
    if not isinstance(parent, str):
        raise ConfigError(f"{path}: 'extends' must be a file name, got {parent!r}")
    base, files = _read_yaml(path.parent / parent, (*seen, path.resolve()))
    return _deep_merge(base, data), [path, *files]


# Read by reach_api only; no pipeline stage depends on it (P5).
API_SECTION = "api"


def pipeline_sections() -> tuple[str, ...]:
    """Top-level config sections the pipeline uses: every field except `api`."""
    return tuple(name for name in Config.model_fields if name != API_SECTION)


def section_digest(cfg: Config, sections: Iterable[str]) -> str:
    """SHA-256 of the given top-level sections of the merged config (canonical JSON).

    A stage records the digest of the sections it uses, so a change elsewhere (e.g. in `api`)
    does not re-run it.
    """
    names = sorted(set(sections))
    unknown = sorted(set(names) - Config.model_fields.keys())
    if unknown:
        raise ConfigError(f"unknown config sections {unknown}")
    data = cfg.model_dump(mode="json", include=set(names))
    text = json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(text.encode()).hexdigest()


def config_files(path: str | Path) -> list[Path]:
    """All files a config is built from (the file and its `extends` chain), e.g. for checksums."""
    return _read_yaml(Path(path))[1]


def load_config(path: str | Path) -> Config:
    """Load and validate a config file; an `extends: <file>` key merges it over that file."""
    path = Path(path)
    data, _ = _read_yaml(path)
    try:
        return Config.model_validate(data)
    except ValidationError as exc:
        lines = [f"invalid config {path}:"]
        for err in exc.errors():
            loc = ".".join(str(p) for p in err["loc"]) or "<root>"
            lines.append(f"  {loc}: {err['msg']}")
        raise ConfigError("\n".join(lines)) from exc
