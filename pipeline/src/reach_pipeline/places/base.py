"""What a place source tells us about a destination: photos, rating, opening hours.

One shape for every provider (`google.py` fills it); the crawl writes one row per destination
and one row per photo. The opening hours are kept twice: as the weekly spans (to answer "is it
open at the time of the trip window?") and in the OSM `opening_hours` syntax (to show them like
the OSM ones, notes N29/N38).
"""

from __future__ import annotations

from dataclasses import dataclass, field

DAYS = ("Mo", "Tu", "We", "Th", "Fr", "Sa", "Su")
DAYS_DE = ("Mo", "Di", "Mi", "Do", "Fr", "Sa", "So")


@dataclass(frozen=True)
class Photo:
    """One photo of a place: the URL at the source and its size there."""

    url: str
    width: int | None = None
    height: int | None = None


@dataclass(frozen=True)
class PlaceDetails:
    """What one provider says about one place."""

    provider: str
    name: str | None = None
    address: str | None = None
    lat: float = 0.0
    lon: float = 0.0
    place_id: str | None = None
    place_url: str | None = None
    rating: float | None = None
    review_count: int | None = None
    # number of reviews with 1, 2, 3, 4 and 5 stars (notes N52); None = the source did not say
    rating_counts: tuple[int, ...] | None = None
    # weekday (0 = Monday) → the spans of the day, e.g. {0: [("11:15", "14:00")]}
    hours: dict[int, list[tuple[str, str]]] = field(default_factory=dict)
    website: str | None = None
    photos: list[Photo] = field(default_factory=list)
    # the source's categories, e.g. ["Supermarkt"], and its business status if it says one
    # ("Dauerhaft geschlossen", "Vorübergehend geschlossen"), notes N40
    categories: list[str] = field(default_factory=list)
    business_status: str | None = None
    # the page the data came from (for the credit and for a manual check)
    source_url: str | None = None


def _days_with(hours: dict[int, list[tuple[str, str]]], spans: list[tuple[str, str]]) -> list[int]:
    return sorted(d for d, s in hours.items() if s == spans)


def _day_list(days: list[int]) -> str:
    """Weekdays as an OSM day list: `Mo-We,Fr` (ranges only for consecutive days)."""
    parts: list[str] = []
    start = prev = None
    for day in days:
        if start is None:
            start = prev = day
            continue
        if day == prev + 1:
            prev = day
            continue
        parts.append(_day_range(start, prev))
        start = prev = day
    if start is not None:
        parts.append(_day_range(start, prev))
    return ",".join(parts)


def _day_range(first: int, last: int) -> str:
    if first == last:
        return DAYS[first]
    return f"{DAYS[first]}-{DAYS[last]}"


def hours_to_osm(hours: dict[int, list[tuple[str, str]]]) -> str | None:
    """The weekly hours in the OSM `opening_hours` syntax, e.g. `Mo-Fr 11:15-14:00;Sa 11:15-14:00`.

    Days without hours are left out (the source did not say they are closed).
    """
    if not hours:
        return None
    groups: dict[tuple[tuple[str, str], ...], list[int]] = {}
    for day, spans in hours.items():
        groups.setdefault(tuple(spans), []).append(day)
    rules: list[str] = []
    for spans, days in sorted(groups.items(), key=lambda item: min(item[1])):
        if not spans:
            continue
        times = ",".join(f"{a}-{b}" for a, b in spans)
        rules.append(f"{_day_list(sorted(days))} {times}")
    return "; ".join(rules) if rules else None


def hours_text(hours: dict[int, list[tuple[str, str]]], *, german: bool = False) -> str | None:
    """The weekly hours as one line for the app, e.g. `Mo–Fr 11:15–14:00, Sa 11:15–14:00`."""
    if not hours:
        return None
    names = DAYS_DE if german else DAYS
    groups: dict[tuple[tuple[str, str], ...], list[int]] = {}
    for day, spans in hours.items():
        groups.setdefault(tuple(spans), []).append(day)
    parts: list[str] = []
    for spans, days in sorted(groups.items(), key=lambda item: min(item[1])):
        if not spans:
            continue
        times = ", ".join(f"{a}–{b}" for a, b in spans)
        day_text = names[min(days)] if len(days) == 1 else f"{names[min(days)]}–{names[max(days)]}"
        parts.append(f"{day_text} {times}")
    return ", ".join(parts) if parts else None
