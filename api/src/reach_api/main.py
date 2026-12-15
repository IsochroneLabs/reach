"""FastAPI application (arch. §9): health, reference data, address search, fit and cell detail
(`routes.py`, S1.10). The live route for *Check* follows with F4.5.

`create_app(deps)` takes prepared dependencies (tests pass a fake database); without them the
lifespan builds them from the environment (`DATABASE_URL_API`, `VALHALLA_URL`, `REACH_CONFIG`,
`BUILD_SHA`). CORS admits only the frontend origins of `api.cors_origins` (D4).
"""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress

import psycopg
from fastapi import FastAPI, HTTPException, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from psycopg_pool import PoolTimeout
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from reach_api import __version__
from reach_api.db import PostgresDatabase
from reach_api.deps import Deps
from reach_api.listings import router as listings_router
from reach_api.otp import OtpClient
from reach_api.routes import router
from reach_api.settings import Config, Env, label_names, load_config, personas
from reach_api.store import NotPublished
from reach_api.valhalla import NoRouteError, ValhallaClient, ValhallaError, ValhallaTimeout

log = logging.getLogger(__name__)
GET_HEAD = ["GET", "HEAD"]


def _require(name: str, value: str | None) -> str:
    if not value:
        raise RuntimeError(f"environment variable {name} is not set (see .env.example)")
    return value


class BodyLimit:
    """Refuses request bodies larger than `max_bytes` with 413 before they are parsed: by the
    Content-Length header, or while a chunked body streams in (security review M2)."""

    def __init__(self, app: ASGIApp, max_bytes: int) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        length = dict(scope["headers"]).get(b"content-length")
        if length is not None and (not length.isdigit() or int(length) > self.max_bytes):
            await JSONResponse({"detail": "request body too large"}, status_code=413)(
                scope, receive, send
            )
            return
        received = 0

        async def limited() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_bytes:
                    raise HTTPException(413, "request body too large")
            return message

        await self.app(scope, limited, send)


def check_production(environment: str, config: Config) -> None:
    """In production the API sits behind the tunnel: without a trusted proxy every client would
    share the proxy's rate-limit bucket (security review M3), so it refuses to start."""
    if environment == "production" and not config.api.trusted_proxies:
        raise RuntimeError(
            "REACH_ENVIRONMENT=production needs api.trusted_proxies (config/production.yaml)"
        )


class CachedFiles(StaticFiles):
    """The LGL 3D map files (notes N48), read only, with cache lifetimes: tiles for long, the
    manifest briefly (it changes while the server builds the data). The rate limits of the API
    routes do not apply: a map view loads dozens of tiles at once."""

    def __init__(self, *, max_age: int, manifest_max_age: int, **kw) -> None:
        super().__init__(**kw)
        self.max_age = max_age
        self.manifest_max_age = manifest_max_age

    async def check_config(self) -> None:
        # the folder appears only once the server's LGL job has started (N50): until then every
        # file is simply missing (404), not a broken configuration (Starlette: 500)
        with suppress(RuntimeError):
            await super().check_config()

    async def get_response(self, path: str, scope):  # noqa: ANN001
        try:
            return await super().get_response(path, scope)
        except StarletteHTTPException as exc:
            if exc.status_code == 401:  # a folder the API's user may not read
                raise StarletteHTTPException(404) from exc
            raise
        except OSError as exc:
            log.warning("LGL 3D file %s not readable: %s", path, exc)
            raise StarletteHTTPException(404) from exc

    def file_response(self, full_path, stat_result, scope, status_code=200):  # noqa: ANN001
        response = super().file_response(full_path, stat_result, scope, status_code)
        age = self.manifest_max_age if str(full_path).endswith("manifest.json") else self.max_age
        response.headers["Cache-Control"] = f"public, max-age={age}"
        return response


def create_app(deps: Deps | None = None) -> FastAPI:
    env = Env()
    config: Config = deps.config if deps is not None else load_config(env.reach_config)
    build_sha = deps.build_sha if deps is not None else env.build_sha

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        if deps is not None:
            app.state.deps = deps
            yield
            return
        logging.basicConfig(
            level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s"
        )
        check_production(env.reach_environment, config)
        dsn = _require("DATABASE_URL_API", env.database_url_api)
        valhalla_url = _require("VALHALLA_URL", env.valhalla_url)
        db = PostgresDatabase(dsn, config.api.db_pool)
        valhalla = ValhallaClient(valhalla_url, config.api.valhalla)
        otp = OtpClient(config.otp, env.otp_url) if config.otp and env.otp_url else None
        await db.open()
        app.state.deps = Deps(
            config=config,
            db=db,
            valhalla=valhalla,
            otp=otp,
            build_sha=build_sha,
            label_names=label_names(env.reach_config),
            personas=personas(env.reach_config),
        )
        log.info("API ready: config %s, build %s", env.reach_config, build_sha)
        try:
            yield
        finally:
            await valhalla.aclose()
            if otp is not None:
                await otp.aclose()
            await db.close()

    app = FastAPI(title="reach API", version=__version__, lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=config.api.cors_origins,
        allow_origin_regex=env.cors_origin_regex,
        allow_methods=["GET", "HEAD", "POST"],
        allow_headers=["Content-Type"],
    )
    # Added last, so it runs first: oversized bodies never reach CORS, parsing or the limiter.
    app.add_middleware(BodyLimit, max_bytes=config.api.max_body_bytes)

    @app.api_route("/api/health", methods=GET_HEAD)
    def health() -> dict[str, str]:
        """Liveness check (Compose healthcheck, smoke test); never touches the database."""
        return {"status": "ok", "version": __version__, "build_sha": build_sha}

    app.include_router(router)
    app.include_router(listings_router)
    lgl3d_dir = deps.lgl3d_dir if deps is not None else env.lgl3d_dir
    if lgl3d_dir is not None:
        app.mount(
            "/api/lgl3d",
            CachedFiles(
                directory=lgl3d_dir,
                check_dir=False,
                max_age=config.api.lgl3d_cache_s,
                manifest_max_age=config.api.lgl3d_manifest_cache_s,
            ),
        )

    @app.exception_handler(RequestValidationError)
    async def _invalid(request: Request, exc: RequestValidationError) -> JSONResponse:
        # FastAPI's default echoes the input: a NaN or Infinity there turned the 422 into a 500,
        # and the body is never sent back anyway (AGENTS.md rule 9).
        errors = [{k: v for k, v in e.items() if k != "input"} for e in exc.errors()]
        return JSONResponse({"detail": jsonable_encoder(errors)}, status_code=422)

    @app.exception_handler(NotPublished)
    async def _not_published(request: Request, exc: NotPublished) -> JSONResponse:
        return JSONResponse({"detail": "no data published yet"}, status_code=503)

    @app.exception_handler(NoRouteError)
    async def _no_route(request: Request, exc: NoRouteError) -> JSONResponse:
        return JSONResponse({"detail": f"no route from this point: {exc}"}, status_code=422)

    @app.exception_handler(ValhallaTimeout)
    async def _valhalla_timeout(request: Request, exc: ValhallaTimeout) -> JSONResponse:
        log.warning("%s", exc)
        return JSONResponse({"detail": "routing took too long, try again"}, status_code=504)

    @app.exception_handler(ValhallaError)
    async def _valhalla_down(request: Request, exc: ValhallaError) -> JSONResponse:
        log.error("%s", exc)
        return JSONResponse({"detail": "routing service unavailable"}, status_code=502)

    @app.exception_handler(psycopg.OperationalError)
    @app.exception_handler(PoolTimeout)
    async def _db_down(request: Request, exc: Exception) -> JSONResponse:
        log.error("database unavailable: %s", exc)
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    return app


app = create_app()
