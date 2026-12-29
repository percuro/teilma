"""ASGI entry point: the API under /api plus the built frontend from FRONTEND_DIST.

Run with: uvicorn app.web:application
"""

import asyncio
import logging
import mimetypes
import os
import re
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from sqlalchemy.exc import OperationalError
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.staticfiles import StaticFiles
from starlette.types import Scope

from app import config
from app.db.database import SessionLocal
from app.main import app as api
from app.middleware.security_headers import add_security_headers
from app.services import inactive_accounts, rate_service, receipt_store, recurring_service, setup_service
from app.services.background import ThreadRuns

if not logging.getLogger().handlers:
    logging.basicConfig(
        level=os.getenv("LOG_LEVEL", "INFO").upper(),
        format="%(levelname)s:     %(name)s %(message)s",
    )
logger = logging.getLogger("app")


class HideSecrets(logging.Filter):
    """What opens something stays out of the access log: the one-time code a login provider sends
    the browser back with."""

    _SECRET = re.compile(r"([?&](?:code|state)=)[^&\s]+")

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple):
            record.args = tuple(self._SECRET.sub(r"\1…", arg) if isinstance(arg, str) else arg for arg in record.args)
        return True


logging.getLogger("uvicorn.access").addFilter(HideSecrets())

mimetypes.add_type("application/manifest+json", ".webmanifest")
# Not in the table of the slim image
mimetypes.add_type("font/woff2", ".woff2")

# Files that must always be revalidated so updates (service worker!) reach clients
NO_CACHE_FILES = {
    "index.html",
    "sw.js",
    "push-sw.js",
    "registerSW.js",
    "manifest.webmanifest",
    "manifest.de.webmanifest",
}
LONG_CACHE = "public, max-age=31536000, immutable"
ICON_CACHE = "public, max-age=604800"


class SpaStaticFiles(StaticFiles):
    """Static frontend with client-side routing: unknown pages fall back to index.html."""

    async def get_response(self, path: str, scope: Scope):
        served = path
        try:
            response = await super().get_response(path, scope)
        except StarletteHTTPException as exc:
            if exc.status_code != 404 or self._looks_like_file(path):
                raise
            served = "index.html"
            response = await super().get_response(served, scope)
        name = Path(served).name or "index.html"
        if path in ("", ".") or name in NO_CACHE_FILES:
            response.headers["Cache-Control"] = "no-cache"
        elif served.startswith("assets/"):
            response.headers["Cache-Control"] = LONG_CACHE
        else:
            response.headers["Cache-Control"] = ICON_CACHE
        return response

    @staticmethod
    def _looks_like_file(path: str) -> bool:
        # Missing assets stay 404 instead of returning HTML with status 200
        return path.startswith("assets/") or "." in Path(path).name


@asynccontextmanager
async def lifespan(_app: FastAPI):
    try:
        config.validate()
    except config.ConfigError as exc:
        logger.error("Configuration error: %s", exc)
        raise
    announce_setup_token()
    tasks = [asyncio.create_task(enter_recurring())]
    if config.exchange_rates_enabled():
        tasks.append(asyncio.create_task(fetch_rates()))
    if config.receipts_enabled():
        tasks.append(asyncio.create_task(sweep_receipts()))
    if config.get_inactive_delete_months():
        tasks.append(asyncio.create_task(delete_inactive()))
    try:
        yield
    finally:
        for task in tasks:
            task.cancel()
        # A round that is busy (e.g. deleting an account) finishes instead of stopping halfway
        await asyncio.gather(*(runs.wait() for runs in (RECURRING_RUNS, RATE_RUNS, SWEEP_RUNS, INACTIVE_RUNS)))


# Recurring expenses: one round a minute, in a thread so requests never wait for it. Exactly one
# instance runs (SQLite), so there is no second loop to coordinate with.
RECURRING_INTERVAL_SECONDS = 60
RECURRING_RUNS = ThreadRuns("recurring expenses")


async def enter_recurring() -> None:
    while True:
        await asyncio.sleep(RECURRING_INTERVAL_SECONDS)
        try:
            await RECURRING_RUNS.run(recurring_service.run_scheduled)
        except OperationalError:
            logger.warning("Recurring expenses skipped: database not ready")
        except Exception:
            logger.exception("Entering recurring expenses failed")


# EXCHANGE_RATES: the reference rates of the European Central Bank, published on working days
# around 16:00. The first round comes before the first recurring expenses need a rate.
RATE_FIRST_DELAY_SECONDS = 5
RATE_INTERVAL_SECONDS = 3 * 60 * 60
RATE_RUNS = ThreadRuns("exchange rates")


async def fetch_rates() -> None:
    await asyncio.sleep(RATE_FIRST_DELAY_SECONDS)
    while True:
        try:
            await RATE_RUNS.run(rate_service.run_scheduled)
        except OperationalError:
            logger.warning("Exchange rates skipped: database not ready")
        except Exception:
            logger.exception("Fetching exchange rates failed")
        await asyncio.sleep(RATE_INTERVAL_SECONDS)


# Photos nobody refers to (e.g. after a crash between file and row); the first round only after a
# while, so a restart loop never runs it in quick succession
SWEEP_FIRST_DELAY_SECONDS = 10 * 60
SWEEP_INTERVAL_SECONDS = 60 * 60
SWEEP_RUNS = ThreadRuns("receipt cleanup")


async def sweep_receipts() -> None:
    await asyncio.sleep(SWEEP_FIRST_DELAY_SECONDS)
    while True:
        try:
            await SWEEP_RUNS.run(lambda: receipt_store.run_sweep(SessionLocal))
        except OperationalError:
            logger.warning("Receipt cleanup skipped: database not ready")
        except Exception:
            logger.exception("Receipt cleanup failed")
        await asyncio.sleep(SWEEP_INTERVAL_SECONDS)


# INACTIVE_DELETE_MONTHS: warn and delete unused accounts, once an hour (first round after
# a few minutes, so a restart loop never runs it in quick succession)
INACTIVE_FIRST_DELAY_SECONDS = 5 * 60
INACTIVE_INTERVAL_SECONDS = 60 * 60
INACTIVE_RUNS = ThreadRuns("inactive accounts")


async def delete_inactive() -> None:
    await asyncio.sleep(INACTIVE_FIRST_DELAY_SECONDS)
    while True:
        try:
            await INACTIVE_RUNS.run(lambda: inactive_accounts.run_scheduled(SessionLocal))
        except OperationalError:
            logger.warning("Inactive accounts skipped: database not ready")
        except Exception:
            logger.exception("Deleting inactive accounts failed")
        await asyncio.sleep(INACTIVE_INTERVAL_SECONDS)


def announce_setup_token() -> None:
    db = SessionLocal()
    try:
        needed = setup_service.needs_setup(db)
    except OperationalError:
        logger.warning("Database not migrated yet; run 'alembic upgrade head'")
        return
    finally:
        db.close()
    if not needed:
        return
    token = setup_service.issue_token()
    banner = "=" * 72
    logger.warning(
        "\n%s\nNo account exists yet. Open %s/setup and enter this setup token:\n\n    %s\n\n"
        "The token is valid until the first account is created (a restart issues a new one).\n%s",
        banner,
        config.get_public_url(),
        token,
        banner,
    )


def create_application(frontend_dist: Path | None = None) -> FastAPI:
    application = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    application.middleware("http")(add_security_headers)
    application.mount("/api", api)
    if frontend_dist is not None and (frontend_dist / "index.html").is_file():
        application.mount("/", SpaStaticFiles(directory=frontend_dist, html=True), name="frontend")
    else:
        logger.info("No frontend build found; serving the API only")
    return application


def _default_dist() -> Path | None:
    value = os.getenv("FRONTEND_DIST", "").strip()
    return Path(value) if value else None


application = create_application(_default_dist())
