"""Place details crawled from Google Maps on a trip (notes N38), without a database."""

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
