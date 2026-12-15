"""Geocoding of listing addresses against the run's address index (F4.5, methodology §8.1).

Order: exact house number → street midpoint → the ad's own map marker. The precision is stored
with the listing; `house` is exact, `street` and `marker` are marked approximate in the app.
"""

from __future__ import annotations

import logging
import re

import geopandas as gpd
import numpy as np
import pandas as pd

log = logging.getLogger(__name__)

CRS = "EPSG:25832"

_STREET_ABBR = (("straße", "str"), ("strasse", "str"), ("str.", "str"))


def norm_street(text: str | None) -> str | None:
    if not isinstance(text, str) or not text:
        return None
    t = text.lower().strip()
    for a, b in _STREET_ABBR:
        t = t.replace(a, b)
    return re.sub(r"[^a-z0-9äöüß]+", "", t) or None


def split_address(text: str | None) -> tuple[str | None, str | None]:
    """`Wilhelmstraße 5a` → (`wilhelmstr`, `5a`); no number → (street, None)."""
    if not isinstance(text, str) or not text:
        return None, None
    m = re.match(r"^\s*(.*?)\s+(\d+\s*[a-zA-Z]?)\s*$", text)
    if not m:
        return norm_street(text), None
    return norm_street(m.group(1)), m.group(2).replace(" ", "").lower()


def _norm_place(text: str | None) -> str:
    """Lower case, `ß` → `ss`, letters and digits only: `Dußlingen` ≡ `dusslingen`."""
    if not isinstance(text, str):
        return ""
    return re.sub(r"[^a-z0-9äöü]+", "", text.lower().replace("ß", "ss"))


def city_hint(district: str | None, cities: list[str], default: str) -> str:
    """The address-index city an ad's district text names (`Ammerbuch-Entringen` → `Ammerbuch`);
    the longest city name contained in the text wins, else `default` (the search city)."""
    d = _norm_place(district)
    hits = [c for c in cities if _norm_place(c) and _norm_place(c) in d]
    return max(hits, key=len) if hits else default


def clusters(xy: np.ndarray, link_m: float) -> np.ndarray:
    """Single-link clusters: points closer than `link_m` end up with the same label."""
    n = len(xy)
    near = np.hypot(xy[:, None, 0] - xy[None, :, 0], xy[:, None, 1] - xy[None, :, 1]) <= link_m
    label = np.full(n, -1)
    k = 0
    for i in range(n):
        if label[i] >= 0:
            continue
        stack = [i]
        label[i] = k
        while stack:
            for j in np.flatnonzero(near[stack.pop()] & (label < 0)):
                label[j] = k
                stack.append(j)
        k += 1
    return label


def _pick(
    xy: np.ndarray, marker: tuple[float, float] | None, link_m: float
) -> tuple[float, float] | None:
    """One point from the candidate addresses: their mean when they form one cluster; with
    several (the same street name in different places) the cluster nearest the ad's own marker;
    none when there is no marker to decide."""
    lab = clusters(xy, link_m)
    centres = np.array([xy[lab == k].mean(axis=0) for k in range(lab.max() + 1)])
    if len(centres) == 1:
        return float(centres[0, 0]), float(centres[0, 1])
    if marker is None:
        return None
    k = int(np.argmin(np.hypot(centres[:, 0] - marker[0], centres[:, 1] - marker[1])))
    return float(centres[k, 0]), float(centres[k, 1])


def geocode(
    listings: pd.DataFrame,
    addresses: gpd.GeoDataFrame,
    *,
    cluster_m: float = 300,
    max_marker_m: float = 1000,
    default_city: str = "Tübingen",
) -> gpd.GeoDataFrame:
    """Point and precision per listing: exact house number → `house`, street → `street`, else
    the ad's own map marker → `marker` (approximate), else none.

    Candidates are limited to the city the ad's district names (`city_hint`). Candidates more
    than `cluster_m` apart are different places with the same street name: the one nearest the
    ad's marker is taken, without a marker none. A point more than `max_marker_m` from the ad's
    own marker is not trusted: the marker is used instead (`marker`, approximate).
    """
    a = addresses.assign(
        _s=addresses["street"].map(norm_street),
        _h=addresses["housenumber"].astype(str).str.replace(" ", "").str.lower(),
        _c=addresses["city"].fillna("") if "city" in addresses else "",
        _x=addresses.geometry.x,
        _y=addresses.geometry.y,
    )
    cities = sorted(c for c in a["_c"].unique() if c)
    parts = listings["address_text"].map(split_address)
    a = a[a["_s"].isin(set(parts.str[0].dropna()))]
    by_street = {k: g for k, g in a.groupby("_s")}
    mk = pd.DataFrame(index=listings.index, columns=["x", "y"], dtype=float)
    has_m = listings["source_lat"].notna() & listings["source_lon"].notna()
    if has_m.any():
        pts = gpd.GeoSeries(
            gpd.points_from_xy(
                listings.loc[has_m, "source_lon"], listings.loc[has_m, "source_lat"]
            ),
            crs="EPSG:4326",
        ).to_crs(CRS)
        mk.loc[has_m, "x"] = pts.x.to_numpy()
        mk.loc[has_m, "y"] = pts.y.to_numpy()
    xy = pd.DataFrame(index=listings.index, columns=["x", "y"], dtype=float)
    precision = pd.Series(pd.NA, index=listings.index, dtype="object")
    n_far = n_ambiguous = 0
    districts = listings.get("district", pd.Series(None, index=listings.index))
    for i, (street, num), district in zip(listings.index, parts, districts, strict=True):
        marker = (mk.at[i, "x"], mk.at[i, "y"]) if has_m.at[i] else None
        g = by_street.get(street) if street else None
        point, kind = None, "street"
        if g is not None:
            city = city_hint(district, cities, default_city)
            g = g[(g["_c"] == city) | (g["_c"] == "")]
            exact = g[g["_h"] == num] if num else g.iloc[:0]
            kind, g = ("house", exact) if len(exact) else ("street", g)
            if len(g):
                point = _pick(g[["_x", "_y"]].to_numpy(), marker, cluster_m)
                n_ambiguous += point is None
        if (
            point is not None
            and marker is not None
            and np.hypot(point[0] - marker[0], point[1] - marker[1]) > max_marker_m
        ):
            point, n_far = None, n_far + 1
        if point is not None:
            xy.loc[i, ["x", "y"]] = point
            precision[i] = kind
        elif marker is not None:
            xy.loc[i, ["x", "y"]] = marker
            precision[i] = "marker"
    log.info(
        "geocode: %d too far from the ad's marker, %d ambiguous without marker", n_far, n_ambiguous
    )
    geom = gpd.points_from_xy(xy["x"], xy["y"])
    out = gpd.GeoDataFrame(listings.assign(geocode_precision=precision), geometry=geom, crs=CRS)
    out.loc[precision.isna(), "geometry"] = None
    return out


def assign_cells(listings: gpd.GeoDataFrame, cells: pd.DataFrame) -> pd.Series:
    """Zensus cell of each point; points outside the run's cells get none."""
    from reach_pipeline.zensus import cell_ids

    ok = listings.geometry.notna() & ~listings.geometry.is_empty
    ids = pd.Series(pd.NA, index=listings.index, dtype="object")
    if ok.any():
        ids[ok] = cell_ids(listings.loc[ok].geometry)["cell_id"].to_numpy()
    return ids.where(ids.isin(set(cells["cell_id"])))
