"""LGL 3D map files under /api/lgl3d/ (notes N48): served from LGL3D_DIR with cache lifetimes,
not rate-limited, CORS for the frontend, nothing outside the folder."""

from __future__ import annotations

import dataclasses
from pathlib import Path

from fastapi.testclient import TestClient

from reach_api.main import create_app

from .conftest import FakeDatabase, make_deps


def _client(tmp_path: Path) -> TestClient:
    (tmp_path / "dem" / "13").mkdir(parents=True)
    (tmp_path / "dem" / "13" / "1.webp").write_bytes(b"RIFF....WEBP")
    (tmp_path / "manifest.json").write_text('{"tiles": []}')
    (tmp_path.parent / "secret.txt").write_text("no")
    deps = dataclasses.replace(make_deps(FakeDatabase()), lgl3d_dir=tmp_path)
    return TestClient(create_app(deps))


def test_tiles_are_served_with_a_long_cache(tmp_path: Path) -> None:
    with _client(tmp_path) as c:
        r = c.get("/api/lgl3d/dem/13/1.webp", headers={"Origin": "http://localhost:5173"})
        assert r.status_code == 200
        assert r.content == b"RIFF....WEBP"
        assert r.headers["cache-control"] == "public, max-age=86400"
        assert r.headers["access-control-allow-origin"] == "http://localhost:5173"


def test_the_manifest_is_cached_briefly(tmp_path: Path) -> None:
    with _client(tmp_path) as c:
        r = c.get("/api/lgl3d/manifest.json")
        assert r.status_code == 200
        assert r.json() == {"tiles": []}
        assert r.headers["cache-control"] == "public, max-age=300"


def test_missing_files_and_paths_outside_are_404(tmp_path: Path) -> None:
    with _client(tmp_path) as c:
        assert c.get("/api/lgl3d/dop/18/1/2.webp").status_code == 404
        assert c.get("/api/lgl3d/../secret.txt").status_code == 404
        assert c.get("/api/lgl3d/%2e%2e/secret.txt").status_code == 404


def test_many_tiles_are_not_rate_limited(tmp_path: Path) -> None:
    with _client(tmp_path) as c:
        codes = {c.get("/api/lgl3d/dem/13/1.webp").status_code for _ in range(60)}
        assert codes == {200}


def test_a_folder_not_built_yet_is_404_not_500(tmp_path: Path) -> None:
    """Before the server's LGL job has run, LGL3D_DIR does not exist (N50)."""
    deps = dataclasses.replace(make_deps(FakeDatabase()), lgl3d_dir=tmp_path / "not-yet")
    with TestClient(create_app(deps)) as c:
        assert c.get("/api/lgl3d/manifest.json").status_code == 404


def test_without_lgl3d_dir_nothing_is_mounted() -> None:
    with TestClient(create_app(make_deps(FakeDatabase()))) as c:
        assert c.get("/api/lgl3d/manifest.json").status_code == 404


def test_an_unreadable_folder_is_404_not_500(tmp_path: Path) -> None:
    """On the server the folder may belong to another user while it is being built (N50)."""
    closed = tmp_path / "lgl3d"
    closed.mkdir()
    (closed / "manifest.json").write_text("{}")
    closed.chmod(0)
    try:
        deps = dataclasses.replace(make_deps(FakeDatabase()), lgl3d_dir=closed)
        with TestClient(create_app(deps)) as c:
            assert c.get("/api/lgl3d/manifest.json").status_code == 404
    finally:
        closed.chmod(0o755)
