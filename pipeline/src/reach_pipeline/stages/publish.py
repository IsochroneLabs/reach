"""publish: copy the run into PostGIS and switch the `current` views (arch. §7, §8).

1. If `DATABASE_URL_ADMIN` is set, `migrate` first (roles, meta schema; idempotent).
2. As `pipeline_write` (`DATABASE_URL_PIPELINE`): upsert `meta.runs` (status `running`).
3. One transaction: (re)create schema `run_<id>` from `infra/db/run_schema.sql`, COPY all
   tables and `meta.data_sources`.
4. One transaction: `CREATE OR REPLACE VIEW current.<name>` for every relation of the run
   schema, `meta.runs.status = 'published'`. Readers see the old or the new run, never a mix.
   Re-publishing the run `current` already points at does 3 and 4 in one transaction.

The only stage that writes to PostGIS besides `cleanup` (AGENTS.md rule 6, arch. §7).
"""

from __future__ import annotations

import json
import logging
import os
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import geopandas as gpd
import pandas as pd
import psycopg
import shapely

from reach_pipeline import campus as campus_mod
from reach_pipeline import db, osm_details
from reach_pipeline.config import Config, pipeline_sections, section_digest
from reach_pipeline.context import RunContext
from reach_pipeline.errors import ConfigError, ExternalError, StageValidationError
from reach_pipeline.labels import COLUMNS as LABEL_COLUMNS
from reach_pipeline.manifest import (
    FileOutput,
    Manifest,
    config_input,
    file_inputs,
    is_up_to_date,
    read_manifest,
    require_ok,
    write_manifest,
)
from reach_pipeline.metrics import measure
from reach_pipeline.places import publish as place_media
from reach_pipeline.stages import acquire, travel_times, validate, validate_results

STAGE = "publish"
# Config sections this stage uses; only they are part of its inputs (see
# manifest.config_input): all pipeline sections, because `meta.runs.config_hash` records their
# digest (re-publishing takes ~1 s); `api` is not one of them.
CONFIG_SECTIONS = pipeline_sections()
PREVIOUS = validate_results.STAGE
URL_ENV, ADMIN_URL_ENV = db.URL_ENV, db.ADMIN_URL_ENV
DATA_SOURCES = acquire.PROVENANCE
MULTI_LAYERS = ("districts",)

log = logging.getLogger(__name__)


def _paths(ctx: RunContext) -> dict[str, Path]:
    v = ctx.stage_dir(validate.STAGE)
    return {
        "cells": v / "cells.parquet",
        "districts": v / "districts.parquet",
        "stops": v / "stops.parquet",
        "destinations": v / "destinations.parquet",
        "destination_labels": v / "destination_labels.parquet",
        "addresses": v / "addresses.parquet",
        "stop_departures": v / "stop_departures.parquet",
        "travel_times": ctx.stage_dir(travel_times.STAGE) / travel_times.OUT,
        "report_inputs": v / validate.REPORT_JSON,
        "report_results": ctx.stage_dir(validate_results.STAGE) / validate_results.REPORT_JSON,
        "data_sources": ctx.stage_dir(acquire.STAGE) / DATA_SOURCES,
    }


def _multi(geoms: gpd.GeoSeries) -> gpd.GeoSeries:
    """Polygon → MultiPolygon (the contract types these columns as MultiPolygon)."""
    values = [
        shapely.MultiPolygon([g]) if isinstance(g, shapely.Polygon) else g for g in geoms.values
    ]
    return gpd.GeoSeries(values, index=geoms.index, crs=geoms.crs)


def _geo(path: Path, columns: list[str]) -> pd.DataFrame:
    """Columns of a GeoParquet layer with its geometry as hex EWKB in column `geom`."""
    layer = gpd.read_parquet(path)
    geoms = _multi(layer.geometry) if path.stem in MULTI_LAYERS else layer.geometry
    return pd.DataFrame(layer[columns]).assign(geom=db.ewkb(geoms))


def report_frame(*reports: dict[str, Any]) -> pd.DataFrame:
    """`validation_report` rows from the given report parts."""
    rows = [c for r in reports for c in r["checks"]]
    return pd.DataFrame(rows, columns=["check", "stage", "status", "value", "message"])


def media_enabled(cfg: Config) -> bool:
    """Whether `publish` loads the crawled place details: only with `place_media.enabled`, which
    stays off in the repository and on the server (notes N43)."""
    return cfg.place_media is not None and cfg.place_media.enabled


def with_names(dest: gpd.GeoDataFrame, types: pd.DataFrame) -> gpd.GeoDataFrame:
    """The contract has `destinations.name` NOT NULL; unnamed OSM places get their type label."""
    out = dest.copy()
    blank = out["name"].fillna("").astype(str).str.strip() == ""
    labels = types.set_index("destination_type")["label_en"]
    out.loc[blank, "name"] = out.loc[blank, "destination_type"].map(labels).fillna("Destination")
    return out


def _reference_tables(ctx: RunContext, part1: dict[str, Any]) -> dict[str, pd.DataFrame]:
    """Tables from the config and `campus.yaml`: types, campus sites, programmes, windows."""
    cfg = ctx.config
    types = pd.DataFrame(
        [
            {
                "destination_type": k,
                "label_en": t.label.en,
                "label_de": t.label.de,
                "source": t.source,
                "trip_window": t.trip_window,
                "fine_time_min": t.fine_time_min,
                "nearest_k": t.nearest_k,
            }
            for k, t in cfg.destination_types.items()
        ]
    ).astype({"nearest_k": "Int16"})
    campus = campus_mod.load_campus(ctx.config_path)
    # the points the run routed to (validate/destinations.parquet), not campus.yaml as it is now:
    # an edited site point takes effect with the next validate, never half (notes N29)
    routed = gpd.read_parquet(_paths(ctx)["destinations"])
    sites = routed[routed["destination_type"] == "campus_site"].drop_duplicates("destination_id")
    site_ids = sites["destination_id"].str.removeprefix("campus_site:")
    named = {x for prog in campus.programmes.values() for x in prog.buildings}
    missing = sorted(named - set(site_ids))
    if missing:
        raise StageValidationError(
            f"publish: programmes name buildings the run did not route: {missing}; "
            "run a full refresh (validate and travel_times) after `programmes build`"
        )
    known = {k: b for k, b in campus.buildings.items() if k in set(site_ids)}
    campus_sites = pd.DataFrame(
        {
            "site_id": site_ids.to_numpy(),
            "name": sites["name"].to_numpy(),
            "address": site_ids.map(lambda k: known[k].address if k in known else "").to_numpy(),
            "area": site_ids.map(lambda k: known[k].area if k in known else "").to_numpy(),
            "default_share": site_ids.map(campus.default_shares()).fillna(0.0).to_numpy(),
            "geom": db.ewkb(sites.geometry).to_numpy(),
        }
    )
    degrees = campus.alma.degrees if campus.alma else {}

    def label(p: campus_mod.Programme, lang: str) -> str:
        return f"{p.subject} ({degrees.get(p.degree, {}).get(lang, p.degree)})"

    programmes = pd.DataFrame(
        [
            {
                "programme": k,
                "label_en": label(p, "en"),
                "label_de": label(p, "de"),
                "degree": p.degree,
                "basis": p.basis,
                "sites": "{" + ",".join(p.buildings) + "}",
                "shares": None
                if p.shares is None
                else "{" + ",".join(f"{x:.4f}" for x in p.shares) + "}",
            }
            for k, p in campus.programmes.items()
        ]
    )
    refs = part1["summary"]["reference_dates"]
    windows = pd.DataFrame(
        [
            {
                "trip_window": k,
                "weekday": w.weekday,
                "time": w.time,
                "kind": w.mode,
                "direction": w.direction,
                "reference_date": refs[k],
            }
            for k, w in cfg.trip_windows.items()
        ]
    )
    return {
        "destination_types": types,
        "campus_sites": campus_sites,
        "programmes": programmes,
        "trip_windows": windows,
    }


def tables(ctx: RunContext) -> dict[str, pd.DataFrame]:
    """All tables of the run schema, in load order (references before their users)."""
    p = _paths(ctx)
    cells = gpd.read_parquet(p["cells"])
    part1 = json.loads(p["report_inputs"].read_text(encoding="utf-8"))
    part2 = json.loads(p["report_results"].read_text(encoding="utf-8"))
    ref = _reference_tables(ctx, part1)
    dest = gpd.read_parquet(p["destinations"]).drop_duplicates("destination_id")
    dest = with_names(dest, ref["destination_types"])
    addr = gpd.read_parquet(p["addresses"])
    in_cell = gpd.sjoin(addr[["address_id", "geometry"]], cells[["cell_id", "geometry"]], "left")
    addr["cell_id"] = (
        in_cell.drop_duplicates("address_id")
        .set_index("address_id")["cell_id"]
        .reindex(addr["address_id"])
        .to_numpy()
    )
    out = {
        "cells": pd.DataFrame(cells[["cell_id", "population", "populated", "district_id"]]).assign(
            geom=db.ewkb(cells.geometry),
            origin_geom=db.ewkb(cells.set_geometry("origin_geom").geometry),
        ),
        "districts": _geo(p["districts"], ["district_id", "name", "admin_level"]),
        "destination_types": ref["destination_types"],
        "destinations": pd.DataFrame(
            dest[["destination_id", "destination_type", "name", "osm_id"]]
        ).assign(geom=db.ewkb(dest.geometry)),
        "campus_sites": ref["campus_sites"],
        "programmes": ref["programmes"],
        "addresses": pd.DataFrame(
            addr[
                [
                    "address_id",
                    "label",
                    "street",
                    "housenumber",
                    "postcode",
                    "city",
                    "residential",
                    "cell_id",
                ]
            ]
        ).assign(geom=db.ewkb(addr.geometry)),
        "stops": _geo(p["stops"], ["stop_id", "name"]),
        "trip_windows": ref["trip_windows"],
        "stop_departures": pd.read_parquet(p["stop_departures"])[
            ["stop_id", "trip_window", "departures"]
        ],
        "travel_times": pd.read_parquet(p["travel_times"]),
        "validation_report": report_frame(part1, part2),
    }
    lab = None
    if p["destination_labels"].exists():
        lab = gpd.read_parquet(p["destination_labels"])
        cols = [c for c in LABEL_COLUMNS if c != "geometry"]
        out["destination_labels"] = pd.DataFrame(lab[cols]).assign(geom=db.ewkb(lab.geometry))
    # opening hours, website, wheelchair from the OSM exports of validate (notes N29)
    osm_dir = ctx.stage_dir(validate.STAGE) / "osm"
    details = osm_details.read([osm_dir / "destinations.geojsonseq", osm_dir / "labels.geojsonseq"])
    out["destination_details"] = osm_details.for_destinations(
        dest, lab, details, osm_details.window_times(ctx.config)
    )
    # photos, rating, hours and address crawled from Google Maps, only with `place_media.enabled`
    # and a snapshot on this computer (notes N38, N40, N43); otherwise both tables stay empty
    if media_enabled(ctx.config):
        ids_types = pd.concat(
            [dest[["destination_id", "destination_type"]]]
            + ([lab[["destination_id", "destination_type"]]] if lab is not None else [])
        )
        out["place_media"], out["place_photos"] = place_media.read(
            ctx.config.data_dir / "places", ids_types, osm_details.window_times(ctx.config)
        )
    else:
        out["place_media"], out["place_photos"] = place_media.empty()
    return out


def run_row(ctx: RunContext) -> dict[str, Any]:
    """`meta.runs` values of this run (status is set by the SQL)."""
    p = _paths(ctx)
    s = json.loads(p["report_inputs"].read_text(encoding="utf-8"))["summary"]
    acquired = read_manifest(ctx.stage_dir(acquire.STAGE))
    started = acquired.started_at if acquired else datetime.now(UTC)
    return {
        "run_id": ctx.run_id,
        "started_at": started,
        "osm_snapshot": s.get("osm_snapshot"),
        "gtfs_valid_from": s.get("gtfs_valid_from"),
        "gtfs_valid_to": s.get("gtfs_valid_to"),
        # Archive column (data contract): the earliest reference date of the trip windows until
        # S1.4 replaces it with one date per window.
        "reference_weekday": min(
            (d for d in s.get("reference_dates", {}).values() if d), default=None
        ),
        # Digest of the pipeline sections (without `api`), the same one recorded as input.
        "config_hash": section_digest(ctx.config, CONFIG_SECTIONS),
    }


def upsert_run(conn: psycopg.Connection, row: dict[str, Any]) -> None:
    """Insert the run as `running`; a re-publish keeps the status of a published run."""
    with conn.transaction():
        conn.execute(
            "INSERT INTO meta.runs (run_id, started_at, status, osm_snapshot, gtfs_valid_from, "
            "gtfs_valid_to, reference_weekday, config_hash) VALUES (%(run_id)s, "
            "%(started_at)s, 'running', %(osm_snapshot)s, %(gtfs_valid_from)s, "
            "%(gtfs_valid_to)s, %(reference_weekday)s, %(config_hash)s) "
            "ON CONFLICT (run_id) DO UPDATE SET started_at = EXCLUDED.started_at, "
            "osm_snapshot = EXCLUDED.osm_snapshot, gtfs_valid_from = EXCLUDED.gtfs_valid_from, "
            "gtfs_valid_to = EXCLUDED.gtfs_valid_to, "
            "reference_weekday = EXCLUDED.reference_weekday, "
            "config_hash = EXCLUDED.config_hash, "
            "status = CASE WHEN meta.runs.status = 'published' THEN 'published' "
            "ELSE 'running' END",
            row,
        )


def load_sources(conn: psycopg.Connection, run_id: str, path: Path) -> int:
    """Replace this run's `meta.data_sources` rows (provenance from acquire)."""
    cols = ["run_id", "source", "url", "retrieved_at", "checksum", "licence"]
    frame = pd.read_parquet(path, columns=cols).assign(run_id=run_id)
    conn.execute("DELETE FROM meta.data_sources WHERE run_id = %s", [run_id])
    return db.copy_frame(conn, "data_sources", frame, schema="meta")


def publish(
    conn: psycopg.Connection,
    run_id: str,
    template: str,
    data: dict[str, pd.DataFrame],
    sources: Path | None = None,
) -> dict[str, int]:
    """Load the run schema, then switch `current` (one transaction if it is already current)."""
    schema = db.schema_name(run_id)
    replace_current = db.current_schema(conn) == schema

    def load() -> dict[str, int]:
        with conn.transaction():
            rows = db.load_run(conn, schema, template, data)
            if sources is not None:
                rows["meta.data_sources"] = load_sources(conn, run_id, sources)
        return rows

    if replace_current:
        log.info("%s is current: load and switch in one transaction", schema)
        with conn.transaction():
            rows = load()
            db.switch_current(conn, schema, run_id)
    else:
        rows = load()
        db.switch_current(conn, schema, run_id)
    return rows


def mark_failed(conn: psycopg.Connection, run_id: str) -> None:
    """Best effort; a run that is already published keeps its status."""
    try:
        conn.execute(
            "UPDATE meta.runs SET status = 'failed', finished_at = now() "
            "WHERE run_id = %s AND status <> 'published'",
            [run_id],
        )
    except psycopg.Error as exc:
        log.warning("could not mark run %s as failed: %s", run_id, exc)


def migrate_if_admin(cfg: Config) -> None:
    """Run `migrate` when the admin connection string is configured (local stack, server)."""
    if not os.environ.get(ADMIN_URL_ENV):
        log.info("%s not set: migrations are not checked", ADMIN_URL_ENV)
        return
    with db.connect(db.env_url(ADMIN_URL_ENV), cfg.database) as conn:
        applied = db.migrate(conn, cfg.database.sql_dir, db.role_passwords())
    log.info("migrate: %s", f"applied {applied}" if applied else "up to date")


def run(ctx: RunContext) -> Manifest:
    """Publish this run into PostGIS and make it `current`."""
    require_ok(ctx.stage_dir(PREVIOUS), PREVIOUS, ctx.config)
    cfg = ctx.config
    stage_dir = ctx.stage_dir(STAGE)
    sql_dir = cfg.database.sql_dir
    paths = _paths(ctx)
    sql_files = [sql_dir / db.ROLES_SQL, sql_dir / db.RUN_SCHEMA_SQL, *db.migrations(sql_dir)]
    inputs = [
        config_input(ctx.config, CONFIG_SECTIONS),
        *file_inputs([*(p for p in paths.values() if p.exists()), *sql_files]),
        # crawled place details (N40): a new or resumed crawl alone is a reason to publish
        *(
            file_inputs(place_media.snapshot_files(cfg.data_dir / "places"))
            if media_enabled(cfg)
            else []
        ),
    ]
    previous = read_manifest(stage_dir)
    if is_up_to_date(previous, inputs):
        log.info("inputs unchanged since %s, nothing to do", previous.finished_at.isoformat())
        return previous

    url = db.env_url(URL_ENV)
    started_at = datetime.now(UTC)
    with measure() as m:
        migrate_if_admin(cfg)
        data = tables(ctx)
        template = (sql_dir / db.RUN_SCHEMA_SQL).read_text(encoding="utf-8")
        with db.connect(url, cfg.database) as conn:
            if not conn.execute("SELECT to_regclass('meta.runs')").fetchone()[0]:
                raise ConfigError(
                    "meta.runs does not exist: run `make migrate` (or set DATABASE_URL_ADMIN)"
                )
            upsert_run(conn, run_row(ctx))
            try:
                rows = publish(conn, ctx.run_id, template, data, paths["data_sources"])
            except psycopg.OperationalError as exc:
                mark_failed(conn, ctx.run_id)
                raise ExternalError(f"publish failed: {exc}") from exc
            except psycopg.Error as exc:
                mark_failed(conn, ctx.run_id)
                raise StageValidationError(f"publish failed: {exc}") from exc
            current = db.current_schema(conn)
    log.info("published %s, current → %s: %s", ctx.run_id, current, rows)

    stage_dir.mkdir(parents=True, exist_ok=True)
    manifest = Manifest(
        stage=STAGE,
        run_id=ctx.run_id,
        status="ok",
        started_at=started_at,
        finished_at=datetime.now(UTC),
        runtime_s=m.runtime_s,
        peak_rss_mb=m.peak_rss_mb,
        inputs=inputs,
        outputs=[
            FileOutput(path=f"postgis:{db.schema_name(ctx.run_id)}.{t}", rows=n)
            for t, n in rows.items()
        ],
        message=f"schema {db.schema_name(ctx.run_id)} published; current → {current}",
    )
    write_manifest(manifest, stage_dir)
    return manifest
