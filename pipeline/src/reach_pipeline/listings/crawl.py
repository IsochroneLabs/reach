"""Daily WG-Gesucht crawl (F4.4, architecture O24, notes N20): search pages → new ads → parse →
geocode against the run's addresses → Zensus cell → `data/listings/<snapshot_id>/listings.parquet`.

Polite: one request at a time, `listings.request_interval_s` apart, identifying user agent; ads
already in the previous snapshot are not fetched again (their row is carried over with a new
`last_seen`). Raw pages stay in memory and are never written (data contract, Listings).

Complete and resumable (notes N39): every kind is read to the last page of its pagination and
the number of ads found is checked against the number the search says it has. Parsed ads (the
same minimised rows as the snapshot) go to `data/listings/partial/rows.parquet` while the crawl
runs, so a stopped crawl continues where it stopped. On a block or captcha page it waits
`block_pause_s` and tries again up to `block_retries` times; then it writes a partial snapshot
of what it has and exits with code 3 (`make listings` still publishes it).

Usage: `uv run python -m reach_pipeline.listings.crawl [--max-pages N] [--config …]`.
"""

from __future__ import annotations

import argparse
import logging
import re
import sys
import time
from dataclasses import asdict
from datetime import UTC, datetime, timedelta
from pathlib import Path

import geopandas as gpd
import httpx
import pandas as pd

from reach_pipeline.config import Config, Listings, load_config
from reach_pipeline.errors import ExternalError, StageValidationError
from reach_pipeline.listings.geocode import assign_cells, geocode
from reach_pipeline.listings.parse import (
    SearchHit,
    parse_ad,
    parse_last_page,
    parse_search,
    parse_total,
)

log = logging.getLogger(__name__)

SNAPSHOTS = "listings"
PARTIAL = "partial"
# Exit code of a crawl that wrote a snapshot but could not fetch every new ad (blocked).
EXIT_PARTIAL = 3


class Blocked(ExternalError):
    """WG-Gesucht answered with a block or captcha page, or HTTP 403/429."""


class Gone(ExternalError):
    """The ad was taken down (HTTP 404/410) between the search and its fetch."""


_BLOCKED = re.compile(r"captcha|Sicherheitsabfrage|Zugriff verweigert|Access denied", re.I)
# Markers of a real search or ad page; a block word on such a page (e.g. a login captcha
# script) is not a block.
_CONTENT = ("wgg-list-card", "detailed-view-title", "Anzeigennummer")


class Fetcher:
    """GET with the polite interval between any two requests; stops on a block page."""

    def __init__(self, cfg: Listings, client: httpx.Client | None = None) -> None:
        self.cfg = cfg
        self.client = client or httpx.Client(
            base_url=cfg.base_url,
            headers={"User-Agent": cfg.user_agent},
            timeout=cfg.timeout_s,
            follow_redirects=True,
        )
        self._last = 0.0
        self.requests = 0

    def get(self, url: str) -> str:
        wait = self.cfg.request_interval_s - (time.monotonic() - self._last)
        if self._last and wait > 0:
            time.sleep(wait)
        for attempt in range(self.cfg.network_retries + 1):
            try:
                r = self.client.get(url)
                failed = f"HTTP {r.status_code}" if r.status_code >= 500 else None
            except httpx.TransportError as exc:
                failed = str(exc) or type(exc).__name__
            finally:
                self._last = time.monotonic()
                self.requests += 1
            if failed is None:
                break
            if attempt == self.cfg.network_retries:
                raise ExternalError(f"listings: GET {url} failed: {failed}")
            pause = self.cfg.network_backoff_s * 2**attempt
            log.warning("listings: GET %s failed (%s); again in %.0f s", url, failed, pause)
            time.sleep(pause)
        if r.status_code in (404, 410):
            raise Gone(f"listings: {url} is gone (HTTP {r.status_code})")
        if r.status_code in (403, 429):
            raise Blocked(f"listings: blocked at {url} (HTTP {r.status_code})")
        word = _BLOCKED.search(r.text or "")
        content = any(mark in (r.text or "") for mark in _CONTENT)
        if word and not content:
            raise Blocked(f"listings: block page at {url} ({word.group(0)!r})")
        if r.status_code != 200:
            raise ExternalError(f"listings: GET {url} → HTTP {r.status_code}")
        return r.text


def patient_get(fetcher: Fetcher, cfg: Listings, url: str) -> str:
    """GET that waits `block_pause_s` after a block and tries again, `block_retries` times."""
    for attempt in range(cfg.block_retries + 1):
        try:
            return fetcher.get(url)
        except Blocked as exc:
            if attempt == cfg.block_retries:
                raise
            log.warning(
                "%s; waiting %.0f s before try %d of %d",
                exc,
                cfg.block_pause_s,
                attempt + 2,
                cfg.block_retries + 1,
            )
            time.sleep(cfg.block_pause_s)
    raise AssertionError("unreachable")


def search(
    fetcher: Fetcher, cfg: Listings, max_pages: int | None
) -> tuple[list[SearchHit], dict[str, tuple[int | None, int]]]:
    """Ads on every search page of every kind, and per kind (ads the search says, ads found).

    A kind is read up to the last page its pagination links to; `max_pages` caps a test run
    (None = no cap). It stops early at a page without new ads.
    """
    hits: dict[str, SearchHit] = {}
    counts: dict[str, tuple[int | None, int]] = {}
    for kind, path in cfg.search_paths.items():
        last = 0
        total: int | None = None
        kind_ids: set[str] = set()
        page = 0
        while page <= (last if max_pages is None else min(last, max_pages - 1)):
            raw = patient_get(fetcher, cfg, path.format(page=page))
            found = parse_search(raw, cfg.base_url)
            if page == 0:
                if not found:
                    raise StageValidationError(
                        f"listings: no ads on the first {kind} page (layout?)"
                    )
                total = parse_total(raw)
            last = max(last, parse_last_page(raw, path) or 0)
            new = [h for h in found if h.listing_id not in kind_ids]
            log.info(
                "listings %s page %d of %d: %d ads (%d new)", kind, page, last, len(found), len(new)
            )
            for h in new:
                hits.setdefault(h.listing_id, h)
            kind_ids.update(h.listing_id for h in new)
            if not new:
                break
            page += 1
        if max_pages is not None and last >= max_pages:
            log.warning(
                "listings %s: %d pages, only %d read (--max-pages)", kind, last + 1, max_pages
            )
        counts[kind] = (total, len(kind_ids))
    return list(hits.values()), counts


def check_complete(counts: dict[str, tuple[int | None, int]], min_share: float) -> list[str]:
    """Kinds with fewer ads found than `min_share` of the ads the search says it has."""
    short = []
    for kind, (total, found) in counts.items():
        if total is None:
            log.warning("listings %s: the search does not say how many ads it has", kind)
        elif found < min_share * total:
            short.append(f"{kind} {found} of {total}")
        log.info("listings %s: %d found, %s advertised", kind, found, total)
    return short


# --- snapshot -----------------------------------------------------------------------------------


def latest_run(cfg: Config) -> Path:
    runs = sorted(p for p in (cfg.data_dir / "runs").glob("*/validate/addresses.parquet"))
    if not runs:
        raise StageValidationError(
            "listings: no validate/addresses.parquet; run the pipeline first"
        )
    return runs[-1].parent


def previous_snapshot(root: Path) -> pd.DataFrame | None:
    snaps = sorted(root.glob("*/listings.parquet"))
    return pd.read_parquet(snaps[-1]) if snaps else None


def read_partial(root: Path) -> list[dict]:
    """Ads parsed by a crawl that stopped (minimised rows, like the snapshot)."""
    path = root / PARTIAL / "rows.parquet"
    return pd.read_parquet(path).to_dict("records") if path.exists() else []


def write_partial(root: Path, rows: list[dict]) -> None:
    (root / PARTIAL).mkdir(parents=True, exist_ok=True)
    pd.DataFrame(rows).to_parquet(root / PARTIAL / "rows.parquet", index=False)


def interleave(hits: list[SearchHit]) -> list[SearchHit]:
    """Ads in turns of kind, so a partial snapshot has some of every kind."""
    by_kind: dict[str, list[SearchHit]] = {}
    for h in hits:
        by_kind.setdefault(h.kind, []).append(h)
    out: list[SearchHit] = []
    queues = list(by_kind.values())
    while any(queues):
        for q in queues:
            if q:
                out.append(q.pop(0))
    return out


def run(cfg: Config, max_pages: int | None = None, client: httpx.Client | None = None) -> Path:
    """Crawl and write a snapshot; raises `PartialCrawl` (with the snapshot) when blocked."""
    lc = cfg.listings
    if lc is None:
        raise StageValidationError("config has no listings section")
    now = datetime.now(UTC).replace(microsecond=0)
    snapshot_id = now.strftime("%Y%m%dT%H%M%SZ")
    root = cfg.data_dir / SNAPSHOTS
    previous = previous_snapshot(root)
    fetcher = Fetcher(lc, client)
    t0 = time.perf_counter()
    hits, counts = search(fetcher, lc, max_pages or lc.max_search_pages)
    short = check_complete(counts, lc.min_complete_share)
    known = set(previous["listing_id"]) if previous is not None else set()
    seen = {h.listing_id for h in hits}
    # ads parsed by a stopped crawl count as fetched, if they are still on the search pages
    rows = [
        r for r in read_partial(root) if r["listing_id"] in seen and r["listing_id"] not in known
    ]
    done = {r["listing_id"] for r in rows}
    todo = [h for h in interleave(hits) if h.listing_id not in known and h.listing_id not in done]
    log.info(
        "listings: %d ads on the search pages, %d known, %d from a stopped crawl, %d to fetch",
        len(hits),
        len(known & seen),
        len(done),
        len(todo),
    )
    blocked: ExternalError | None = None
    gone = 0
    for i, hit in enumerate(todo, start=1):
        try:
            raw = patient_get(fetcher, lc, hit.url)
        except Gone as exc:
            # taken down between the search and now: nothing to keep
            log.info("%s; skipped", exc)
            gone += 1
            continue
        except ExternalError as exc:
            # a block that did not end or a network that stays down: keep what we have
            blocked = exc
            break
        ad = parse_ad(
            raw,
            hit.url,
            datetime.now(UTC),
            description_max_chars=lc.description_max_chars,
            title_max_chars=lc.title_max_chars,
        )
        rows.append(asdict(ad) | {"first_seen": now.isoformat()})
        if i % 10 == 0:
            write_partial(root, rows)
            log.info("listings: %d of %d new ads fetched", i, len(todo))
    write_partial(root, rows)
    fresh = pd.DataFrame(rows)
    kept = pd.DataFrame()
    if previous is not None:
        prev = previous.drop(columns=["geometry", "cell_id", "geocode_precision"], errors="ignore")
        still = prev["listing_id"].isin(seen)
        cutoff = (now - timedelta(days=lc.retention_days)).isoformat()
        kept = prev[still | (prev["last_seen"] >= cutoff)]
    table = pd.concat([kept, fresh], ignore_index=True)
    table.loc[table["listing_id"].isin(seen), "last_seen"] = now.isoformat()
    table = table[table["errors"].map(lambda e: "not_an_ad" not in list(e))]
    vdir = latest_run(cfg)
    addresses = gpd.read_parquet(vdir / "addresses.parquet")
    cells = pd.read_parquet(vdir / "cells.parquet", columns=["cell_id"])
    geo = geocode(
        table.reset_index(drop=True),
        addresses,
        cluster_m=lc.geocode_cluster_m,
        max_marker_m=lc.geocode_max_marker_m,
        default_city=lc.geocode_default_city,
    )
    geo["cell_id"] = assign_cells(geo, cells)
    out_dir = root / snapshot_id
    out_dir.mkdir(parents=True, exist_ok=True)
    geo.to_parquet(out_dir / "listings.parquet", index=False)
    log.info(
        "listings %s: %d ads (%d new, %d requests, %.0f s); precision %s; with cell %d",
        snapshot_id,
        len(geo),
        len(fresh),
        fetcher.requests,
        time.perf_counter() - t0,
        geo["geocode_precision"].value_counts(dropna=False).to_dict(),
        int(geo["cell_id"].notna().sum()),
    )
    if blocked is not None:
        missing = len(todo) - (len(rows) - len(done)) - gone
        raise PartialCrawl(
            f"{blocked}; snapshot {snapshot_id} without {missing} new ads: run again to continue",
            out_dir,
        )
    (root / PARTIAL / "rows.parquet").unlink(missing_ok=True)
    if short:
        log.warning("listings: fewer ads than the search says: %s", ", ".join(short))
    return out_dir


class PartialCrawl(ExternalError):
    """The crawl was stopped (block, network): a snapshot was written, without every new ad."""

    def __init__(self, message: str, snapshot: Path) -> None:
        super().__init__(message)
        self.snapshot = snapshot


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    ap = argparse.ArgumentParser(prog="reach_pipeline.listings.crawl")
    ap.add_argument("--config", default="config/config.yaml")
    ap.add_argument("--max-pages", type=int, default=None, help="search pages per kind")
    args = ap.parse_args(argv)
    cfg = load_config(Path(args.config))
    if cfg.listings is None or not cfg.listings.enabled:
        log.error("listings.enabled is false in the config; nothing to do")
        return 2
    try:
        run(cfg, args.max_pages)
    except PartialCrawl as exc:
        log.error("%s", exc)
        return EXIT_PARTIAL
    except (ExternalError, StageValidationError) as exc:
        log.error("%s", exc)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
