"""Listing crawl on synthetic search pages and the anonymised ad fixtures (no network)."""

from __future__ import annotations

from pathlib import Path

import geopandas as gpd
import httpx
import pandas as pd
import pytest
from shapely.geometry import Point

from reach_pipeline.config import load_config
from reach_pipeline.errors import ExternalError
from reach_pipeline.listings import crawl
from reach_pipeline.listings.geocode import city_hint, geocode, split_address
from reach_pipeline.zensus import cell_ids

REPO = Path(__file__).resolve().parents[2]
FIX = Path(__file__).parent / "fixtures" / "listings"
CARD = (
    '<a class="wgg-list-card offer_list_item " data-id="{i}" href="/{path}.{i}.html" '
    'aria-label="x">'
)


def _cfg(tmp_path: Path):
    cfg = load_config(REPO / "config" / "config.yaml")
    lst = cfg.listings.model_copy(update={"request_interval_s": 10, "max_search_pages": 2})
    return cfg.model_copy(update={"data_dir": tmp_path, "listings": lst})


def _run_dir(tmp_path: Path) -> None:
    v = tmp_path / "runs" / "20261127T000000Z" / "validate"
    v.mkdir(parents=True)
    pts = gpd.GeoSeries([Point(9.055, 48.534), Point(9.056, 48.534)], crs=4326).to_crs(25832)
    gpd.GeoDataFrame(
        {"street": ["Spemannstraße", "Spemannstraße"], "housenumber": ["1", "3"]},
        geometry=pts,
    ).to_parquet(v / "addresses.parquet")
    cell_ids(pts)[["cell_id"]].to_parquet(v / "cells.parquet")


def _transport(pages: dict[str, str], seen: list[str]) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.path)
        return httpx.Response(200, text=pages.get(request.url.path, ""))

    return httpx.MockTransport(handler)


def test_crawl_fetches_new_ads_geocodes_and_carries_over(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(crawl.time, "sleep", lambda s: None)
    cfg = _cfg(tmp_path)
    _run_dir(tmp_path)
    ad = (FIX / "wg_minimal.html").read_text(encoding="utf-8")
    wg_path = "/wg-zimmer-in-Tuebingen-Innenstadt"
    pages = {
        "/wg-zimmer-in-Tuebingen.127.0.1.0.html": CARD.format(i=90000001, path=wg_path[1:]),
        "/1-zimmer-wohnungen-in-Tuebingen.127.1.1.0.html": "<p>keine</p>",
        "/wohnungen-in-Tuebingen.127.2.1.0.html": "<p>keine</p>",
        f"{wg_path}.90000001.html": ad,
    }
    seen: list[str] = []
    client = httpx.Client(base_url=cfg.listings.base_url, transport=_transport(pages, seen))
    with pytest.raises(Exception, match="no ads on the first studio page"):
        crawl.run(cfg, client=client)
    pages["/1-zimmer-wohnungen-in-Tuebingen.127.1.1.0.html"] = pages[
        "/wg-zimmer-in-Tuebingen.127.0.1.0.html"
    ]
    pages["/wohnungen-in-Tuebingen.127.2.1.0.html"] = pages[
        "/1-zimmer-wohnungen-in-Tuebingen.127.1.1.0.html"
    ]
    seen.clear()
    out = gpd.read_parquet(crawl.run(cfg, client=client) / "listings.parquet")
    assert len(out) == 1 and seen.count(f"{wg_path}.90000001.html") == 1
    row = out.iloc[0]
    assert row["geocode_precision"] == "street" and isinstance(row["cell_id"], str)
    # second day: the ad is known, only the search pages are fetched
    seen.clear()
    again = gpd.read_parquet(crawl.run(cfg, client=client) / "listings.parquet")
    assert f"{wg_path}.90000001.html" not in seen and len(again) == 1
    assert again.iloc[0]["first_seen"] == row["first_seen"]


def test_geocode_precision_order() -> None:
    addr = gpd.GeoDataFrame(
        {"street": ["Wilhelmstraße"], "housenumber": ["5"]},
        geometry=[Point(500_000, 5_375_000)],
        crs=25832,
    )
    lst = pd.DataFrame(
        {
            "address_text": ["Wilhelmstr. 5", "Wilhelmstraße 99", "Nowhere 1", None],
            "source_lat": [None, None, 48.52, None],
            "source_lon": [None, None, 9.05, None],
        }
    )
    g = geocode(lst, addr)
    assert g["geocode_precision"].tolist()[:3] == ["house", "street", "marker"]
    assert pd.isna(g["geocode_precision"].iloc[3]) and g.geometry.iloc[3] is None
    assert split_address("Hölderlinstraße 10 a") == ("hölderlinstr", "10a")


def _same_street_everywhere() -> gpd.GeoDataFrame:
    """`Neue Straße 5` in Tübingen and in Ammerbuch, 6 km apart: their mean is in the forest."""
    return gpd.GeoDataFrame(
        {
            "street": ["Neue Straße"] * 3,
            "housenumber": ["5", "5", "7"],
            "city": ["Tübingen", "Ammerbuch", "Tübingen"],
        },
        geometry=[Point(500_000, 5_375_000), Point(506_000, 5_375_000), Point(500_040, 5_375_000)],
        crs=25832,
    )


def _ads(*rows: tuple[str, str | None, float | None, float | None]) -> pd.DataFrame:
    return pd.DataFrame(rows, columns=["address_text", "district", "source_lat", "source_lon"])


def test_geocode_same_street_name_in_other_city_is_not_averaged() -> None:
    addr = _same_street_everywhere()
    # no marker: the district names the city, the Ammerbuch address is ignored
    g = geocode(_ads(("Neue Straße 5", "Innenstadt", None, None)), addr)
    assert g["geocode_precision"].iloc[0] == "house" and g.geometry.iloc[0].x == 500_000
    g = geocode(_ads(("Neue Straße 5", "Ammerbuch-Entringen", None, None)), addr)
    assert g.geometry.iloc[0].x == 506_000
    assert city_hint("Dusslingen", ["Dußlingen", "Tübingen"], "Tübingen") == "Dußlingen"


def test_geocode_ambiguous_street_uses_nearest_to_marker_or_none() -> None:
    addr = _same_street_everywhere().assign(city="Tübingen")  # same city: only the marker decides
    far = geocode(_ads(("Neue Straße 5", "Innenstadt", None, None)), addr)
    assert pd.isna(far["geocode_precision"].iloc[0]) and far.geometry.iloc[0] is None
    near = gpd.GeoSeries([Point(506_000, 5_375_000)], crs=25832).to_crs(4326).iloc[0]
    g = geocode(_ads(("Neue Straße 5", "Innenstadt", near.y, near.x)), addr)
    assert g["geocode_precision"].iloc[0] == "house" and abs(g.geometry.iloc[0].x - 506_000) < 1


def test_geocode_point_far_from_the_ads_marker_falls_back_to_the_marker() -> None:
    addr = _same_street_everywhere().iloc[[0]]
    far = gpd.GeoSeries([Point(503_000, 5_375_000)], crs=25832).to_crs(4326).iloc[0]
    g = geocode(_ads(("Neue Straße 5", "Innenstadt", far.y, far.x)), addr, max_marker_m=1000)
    assert g["geocode_precision"].iloc[0] == "marker"
    assert abs(g.geometry.iloc[0].x - 503_000) < 1
    ok = geocode(_ads(("Neue Straße 5", "Innenstadt", far.y, far.x)), addr, max_marker_m=5000)
    assert ok["geocode_precision"].iloc[0] == "house"


def test_block_page_stops(tmp_path) -> None:
    cfg = _cfg(tmp_path)
    t = httpx.MockTransport(lambda r: httpx.Response(200, text="Bitte lösen Sie das Captcha"))
    f = crawl.Fetcher(cfg.listings, httpx.Client(base_url=cfg.listings.base_url, transport=t))
    with pytest.raises(ExternalError, match="block page"):
        f.get("/x")
    ok = httpx.MockTransport(
        lambda r: httpx.Response(200, text='<script src="recaptcha.js"></script>' + CARD)
    )
    f = crawl.Fetcher(cfg.listings, httpx.Client(base_url=cfg.listings.base_url, transport=ok))
    assert "recaptcha" in f.get("/y")


WG = "/wg-zimmer-in-Tuebingen.127.0.1.{page}.html"
STUDIO = "/1-zimmer-wohnungen-in-Tuebingen.127.1.1.{page}.html"
FLAT = "/wohnungen-in-Tuebingen.127.2.1.{page}.html"
AD_PATH = "wg-zimmer-in-Tuebingen-Innenstadt"


def _page(ids: list[int], *, total: int | None = None, path: str = WG, last: int = 0) -> str:
    """A synthetic search page: chip with the total, cards, pagination links up to `last`."""
    chip = f'<a class="wgg-chip wgg-chip-active">WG-Zimmer ({total})</a>' if total else ""
    links = "".join(f'<a href="{path.format(page=p)}">{p + 1}</a>' for p in range(last + 1))
    return chip + "".join(CARD.format(i=i, path=AD_PATH) for i in ids) + links


def _site(wg_pages: list[list[int]], total: int) -> dict[str, str]:
    last = len(wg_pages) - 1
    pages = {
        WG.format(page=p): _page(ids, total=total if p == 0 else None, last=last)
        for p, ids in enumerate(wg_pages)
    }
    one = [90009001]
    pages[STUDIO.format(page=0)] = _page(one, total=1, path=STUDIO)
    pages[FLAT.format(page=0)] = _page(one, total=1, path=FLAT)
    ad = (FIX / "wg_minimal.html").read_text(encoding="utf-8")
    for ids in [*wg_pages, one]:
        for i in ids:
            pages[f"/{AD_PATH}.{i}.html"] = ad.replace("90000001", str(i))  # its own number
    return pages


def test_parse_total_and_last_page() -> None:
    from reach_pipeline.listings.parse import parse_last_page, parse_total

    assert parse_total('<a class="wgg-chip wgg-chip-active">WG-Zimmer (318)</a>') == 318
    assert parse_total('<meta name="Description" content="21 1-Zimmer-Wohnungen in X">') == 21
    assert parse_total("<p>nothing</p>") is None
    raw = f'<a href="{WG.format(page=1)}">2</a><a href="{WG.format(page=15)}">16</a>'
    assert parse_last_page(raw, WG) == 15
    assert parse_last_page("<p/>", WG) is None


def test_search_reads_every_page_and_counts_against_the_total(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(crawl.time, "sleep", lambda s: None)
    cfg = _cfg(tmp_path)
    lst = cfg.listings.model_copy(update={"max_search_pages": None})  # no cap
    pages = _site([[90000001, 90000002], [90000003, 90000004], [90000005]], total=5)
    seen: list[str] = []
    client = httpx.Client(base_url=lst.base_url, transport=_transport(pages, seen))
    hits, counts = crawl.search(crawl.Fetcher(lst, client), lst, lst.max_search_pages)
    assert counts["wg_room"] == (5, 5)
    assert [WG.format(page=p) for p in range(3)] == [
        u for u in seen if "wg-zimmer-in-Tuebingen.127" in u
    ]
    assert crawl.check_complete(counts, 0.95) == []
    assert crawl.check_complete({"wg_room": (318, 60)}, 0.95) == ["wg_room 60 of 318"]
    assert len(hits) == 6  # five rooms and the one ad shared by the studio and flat pages
    assert counts["flat"] == (1, 1)


def test_a_block_is_waited_out_then_continued_from_the_partial_rows(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(crawl.time, "sleep", lambda s: None)
    cfg = _cfg(tmp_path)
    lst = cfg.listings.model_copy(update={"max_search_pages": None, "block_retries": 1})
    cfg = cfg.model_copy(update={"listings": lst})
    _run_dir(tmp_path)
    pages = _site([[90000001, 90000002, 90000003]], total=3)
    blocked = {f"/{AD_PATH}.90000002.html": 1}  # one captcha, then the page again
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.path)
        if blocked.get(request.url.path, 0) > 0:
            blocked[request.url.path] -= 1
            return httpx.Response(200, text="Bitte lösen Sie das Captcha")
        return httpx.Response(200, text=pages.get(request.url.path, ""))

    client = httpx.Client(base_url=lst.base_url, transport=httpx.MockTransport(handler))
    out = gpd.read_parquet(crawl.run(cfg, client=client) / "listings.parquet")
    assert len(out) == 4 and seen.count(f"/{AD_PATH}.90000002.html") == 2
    assert not (tmp_path / "listings" / "partial" / "rows.parquet").exists()

    # a block that does not go away: partial snapshot, exit code 3, the next run continues
    pages.update(_site([[90000001, 90000006, 90000007, 90000008]], total=4))
    blocked[f"/{AD_PATH}.90000007.html"] = 99
    with pytest.raises(crawl.PartialCrawl) as err:
        crawl.run(cfg, client=client)
    partial = gpd.read_parquet(err.value.snapshot / "listings.parquet")
    assert "wg_gesucht:90000007" not in set(partial["listing_id"])
    rows = pd.read_parquet(tmp_path / "listings" / "partial" / "rows.parquet")
    assert "wg_gesucht:90000007" not in set(rows["listing_id"])
    blocked.clear()
    seen.clear()
    final = gpd.read_parquet(crawl.run(cfg, client=client) / "listings.parquet")
    fetched = [u for u in seen if u.startswith(f"/{AD_PATH}.")]
    # 6 was fetched before the block; 7 was blocked and 8 not reached: only those two now
    assert fetched == [f"/{AD_PATH}.90000007.html", f"/{AD_PATH}.90000008.html"]
    assert "without 2 new ads" in str(err.value)
    assert {"wg_gesucht:90000006", "wg_gesucht:90000007", "wg_gesucht:90000008"} <= set(
        final["listing_id"]
    )


def test_network_errors_are_retried_gone_ads_skipped_then_a_partial_snapshot(
    tmp_path, monkeypatch
) -> None:
    monkeypatch.setattr(crawl.time, "sleep", lambda s: None)
    cfg = _cfg(tmp_path)
    lst = cfg.listings.model_copy(update={"max_search_pages": None, "network_retries": 2})
    cfg = cfg.model_copy(update={"listings": lst})
    _run_dir(tmp_path)
    pages = _site([[90000001, 90000002, 90000003, 90000004]], total=4)
    timeouts = {f"/{AD_PATH}.90000002.html": 2}  # two timeouts, then the page
    gone = {f"/{AD_PATH}.90000003.html"}  # taken down after the search

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if timeouts.get(path, 0) > 0:
            timeouts[path] -= 1
            raise httpx.ReadTimeout("timed out", request=request)
        if path in gone:
            return httpx.Response(404, text="")
        return httpx.Response(200, text=pages.get(path, ""))

    client = httpx.Client(base_url=lst.base_url, transport=httpx.MockTransport(handler))
    out = gpd.read_parquet(crawl.run(cfg, client=client) / "listings.parquet")
    ids = set(out["listing_id"])
    assert {"wg_gesucht:90000002", "wg_gesucht:90000004"} <= ids
    assert "wg_gesucht:90000003" not in ids

    # the network stays down: the ads so far are a partial snapshot (exit code 3), not lost
    pages.update(_site([[90000001, 90000006, 90000007]], total=3))
    timeouts[f"/{AD_PATH}.90000007.html"] = 99
    with pytest.raises(crawl.PartialCrawl) as err:
        crawl.run(cfg, client=client)
    partial = gpd.read_parquet(err.value.snapshot / "listings.parquet")
    assert "wg_gesucht:90000006" in set(partial["listing_id"])
    assert "timed out" in str(err.value) and "without 1 new ads" in str(err.value)
