"""Place details crawled from Google Maps on a trip (notes N40), without a database."""

from __future__ import annotations

from reach_api.pois import add_media


def test_media_adds_photos_rating_reviews_address_and_fills_missing_hours() -> None:
    trip = {"destination_id": "grocery:n1", "website": "https://osm.example/"}
    add_media(
        trip,
        {
            "rating": 4.36,
            "review_count": 120,
            "photos": 2,
            "address": "Teststraße 1, 72074 Tübingen",
            "place_url": "https://maps.example/?q=x",
            "website": "https://google.example/",
            "opening_hours": "Mo-Sa 08:00-20:00",
            "open_in_window": True,
            "categories": "Supermarkt; Lebensmittelgeschäft",
            "business_status": "Vorübergehend geschlossen",
        },
    )
    assert trip["rating"] == 4.4 and trip["review_count"] == 120
    assert trip["photos"] == ["/photos/grocery%3An1/0", "/photos/grocery%3An1/1"]
    assert trip["address"].startswith("Teststraße 1")
    assert trip["website"] == "https://osm.example/"  # OSM stays where it says something
    assert trip["opening_hours"] == "Mo-Sa 08:00-20:00" and trip["open_in_window"] is True
    assert trip["opening_hours_source"] == "google_maps"
    assert trip["category"] == "Supermarkt"
    assert trip["business_status"] == "Vorübergehend geschlossen"


def test_osm_hours_win_over_the_source() -> None:
    trip = {"destination_id": "mensa:n2", "opening_hours": "Mo-Fr 11:15-14:00"}
    add_media(trip, {"opening_hours": "Mo-Su 00:00-24:00", "open_in_window": False, "photos": 0})
    assert trip["opening_hours"] == "Mo-Fr 11:15-14:00"
    assert "open_in_window" not in trip and "photos" not in trip
    assert "opening_hours_source" not in trip


def _row(**kw):
    base = {
        "destination_type": "grocery",
        "name": None,
        "label": None,
        "src": 0,
        "lon": 9.05,
        "lat": 48.52,
        "rating": None,
        "photos": 0,
    }
    return base | kw


def test_places_merge_the_rows_of_one_place_and_take_the_crawled_one() -> None:
    from reach_api.pois import merge_places

    rows = [
        _row(destination_id="grocery:n1", name="Markt", opening_hours="Mo-Sa 08:00-20:00"),
        _row(
            destination_id="grocery:edeka:n1",
            label="edeka",
            src=1,
            rating=4.36,
            review_count=10,
            photos=2,
            address="Teststraße 1",
            categories="Supermarkt",
        ),
        _row(destination_id="grocery:organic:n1", label="organic", src=1),
        _row(
            destination_id="sport:football:w2",
            destination_type="sport",
            label="football",
            src=1,
            lon=9.06,
        ),
        _row(destination_id="park:w3", destination_type="park", lon=None, lat=None),
    ]
    out = {p["destination_id"]: p for p in merge_places(rows)}
    assert set(out) == {"grocery:edeka:n1", "sport:football:w2"}
    g = out["grocery:edeka:n1"]
    assert g["name"] == "Markt" and g["labels"] == ["edeka", "organic"]
    assert g["opening_hours"] == "Mo-Sa 08:00-20:00"  # OSM, from the plain row
    assert g["rating"] == 4.4 and g["photos"] == [
        "/photos/grocery%3Aedeka%3An1/0",
        "/photos/grocery%3Aedeka%3An1/1",
    ]
    assert g["category"] == "Supermarkt" and g["point"] == [9.05, 48.52]
    assert out["sport:football:w2"]["labels"] == ["football"]
    assert "rating" not in out["sport:football:w2"]


def test_places_query_leaves_out_missing_tables() -> None:
    from reach_api.pois import places_query

    assert "place_media" not in places_query(True, False)
    assert "destination_details" not in places_query(False, True)
    assert "place_photos" in places_query(True, True)


def test_an_unnamed_place_gets_the_source_name_a_named_one_keeps_its_own() -> None:
    from reach_api.pois import merge_places

    rows = [
        _row(destination_id="sport:athletics:n1", destination_type="sport", m_name="TSV Test"),
        _row(destination_id="grocery:n2", name="Markt", lon=9.06, m_name="Markt am Test"),
    ]
    by_id = {p["destination_id"]: p for p in merge_places(rows)}
    assert by_id["sport:athletics:n1"]["name"] is None
    assert by_id["sport:athletics:n1"]["source_name"] == "TSV Test"
    assert "source_name" not in by_id["grocery:n2"]
