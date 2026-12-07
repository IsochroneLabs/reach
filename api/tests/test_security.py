"""Limits from the security review (Dec 2026): request size, duplicates, the cost and deadline of
the live check, the client IP behind the tunnel and IPv6 rate-limit buckets."""

from __future__ import annotations

import asyncio
import time

import numpy as np
import pytest
from fastapi.testclient import TestClient

from reach_api.deps import Deps
from reach_api.main import check_production, create_app
from reach_api.ratelimit import RateLimiter, TrustedProxies, bucket_key, client_ip
from reach_api.routes import FitRequest, fit_key
from reach_api.settings import load_config

from .conftest import REPO, make_deps
from .test_fit import PROFILE, _model
from .test_place import FakeOtp, FakeValhalla, PlaceDatabase

POINT = [9.05, 48.52]


def _api(deps: Deps, **changes: object) -> None:
    """Replace values of `api.place` (the config models are frozen)."""
    api = deps.config.api
    place = api.place.model_copy(update=changes)
    deps.config = deps.config.model_copy(update={"api": api.model_copy(update={"place": place})})


def _client(valhalla: FakeValhalla | None = None, **place: object) -> tuple[TestClient, Deps]:
    deps = make_deps(PlaceDatabase())
    deps.models._model = _model()
    deps.models._checked = time.monotonic() + 3600
    deps.valhalla = valhalla or FakeValhalla()  # type: ignore[assignment]
    deps.otp = FakeOtp()  # type: ignore[assignment]
    if place:
        _api(deps, **place)
    client = TestClient(create_app(deps))
    client.__enter__()
    return client, deps


def test_large_bodies_are_refused_before_parsing() -> None:
    client, deps = _client()
    limit = deps.config.api.max_body_bytes
    big = b'{"q": "' + b"a" * limit + b'"}'
    r = client.post(
        "/api/addresses/search", content=big, headers={"Content-Type": "application/json"}
    )
    assert r.status_code == 413

    def chunks():  # no Content-Length: counted while it streams in
        yield b'{"q": "'
        for _ in range(limit // 1024 + 1):
            yield b"a" * 1024
        yield b'"}'

    r = client.post(
        "/api/addresses/search", content=chunks(), headers={"Content-Type": "application/json"}
    )
    assert r.status_code == 413
    # nothing was parsed, so no rate-limit token was spent
    assert deps.limiter._buckets == {}


def test_duplicates_are_dropped_and_share_the_cache_entry() -> None:
    body = dict(PROFILE, modes=["walk"] * 1000, labels={"grocery": ["edeka"] * 1000})
    profile = FitRequest.model_validate(body).profile()
    assert profile["modes"] == ["walk"] and profile["labels"]["grocery"] == ["edeka"]
    small = FitRequest.model_validate(dict(PROFILE, labels={"grocery": ["edeka"]})).profile()
    assert fit_key("r", profile) == fit_key("r", small)
    assert len(fit_key("r", profile)) == len("r:") + 64


@pytest.mark.parametrize(
    "change",
    [
        {"labels": {"bakery": ["x"]}},  # only grocery labels exist
        {"campus_days": {"morgenstelle": -1}},
        {"campus_days": {"morgenstelle": 8}},
        {"modes": []},
    ],
)
def test_invalid_profiles_are_422(change: dict) -> None:
    client, _ = _client()
    assert client.post("/api/fit", json=dict(PROFILE, **change)).status_code == 422


def test_infinity_is_refused() -> None:
    client, _ = _client()
    body = '{"modes": ["walk"], "destinations": {}, "campus_days": {"morgenstelle": Infinity}}'
    r = client.post("/api/fit", content=body, headers={"Content-Type": "application/json"})
    assert r.status_code == 422


def test_place_checks_the_profile_before_any_query() -> None:
    client, deps = _client()
    body = {"point": POINT, "profile": dict(PROFILE, labels={"grocery": ["nope"] * 50})}
    r = client.post("/api/place", json=body)
    assert r.status_code == 422 and "supermarket" in r.json()["detail"]
    assert deps.db.params == []  # type: ignore[attr-defined]


def test_place_refuses_too_many_targets() -> None:
    valhalla = FakeValhalla()
    client, _ = _client(valhalla, max_targets=2)
    r = client.post("/api/place", json={"point": POINT, "profile": PROFILE})
    assert r.status_code == 422 and "at most 2" in r.json()["detail"]
    assert valhalla.calls == []  # nothing was routed


class SlowValhalla(FakeValhalla):
    async def matrix(self, sources, targets, costing, options) -> np.ndarray:
        await asyncio.sleep(5)
        return await super().matrix(sources, targets, costing, options)


def test_place_gives_up_after_the_deadline() -> None:
    client, _ = _client(SlowValhalla(), timeout_s=0.05)
    started = time.monotonic()
    r = client.post("/api/place", json={"point": POINT, "profile": PROFILE})
    assert r.status_code == 504 and time.monotonic() - started < 2


def test_place_costs_more_tokens() -> None:
    client, deps = _client()
    cost, burst = deps.config.api.place.rate_cost, deps.config.api.rate_limit.burst
    codes = [
        client.post("/api/place", json={"point": POINT, "profile": PROFILE}).status_code
        for _ in range(burst // cost + 1)
    ]
    assert codes[:-1] == [200] * (burst // cost) and codes[-1] == 429


def test_client_ip_from_the_tunnel_header() -> None:
    proxies = TrustedProxies(["localhost"], resolve_interval_s=30)
    header = "cf-connecting-ip"
    assert client_ip("127.0.0.1", "203.0.113.7", proxies, header) == "203.0.113.7"
    # only a trusted peer may set it, and it must be one address
    assert client_ip("172.18.0.9", "203.0.113.7", proxies, header) == "172.18.0.9"
    assert client_ip("127.0.0.1", "1.1.1.1, 2.2.2.2", proxies, header) == "127.0.0.1"
    assert client_ip("127.0.0.1", "not-an-ip", proxies) == "127.0.0.1"


def test_ipv6_clients_share_a_bucket_per_network() -> None:
    assert bucket_key("2001:db8:1:2:aaaa::1", 64) == "2001:db8:1:2::/64"
    assert bucket_key("2001:db8:1:2:bbbb::9", 64) == "2001:db8:1:2::/64"
    assert bucket_key("203.0.113.7", 64) == "203.0.113.7"
    assert bucket_key("::ffff:203.0.113.7", 64) == "203.0.113.7"
    assert bucket_key("unknown", 64) == "unknown"
    rl = RateLimiter(burst=1, per_minute=1, max_clients=10)
    assert rl.allow(bucket_key("2001:db8::1", 64))[0]
    assert not rl.allow(bucket_key("2001:db8::2", 64))[0]


def test_production_needs_a_trusted_proxy() -> None:
    config = make_deps(PlaceDatabase()).config
    check_production("development", config)
    with pytest.raises(RuntimeError, match="trusted_proxies"):
        check_production("production", config)
    api = config.api.model_copy(update={"trusted_proxies": ["cloudflared"]})
    check_production("production", config.model_copy(update={"api": api}))


def test_production_config_trusts_the_tunnel() -> None:
    cfg = load_config(REPO / "config" / "production.yaml")
    assert cfg.api.trusted_proxies == ["cloudflared"]
    assert cfg.api.client_ip_header == "cf-connecting-ip"
    check_production("production", cfg)
