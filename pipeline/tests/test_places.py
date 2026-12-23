"""Place details crawl (notes N38): parsing, matching, resuming and the preview, without network.

The search answer below is synthetic: it only has the shape the parser reads (no recorded data
of the source in the repository).
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import geopandas as gpd
import pandas as pd
import pytest
from shapely.geometry import Point

from reach_pipeline.places import crawl, preview
from reach_pipeline.places.base import hours_text, hours_to_osm
from reach_pipeline.places.google import Blocked, parse_places, resized


def _place(name: str, lat: float, lon: float, rating: float, reviews: int) -> list:
    data: list = [None] * 210
    data[4] = [None] * 7 + [rating, reviews]
    data[7] = ["https://example.org/"]
    data[9] = [None, None, lat, lon]
    data[11] = name
    data[39] = "Teststraße 1, 72074 Tübingen"
    data[78] = "place-1"
    monday = ["Montag", 1, None, [["8–20 Uhr", [[8], [20]]]]]
    saturday = ["Samstag", 6, None, [["8–14 Uhr", [[8], [14, 30]]]]]
    sunday = ["Sonntag", 7, None, [["Geschlossen"]]]
    data[203] = [[monday, saturday, sunday]]
    data[13] = ["Supermarkt", "Lebensmittelgeschäft"]
    data[175] = [None, None, None, [5, 3, 12, 30, 70]]
    data[34] = [None] * 4 + [[None] * 4 + ["Dauerhaft geschlossen"]]
    data[72] = [[[None] * 6 + [["https://lh5.example/p/abc=w163-h92-k-no", None, [163, 92]]]]]
    return data


def payload(*places: list) -> str:
    return ")]}'\n" + json.dumps([None, [[None, places[0]], *[[None, p] for p in places[1:]]]])


def test_parse_reads_name_point_rating_hours_photos() -> None:
    (place,) = parse_places(payload(_place("Markt am Test", 48.52, 9.05, 4.4, 120)), photo_limit=2)
    assert place.name == "Markt am Test"
    assert (place.lat, place.lon) == (48.52, 9.05)
    assert (place.rating, place.review_count) == (4.4, 120)
    assert place.rating_counts == (5, 3, 12, 30, 70)  # 1 to 5 stars
    assert place.hours == {0: [("08:00", "20:00")], 5: [("08:00", "14:30")]}
    assert place.website == "https://example.org/"
    assert [p.url for p in place.photos] == ["https://lh5.example/p/abc=w163-h92-k-no"]
    assert place.categories == ["Supermarkt", "Lebensmittelgeschäft"]
    assert place.business_status == "Dauerhaft geschlossen"


def test_parse_rejects_a_page_that_is_not_data() -> None:
    with pytest.raises(Exception, match="unexpected answer"):
        parse_places("<html>consent</html>")


def test_blocked_is_an_external_error_the_crawl_stops_on() -> None:
    assert issubclass(Blocked, Exception)


def test_hours_in_osm_syntax_and_as_text() -> None:
    hours = {d: [("08:00", "20:00")] for d in range(5)} | {5: [("08:00", "14:00")]}
    assert hours_to_osm(hours) == "Mo-Fr 08:00-20:00; Sa 08:00-14:00"
    assert hours_text(hours, german=True) == "Mo–Fr 08:00–20:00, Sa 08:00–14:00"
    assert hours_to_osm({}) is None


def test_resized_photo_url() -> None:
    assert resized("https://x/p=w163-h92-k-no", 640, 360) == "https://x/p=w640-h360-k-no"
    assert resized("https://x/p", 640, 360) == "https://x/p=w640-h360-k-no"
    assert resized("https://x/p-g=k-no", 640, 360) == "https://x/p-g=w640-h360-k-no"
    view = "-pi-0.98-ya209-ro-0-fo100"  # Street View: the direction of view stays
    assert resized(f"https://x/p=w211-h120-k-no{view}", 640, 360).endswith(f"=w640-h360-k-no{view}")


def test_name_matching_needs_a_shared_word() -> None:
    assert crawl.name_matches("EDEKA Schöck", "EDEKA Schöck Tübingen")
    assert not crawl.name_matches("Lidl", "Aldi Süd")  # short words say nothing
    assert not crawl.name_matches("Stadtbibliothek", "Universitätsbibliothek")
    assert crawl.name_matches("dm", "dm-drogerie markt")  # a name of short words only


def test_common_words_and_word_starts_are_weak_matches() -> None:
    generic = frozenset({"praxis", "kirche"})
    assert crawl.name_matches("Praxis Dr. Muster", "Praxis Dr. Beispiel", generic) == "common"
    assert crawl.name_matches("Praxis", "Praxis Dr. Beispiel", generic) == "weak"
    assert crawl.name_matches("Praxis Dr. Muster", "Dr. med. Muster", generic) == "strong"
    assert crawl.name_matches("AugenOperationsZentrum", "Augenkompetenz Zentrum") == "weak"


def _run(tmp_path: Path) -> Path:
    vdir = tmp_path / "runs" / "20261130T000000Z" / "validate"
    vdir.mkdir(parents=True)
    dest = gpd.GeoDataFrame(
        {
            "destination_id": ["park:1", "park:1", "grocery:2", "doctor:3"],
            "destination_type": ["park", "park", "grocery", "doctor"],
            "name": ["Anlagenpark", "Anlagenpark", "EDEKA Schöck", None],
        },
        geometry=[Point(503000, 5373000)] * 4,
        crs=crawl.CRS,
    )
    dest.to_parquet(vdir / "destinations.parquet")
    return vdir


def test_wanted_asks_once_per_place_also_without_a_name(tmp_path: Path) -> None:
    vdir = _run(tmp_path)
    places = crawl.wanted(None, vdir, None)  # type: ignore[arg-type]
    assert list(places["destination_id"]) == ["park:1", "grocery:2", "doctor:3"]
    assert places.set_index("destination_id").loc["doctor:3", "name"] == ""


def test_earlier_snapshots_are_known_newest_first(tmp_path: Path) -> None:
    for snap, status in (("20261127T000000Z", "no_match"), ("20261130T000000Z", "matched")):
        (tmp_path / snap).mkdir()
        rows = [{"destination_id": "park:1", "status": status}]
        crawl.write(tmp_path / snap, rows, [])
    (tmp_path / "20261128T000000Z").mkdir()
    crawl.write(tmp_path / "20261128T000000Z", [{"destination_id": "grocery:2"}], [])
    known = crawl.previous(tmp_path)
    assert known is not None
    assert set(known["destination_id"]) == {"park:1", "grocery:2"}
    assert known.set_index("destination_id").loc["park:1", "status"] == "matched"


def test_preview_page_lists_ours_next_to_the_source(tmp_path: Path) -> None:
    vdir = _run(tmp_path)
    table = preview.ours(vdir).merge(
        pd.DataFrame(
            [
                {
                    "destination_id": "grocery:2",
                    "name": "EDEKA Schöck <b>",
                    "address": "Teststraße 1",
                    "rating": 4.4,
                    "review_count": 120,
                    "opening_hours": "Mo-Sa 08:00-20:00",
                    "website": "https://example.org/",
                    "match_distance_m": 12.0,
                    "status": "matched",
                }
            ]
        ),
        on="destination_id",
        how="left",
    )
    html = preview.page(table, {"grocery:2": ["photos/grocery_2_0.jpg"]})
    assert "EDEKA Schöck &lt;b&gt;" in html  # the source's text is escaped
    assert "★★★★☆ 4.4 (120)" in html
    assert 'src="photos/grocery_2_0.jpg"' in html
    assert 'data-status="not_asked"' in html  # the park was not asked yet


def test_publish_takes_the_newest_answer_and_only_its_photos(tmp_path: Path) -> None:
    from reach_pipeline.places import publish

    def snap(name: str, rows: list[dict], photos: list[dict]) -> None:
        (tmp_path / name).mkdir()
        crawl.write(tmp_path / name, rows, photos)

    base = {"provider": "google_maps", "fetched_at": "2026-11-30T12:00:00+00:00"}
    snap(
        "20261130T100000Z",
        [
            base | {"destination_id": "grocery:2", "status": "matched", "rating": 3.0},
            base
            | {
                "destination_id": "park:1",
                "status": "matched",
                "rating": 4.0,
                "review_count": 437.0,
            },
        ],
        [
            {
                "destination_id": "grocery:2",
                "photo_index": 0,
                "content_type": "image/jpeg",
                "bytes": b"old",
                "source_url": "x",
            }
        ],
    )
    snap(
        "20261130T120000Z",
        [
            base
            | {
                "destination_id": "grocery:2",
                "status": "matched",
                "rating": 4.5,
                "opening_hours": "Mo-Sa 08:00-20:00",
            },
            base | {"destination_id": "doctor:3", "status": "no_match"},
            base | {"destination_id": "park:1", "status": "failed"},
        ],
        [],
    )
    ids = pd.DataFrame(
        {
            "destination_id": ["grocery:2", "park:1", "doctor:3"],
            "destination_type": ["grocery", "park", "doctor"],
        }
    )
    media, photos = publish.read(tmp_path, ids, {"grocery": (0, 18 * 60)})
    m = media.set_index("destination_id")
    assert set(m.index) == {"grocery:2", "park:1"}  # no_match stays out
    assert m.loc["park:1", "rating"] == 4.0  # a newer failed search keeps the older answer
    assert m.loc["grocery:2", "rating"] == 4.5  # newest answer wins
    assert bool(m.loc["grocery:2", "open_in_window"]) is True  # Monday 18:00
    assert photos.empty  # the old photo belongs to the old answer
    assert str(media["review_count"].dtype) == "Int64" and m.loc["park:1", "review_count"] == 437
    assert publish.read(tmp_path / "none", ids, {})[0].empty


REPO = Path(__file__).resolve().parents[2]


def test_search_text_of_places_with_and_without_a_name() -> None:
    from types import SimpleNamespace

    from reach_pipeline.config import load_config

    cfg = load_config(REPO / "config" / "config.yaml")
    row = SimpleNamespace(name="EDEKA Schöck", destination_type="grocery", label=None)
    assert crawl.query_of(cfg, row, None) == "EDEKA Schöck, Tübingen"
    pitch = SimpleNamespace(name="", destination_type="sport", label="tennis")
    assert crawl.query_of(cfg, pitch, "Wilhelmstraße") == "Tennis Wilhelmstraße, Tübingen"
    park = SimpleNamespace(name="", destination_type="park", label=float("nan"))
    assert crawl.query_of(cfg, park, "Neckarhalde") == "Park Neckarhalde, Tübingen"
    assert crawl.query_of(cfg, park, None) is None  # nothing to search for


def test_choose_checks_name_distance_and_category() -> None:
    from types import SimpleNamespace

    from reach_pipeline.config import PlaceMedia
    from reach_pipeline.places.base import PlaceDetails

    media = PlaceMedia(
        user_agent="test",
        categories={"grocery": ["Supermarkt"], "sport:tennis": ["Tennis"]},
    )
    lon, lat = crawl.TO_PROJECTION.transform(503000, 5373000, direction="INVERSE")

    def cand(name: str, cats: list[str], east_m: float = 0.0) -> PlaceDetails:
        x, y = crawl.TO_PROJECTION.transform(503000 + east_m, 5373000, direction="INVERSE")
        return PlaceDetails(provider="google_maps", name=name, lon=x, lat=y, categories=cats)

    point = Point(503000, 5373000)
    shop = SimpleNamespace(
        name="EDEKA Schöck", destination_type="grocery", label=None, geometry=point
    )
    assert crawl.choose(shop, [cand("EDEKA Schöck", ["Bäckerei"])], media)[2] == "category_mismatch"
    d, best, status = crawl.choose(
        shop,
        [cand("EDEKA Schöck Café", ["Café"], 5), cand("EDEKA Schöck", ["Supermarkt"], 40)],
        media,
    )
    assert status == "matched" and best.categories == ["Supermarkt"] and round(d) == 40
    pitch = SimpleNamespace(name="", destination_type="sport", label="tennis", geometry=point)
    assert crawl.choose(pitch, [cand("TC Blau-Weiß", ["Tennisclub"], 60)], media)[2] == "matched"
    assert crawl.choose(pitch, [cand("TC Blau-Weiß", ["Tennisclub"], 90)], media)[2] == "no_match"
    # a type without category words (a new one): only very close places count
    new = SimpleNamespace(name="", destination_type="bakery", label=None, geometry=point)
    assert crawl.choose(new, [cand("Bäcker Gehr", [], 30)], media)[2] == "matched"
    assert crawl.choose(new, [cand("Bäcker Gehr", [], 50)], media)[2] == "no_match"


def test_run_searches_named_and_unnamed_places_of_every_type(tmp_path: Path) -> None:
    from reach_pipeline.config import load_config
    from reach_pipeline.places.base import PlaceDetails

    cfg = load_config(REPO / "config" / "config.yaml")
    media = cfg.place_media.model_copy(update={"enabled": True, "photos_per_destination": 0})
    cfg = cfg.model_copy(update={"data_dir": tmp_path, "place_media": media})
    vdir = _run(tmp_path)
    gpd.GeoDataFrame(
        {"street": ["Teststraße"]}, geometry=[Point(503010, 5373000)], crs=crawl.CRS
    ).to_parquet(vdir / "addresses.parquet")
    lon, lat = crawl.TO_PROJECTION.transform(503000, 5373000, direction="INVERSE")

    class Fake:
        requests = 0
        asked: list[str] = []

        def search(self, query: str, photo_limit: int = 0, near=None) -> list[PlaceDetails]:
            self.asked.append(query)
            return [
                PlaceDetails(
                    provider="google_maps",
                    name="EDEKA Schöck",
                    lon=lon,
                    lat=lat,
                    categories=["Supermarkt"],
                ),
                PlaceDetails(
                    provider="google_maps",
                    name="Praxis Dr. Test",
                    lon=lon,
                    lat=lat,
                    categories=["Allgemeinarzt"],
                ),
            ]

    fake = Fake()
    out = crawl.run(cfg, client=fake)  # type: ignore[arg-type]
    # on the map around the point first; "name, city" only when that found nothing
    assert fake.asked == ["Anlagenpark", "Anlagenpark, Tübingen", "EDEKA Schöck", "Arztpraxis"]
    rows = pd.read_parquet(out / "places.parquet").set_index("destination_id")
    assert rows.loc["grocery:2", "status"] == "matched"
    assert rows.loc["grocery:2", "categories"] == "Supermarkt"
    assert rows.loc["doctor:3", "status"] == "matched"  # no name: category and 0 m distance
    assert rows.loc["park:1", "status"] == "no_match"


def test_failed_searches_are_asked_again_and_a_run_of_failures_stops(tmp_path: Path) -> None:
    from reach_pipeline.config import load_config
    from reach_pipeline.errors import ExternalError

    cfg = load_config(REPO / "config" / "config.yaml")
    media = cfg.place_media.model_copy(
        update={
            "enabled": True,
            "photos_per_destination": 0,
            "max_consecutive_failures": 1,
            "max_pauses": 0,
        }
    )
    cfg = cfg.model_copy(update={"data_dir": tmp_path, "place_media": media})
    _run(tmp_path)

    class Failing:
        requests = 0
        asked: list[str] = []

        def search(self, query: str, photo_limit: int = 0, near=None) -> list:
            self.asked.append(query)
            raise ExternalError("places: unexpected answer from Google")

    with pytest.raises(ExternalError, match="2 searches in a row failed"):
        crawl.run(cfg, client=Failing())  # type: ignore[arg-type]
    first = crawl.previous(tmp_path / "places")
    assert first is not None and set(first["status"]) == {"failed"}  # written, not lost

    class Empty:
        requests = 0
        asked: list[str] = []

        def search(self, query: str, photo_limit: int = 0, near=None) -> list:
            self.asked.append(query)
            return []

    again = Empty()
    crawl.run(cfg, client=again)  # type: ignore[arg-type]
    assert "Anlagenpark, Tübingen" in again.asked  # the failed place is asked again


def test_publish_inputs_list_every_snapshot_file(tmp_path: Path) -> None:
    from reach_pipeline.places import publish

    for name in ("20261130T100000Z", "20261130T120000Z"):
        (tmp_path / name).mkdir()
        crawl.write(tmp_path / name, [{"destination_id": "park:1", "status": "matched"}], [])
    (tmp_path / "preview").mkdir()
    names = [f"{p.parent.name}/{p.name}" for p in publish.snapshot_files(tmp_path)]
    assert [n for n in names if n.endswith("places.parquet")] == [
        "20261130T100000Z/places.parquet",
        "20261130T120000Z/places.parquet",
    ]
    assert not any(n.startswith("preview") for n in names)


def test_a_run_of_failures_pauses_then_goes_on(tmp_path: Path) -> None:
    from reach_pipeline.config import load_config
    from reach_pipeline.errors import ExternalError

    cfg = load_config(REPO / "config" / "config.yaml")
    media = cfg.place_media.model_copy(
        update={
            "enabled": True,
            "photos_per_destination": 0,
            "max_consecutive_failures": 1,
            "failure_pause_s": 60,
            "max_pauses": 1,
        }
    )
    cfg = cfg.model_copy(update={"data_dir": tmp_path, "place_media": media})
    _run(tmp_path)

    class FailTwice:
        requests = 0
        asked: list[str] = []

        def search(self, query: str, photo_limit: int = 0, near=None) -> list:
            self.asked.append(query)
            if len(self.asked) <= 4:  # two places, two searches each
                raise ExternalError("places: unexpected answer from Google")
            return []

    waits: list[float] = []
    client = FailTwice()
    out = crawl.run(cfg, client=client, sleep=waits.append)  # type: ignore[arg-type]
    assert waits == [60]  # one pause, then on instead of stopping
    rows = pd.read_parquet(out / "places.parquet").set_index("destination_id")
    assert list(rows["status"]) == ["failed", "failed", "no_match"]  # the run reached the end


def test_since_leaves_out_older_snapshots(tmp_path: Path) -> None:
    for snap, status in (("20261127T000000Z", "no_match"), ("20261130T181512Z", "matched")):
        (tmp_path / snap).mkdir()
        crawl.write(tmp_path / snap, [{"destination_id": f"park:{snap[:8]}", "status": status}], [])
    known = crawl.previous(tmp_path, since="20261130T181512Z")
    assert known is not None and list(known["destination_id"]) == ["park:20261130"]
    assert len(crawl.previous(tmp_path)) == 2  # type: ignore[arg-type]


def test_search_tries_the_data_twice_then_gives_up(monkeypatch: pytest.MonkeyPatch) -> None:
    from reach_pipeline.errors import ExternalError
    from reach_pipeline.places import google

    calls: list[str | None] = []

    def fake_get(self, url: str, headers=None, expect: str | None = None) -> str:  # noqa: ANN001
        calls.append(expect)
        if expect is None:
            return '<a href="/search?tbm=map&amp;q=x">'
        raise ExternalError("places: unexpected answer from Google (application/octet-stream)")

    monkeypatch.setattr(google.GoogleMaps, "_get", fake_get)
    monkeypatch.setattr(google, "SEARCH_LINK", re.compile(r'href="(/search[^"]*)"'))
    with (
        google.GoogleMaps(retry_pause_s=0) as client,
        pytest.raises(ExternalError, match="2 tries"),
    ):
        client.search("Test, Tübingen")
    assert calls == [None, google.XSSI, google.XSSI]  # the page once, the data twice


def _shop(**kw):  # noqa: ANN003, ANN202
    from reach_pipeline.places.base import PlaceDetails

    lon, lat = crawl.TO_PROJECTION.transform(503000, 5373000, direction="INVERSE")
    base = {"provider": "google_maps", "name": "EDEKA Schöck", "lon": lon, "lat": lat}
    base |= {"place_id": "ChIJ1", "rating": 4.4, "categories": ["Supermarkt"]}
    return PlaceDetails(**(base | kw))


def _shop_row():  # noqa: ANN202
    from types import SimpleNamespace

    return SimpleNamespace(
        destination_id="grocery:2",
        name="EDEKA Schöck",
        destination_type="grocery",
        label=None,
        geometry=Point(503000, 5373000),
    )


def test_reviews_per_star_come_from_a_second_search_for_the_same_place() -> None:
    from reach_pipeline.config import load_config
    from reach_pipeline.errors import ExternalError

    cfg = load_config(REPO / "config" / "config.yaml")

    class Client:
        def __init__(self, exact: object) -> None:
            self.exact, self.asked = exact, []

        def search(self, query: str, photo_limit: int = 0, near=None) -> list:  # noqa: ANN001
            self.asked.append((query, near is not None))
            if near is not None:
                return [_shop(address="Teststraße 1")]
            if isinstance(self.exact, Exception):
                raise self.exact
            return self.exact  # type: ignore[return-value]

    def ask(exact: object):  # noqa: ANN202
        client = Client(exact)
        return client, crawl.look_up(client, cfg, _shop_row(), "x", cfg.place_media)  # type: ignore[arg-type]

    client, (_, place, status, complete) = ask([_shop(rating_counts=(1, 0, 2, 5, 9))])
    assert client.asked == [("EDEKA Schöck", True), ("EDEKA Schöck, Teststraße 1", False)]
    assert (status, complete) == ("matched", True) and place.rating_counts == (1, 0, 2, 5, 9)
    # another branch of the chain: its stars are not ours
    _, (_, place, _, complete) = ask([_shop(place_id="ChIJ2", rating_counts=(1, 1, 1, 1, 1))])
    assert place.rating_counts is None and complete is True
    # no readable answer: the place stays, the next run asks again
    _, (_, place, status, complete) = ask(ExternalError("binary"))
    assert place is not None and (status, complete) == ("matched", False)


def test_the_same_photo_under_two_urls_is_kept_once() -> None:
    from types import SimpleNamespace

    from reach_pipeline.config import load_config
    from reach_pipeline.places.base import Photo

    media = load_config(REPO / "config" / "config.yaml").place_media
    content = {"a": b"one", "b": b"one", "c": b"two"}

    def get(url: str) -> SimpleNamespace:
        data = content[url.split("/")[-1].split("=")[0]]
        return SimpleNamespace(status_code=200, content=data, headers={})

    place = _shop(photos=[Photo(f"https://x/{k}") for k in content])
    client = SimpleNamespace(client=SimpleNamespace(get=get))
    kept = crawl.download_photos(client, place, media)  # type: ignore[arg-type]
    assert [data for _, _, data in kept] == [b"one", b"two"]


def test_publish_writes_reviews_per_star_and_drops_repeated_photos(tmp_path: Path) -> None:
    from reach_pipeline.places import publish

    row = {
        "destination_id": "grocery:2",
        "status": "matched",
        "provider": "google_maps",
        "fetched_at": "2026-12-23T12:00:00+00:00",
    }
    photo = {"destination_id": "grocery:2", "content_type": "image/jpeg", "source_url": "x"}
    (tmp_path / "20261223T120000Z").mkdir()
    crawl.write(
        tmp_path / "20261223T120000Z",
        [
            row | {"rating_counts": [5, 3, 12, 30, 70]},
            row | {"destination_id": "park:1", "rating_counts": None},
        ],
        [photo | {"photo_index": i, "bytes": b} for i, b in enumerate((b"one", b"one", b"two"))],
    )
    ids = pd.DataFrame(
        {"destination_id": ["grocery:2", "park:1"], "destination_type": ["grocery", "park"]}
    )
    media, photos = publish.read(tmp_path, ids, {})
    counts = media.set_index("destination_id")["rating_counts"]
    assert counts["grocery:2"] == "{5,3,12,30,70}" and counts["park:1"] is None
    # the API builds the photo paths from the count: indexes without a gap
    assert list(photos["photo_index"]) == [0, 1] and list(photos["bytes"]) == [b"one", b"two"]


def test_a_doctor_never_gets_the_rating_of_another_one_in_the_same_house() -> None:
    from reach_pipeline.config import load_config

    media = load_config(REPO / "config" / "config.yaml").place_media
    row = _shop_row()
    row.destination_type, row.name = "doctor", "Dipl.-Psych. Muster"
    other = _shop(name="Dipl.-Psych. Beispiel", categories=["Psychotherapeut/in"])
    assert crawl.choose(row, [other], media)[2] == "no_match"
    same = _shop(name="Frau Muster", categories=["Psychotherapeut/in"])
    assert crawl.choose(row, [other, same], media)[1].name == "Frau Muster"


def test_preview_shows_only_the_photos_publish_would_load(tmp_path: Path) -> None:
    base = {"destination_id": "grocery:2", "provider": "google_maps", "fetched_at": "2026-12-23"}
    photo = {"destination_id": "grocery:2", "content_type": "image/jpeg", "source_url": "x"}
    for snap, status, data in (
        ("20261201T000000Z", "matched", b"old"),
        ("20261223T000000Z", "no_match", b""),
    ):
        (tmp_path / snap).mkdir()
        rows = [photo | {"photo_index": 0, "bytes": data}] if data else []
        crawl.write(tmp_path / snap, [base | {"status": status}], rows)
    ids = pd.DataFrame({"destination_id": ["grocery:2"], "destination_type": ["grocery"]})
    assert preview.photos_of(tmp_path, tmp_path / "preview", ids) == {}  # the match was withdrawn
