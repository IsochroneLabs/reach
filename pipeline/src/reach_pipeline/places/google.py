"""Google Maps as a place source (notes N38): rating, opening hours and photos of a place.

How it works (all of it is Google's own web front end, no key, no account):

1. `GET https://www.google.com/maps?q=<query>` returns the page of a place search. The page
   carries the link of the data request the page itself would make:
   `<link href="/search?tbm=map&...&pb=...">`.
2. That link returns the places of the search as JSON (`)]}'` followed by an array). Every
   place holds its name, its coordinates, its rating, its number of reviews, its opening hours
   for the week, its website and its photos (the URLs of the photo CDN).

The structure of that JSON is Google's and changes without notice: everything is read
defensively, and a place without the fields we need is skipped instead of guessed. The tests
parse a synthetic answer of the same shape (no recorded Google data in the repository).

**This breaks Google's terms; the photos are not ours.** It is the local preview
provider Juju asked for (notes N38); it stays switched off in the config and out of the
production refresh until there is a permission or an API key.
"""

from __future__ import annotations

import html
import json
import logging
import re
import time
from urllib.parse import quote

import httpx

from reach_pipeline.errors import ExternalError
from reach_pipeline.places.base import Photo, PlaceDetails

log = logging.getLogger(__name__)

MAPS_URL = "https://www.google.com/maps"
HOST = "https://www.google.com"
# the data request the search page itself makes
SEARCH_LINK = re.compile(r'<link href="(/search\?tbm=map[^"]+)"')
XSSI = ")]}'"
# the size of a photo in the CDN URL (the last `=w163-h92-k-no`, on some photos only `=k-no`);
# replaced for our own size. Street View pictures go on with the direction of view
# (`-pi-0.98-ya209-ro-0-fo100`), which has to stay.
SIZE_SUFFIX = re.compile(r"=(?:w\d+-h\d+(?:-[a-z]+)*|k-no)(?=-pi-|$)")
BLOCKED = re.compile(r"unusual traffic|captcha|Sicherheitsabfrage|Zugriff verweigert", re.I)
CONSENT_COOKIE = "CONSENT=YES+cb.20210328-17-p0.en+FX+667"
DEFAULT_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "de-DE,de;q=0.9,en;q=0.8",
    # Google answers the data requests to a plain client compressed and without saying so;
    # asking for gzip keeps the answer readable.
    "Accept-Encoding": "gzip",
    "Cookie": CONSENT_COOKIE,
}


class Blocked(ExternalError):
    """Google blocked us (captcha, 403, 429): the crawl stops, it does not try to get around it."""


def resized(url: str, width: int, height: int) -> str:
    """The photo URL in our own size: the CDN takes the size as the last part of the URL."""
    size = f"=w{width}-h{height}-k-no"
    return SIZE_SUFFIX.sub(size, url) if SIZE_SUFFIX.search(url) else url + size


def _at(items: list, index: int, default=None):
    """`items[index]` if it is there; the payload changes, so nothing may raise."""
    if isinstance(items, list) and 0 <= index < len(items):
        return items[index]
    return default


def _hours(entry: list) -> dict[int, list[tuple[str, str]]]:
    """The opening hours of the week: the place entry holds one list per weekday.

    A day is `[name, number (1 = Monday), date, periods, …]`; a period is
    `["11:15–14:00", [[11, 15], [14, 0]]]` or `["Geschlossen"]`.
    """
    week = _at(entry, 203)
    out: dict[int, list[tuple[str, str]]] = {}
    if not isinstance(week, list):
        return out
    days = week[0] if isinstance(week[0], list) else []
    for day in days:
        if not isinstance(day, list) or len(day) < 4:
            continue
        number = day[1]
        if not isinstance(number, int) or not 1 <= number <= 7:
            continue
        spans: list[tuple[str, str]] = []
        for period in day[3] or []:
            if not isinstance(period, list) or not period:
                continue
            times = _at(period, 1)
            if not isinstance(times, list) or len(times) < 2:
                continue
            start, end = times[0], times[1]
            if not (isinstance(start, list) and isinstance(end, list)):
                continue
            spans.append((_hhmm(start), _hhmm(end)))
        if spans:
            out[number - 1] = spans
    return out


def _hhmm(value: list) -> str:
    """`[11, 15]` or `[11]` (hours only) as `HH:MM`."""
    try:
        hour = int(value[0])
        minute = int(value[1]) if len(value) > 1 else 0
    except (TypeError, ValueError, IndexError):
        return "00:00"
    return f"{hour % 24:02d}:{minute % 60:02d}"


def _photos(data: list, limit: int) -> list[Photo]:
    """The photos of the place.

    The place data holds them in two lists: the "hero" image (which may be a Street View
    thumbnail, not a photo of the place) and the photos of the place itself. Only the photos
    of the photo CDN are kept, and every URL only once. Both lists often hold the same photo
    under two URLs; the crawl drops those by their content. Landscape photos come first: the card
    is wider than high.
    """
    photos: list[Photo] = []
    seen: set[str] = set()
    for container in (37, 72):
        group = _at(data, container)
        if not isinstance(group, list) or not group:
            continue
        items = group[0] if isinstance(group[0], list) else []
        for item in items:
            info = _at(item, 6)
            if not isinstance(info, list) or not info:
                continue
            url = info[0]
            if not isinstance(url, str) or not url.startswith("http"):
                continue
            if "streetviewpixels" in url or "AAAAAAAA" in url or url in seen:
                continue
            size = info[2] if len(info) > 2 else None
            width = size[0] if isinstance(size, list) and len(size) > 0 else None
            height = size[1] if isinstance(size, list) and len(size) > 1 else None
            seen.add(url)
            photos.append(Photo(url=url, width=width, height=height))
    photos.sort(key=lambda p: (p.width or 0) < (p.height or 0))  # stable: landscape first
    return photos[:limit]


def _rating_counts(data: list) -> tuple[int, ...] | None:
    """Reviews with 1, 2, 3, 4 and 5 stars at [175][3]; Google sends them only when the search
    has exactly one result (notes N52)."""
    counts = _at(_at(data, 175) or [], 3)
    if not isinstance(counts, list) or len(counts) != 5:
        return None
    if not all(isinstance(c, int) and c >= 0 for c in counts) or not sum(counts):
        return None
    return tuple(counts)


def _place_url(name: str, place_id: object) -> str:
    """The link to the place; with its id, as a chain has many places of the same name."""
    url = f"https://www.google.com/maps/search/?api=1&query={quote(name)}"
    if isinstance(place_id, str) and place_id.startswith("ChIJ"):
        url += f"&query_place_id={quote(place_id)}"
    return url


def _place(data: list) -> PlaceDetails | None:
    """One place of the search results; None if the data is not a place."""
    name = _at(data, 11)
    point = _at(data, 9)
    if not isinstance(name, str) or not isinstance(point, list) or len(point) < 4:
        return None
    try:
        lat, lon = float(point[2]), float(point[3])
    except (TypeError, ValueError):
        return None
    rating = _at(_at(data, 4) or [], 7)
    reviews = _at(_at(data, 4) or [], 8)
    website = _at(_at(data, 7) or [], 0)
    address = _at(data, 39)
    place_id = _at(data, 78)
    # categories and business status at the positions gosom/google-maps-scraper reads
    # (gmaps/entry.go, MIT): [13] the category list, [34][4][4] e.g. "Dauerhaft geschlossen"
    categories = _at(data, 13)
    status = _at(_at(_at(data, 34) or [], 4) or [], 4)
    return PlaceDetails(
        provider="google_maps",
        name=name,
        address=address if isinstance(address, str) else None,
        lat=lat,
        lon=lon,
        place_id=place_id if isinstance(place_id, str) else None,
        place_url=_place_url(name, place_id) if name else None,
        rating=float(rating) if isinstance(rating, (int, float)) else None,
        review_count=int(reviews) if isinstance(reviews, (int, float)) else None,
        rating_counts=_rating_counts(data),
        hours=_hours(data),
        website=website if isinstance(website, str) and website.startswith("http") else None,
        photos=[],
        categories=[c for c in categories if isinstance(c, str)]
        if isinstance(categories, list)
        else [],
        business_status=status if isinstance(status, str) and status else None,
    )


def _is_place_data(node: object) -> bool:
    """Does this array hold the data of a place (name, coordinates, rating, photos)?"""
    if not isinstance(node, list) or len(node) < 20:
        return False
    name = _at(node, 11)
    point = _at(node, 9)
    return (
        isinstance(name, str)
        and bool(name)
        and isinstance(point, list)
        and len(point) >= 4
        and isinstance(_at(node, 4), list)
    )


def _results(payload: list) -> list[list]:
    """The places of the payload.

    The search answers change their shape (the place data sits at a different index now and
    then), so the payload is searched for the arrays that hold a place.
    """
    found: list[list] = []
    stack = [payload]
    while stack:
        node = stack.pop()
        if not isinstance(node, list):
            continue
        if _is_place_data(node):
            found.append(node)
            continue  # the places nearby are inside a place; they are not results
        stack.extend(x for x in node if isinstance(x, list))
    return found


def parse_places(payload: str, photo_limit: int = 0) -> list[PlaceDetails]:
    """The places of a search answer."""
    text = payload.lstrip()
    if text.startswith(XSSI):
        text = text[len(XSSI) :].lstrip()
    if not text.startswith("["):
        raise ExternalError(f"places: unexpected answer from Google: {payload[:120]!r}")
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ExternalError(f"places: the answer of Google is not JSON: {exc}") from exc
    out: list[PlaceDetails] = []
    for place_data in _results(data):
        place = _place(place_data)
        if place is None:
            continue
        if photo_limit:
            place = PlaceDetails(**{**place.__dict__, "photos": _photos(place_data, photo_limit)})
        out.append(place)
    return out


class GoogleMaps:
    """Polite client for the search: one request at a time, a pause between two of them."""

    def __init__(
        self,
        *,
        interval_s: float = 1.5,
        timeout_s: float = 30.0,
        retries: int = 2,
        retry_pause_s: float = 10.0,
        user_agent: str | None = None,
        client: httpx.Client | None = None,
    ) -> None:
        headers = dict(DEFAULT_HEADERS)
        if user_agent:
            headers["User-Agent"] = user_agent
        self.client = client or httpx.Client(
            headers=headers, timeout=timeout_s, follow_redirects=True
        )
        self.interval_s = interval_s
        self.retries = retries
        self.retry_pause_s = retry_pause_s
        self.requests = 0
        self._last = 0.0

    def close(self) -> None:
        self.client.close()

    def __enter__(self) -> GoogleMaps:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def _get(
        self, url: str, headers: dict[str, str] | None = None, expect: str | None = None
    ) -> str:
        wait = self.interval_s - (time.monotonic() - self._last)
        if self._last and wait > 0:
            time.sleep(wait)
        try:
            response = self.client.get(url, headers=headers)
        except httpx.TransportError as exc:
            raise ExternalError(f"places: GET {url} failed: {exc}") from exc
        finally:
            self._last = time.monotonic()
            self.requests += 1
        if response.status_code in (403, 429):
            raise Blocked(f"places: blocked at {url} (HTTP {response.status_code}); stopping")
        if response.status_code != 200:
            raise ExternalError(f"places: GET {url} → HTTP {response.status_code}")
        if BLOCKED.search(response.text[:4000]):
            raise Blocked("places: Google asks for a captcha; stopping")
        if expect is not None and not response.text.lstrip().startswith(expect):
            # Google sends some answers in a binary format (application/octet-stream) instead of
            # the data; the same search gives the data a few minutes later.
            kind = response.headers.get("content-type")
            raise ExternalError(f"places: unexpected answer from Google ({kind})")
        return response.text

    def search(
        self, query: str, photo_limit: int = 0, near: tuple[float, float] | None = None
    ) -> list[PlaceDetails]:
        """The places Google answers for a query (name, address, …), with `near` (lon, lat) on a
        map centred there: finds the branch or the church around the corner (notes N52).

        Google answers some searches with a binary page instead of the data (notes N38). One
        more try after a pause, then the caller marks the place failed and a later run asks
        again: more tries cost a minute per place and did not bring the data.
        """
        if near is None:
            url = f"{MAPS_URL}?q={quote(query)}&hl=de&gl=de&ucbcb=1"
        else:
            lon, lat = near
            text = quote(query, safe="")
            url = f"{MAPS_URL}/search/{text}/@{lat:.6f},{lon:.6f},17z?hl=de&gl=de&ucbcb=1"
        page = self._get(url)
        link = SEARCH_LINK.search(page)
        if not link:
            raise ExternalError("places: the search page has no data link (layout changed?)")
        url = HOST + html.unescape(link.group(1))
        try:
            payload = self._get(url, expect=XSSI)
        except ExternalError:
            time.sleep(self.retry_pause_s)
            try:
                payload = self._get(url, expect=XSSI)
            except ExternalError as exc:
                raise ExternalError(
                    f"places: no answer for {query!r} after 2 tries: {exc}"
                ) from exc
        return parse_places(payload, photo_limit=photo_limit)
