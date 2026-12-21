from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path
import asyncio
import json
import shutil

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from sqlalchemy import inspect, select, text
from sqlalchemy.orm import Session
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates

from app.api.routes import router
from app.api.ai_products import router as ai_products_router
from app.api.product_exports import router as product_exports_router
# Ensure models are imported so SQLAlchemy creates all tables
import app.models  # noqa: F401
from app.config import PROJECT_ROOT, settings
from app.database.base import Base
from app.database.session import engine
from app.services.errors import install_error_handlers
from app.services.security import signing_key
from app.services import queue
from app.services import supplier_queue
from app.services import security_notifications
from app.services import magic_queue
from app.services import feed_worker, prom_import_queue, billing_worker
from app.routers import auth, workspaces, exports, ai, subscriptions, prom, supplier_imports, team, product_history, engagement, workspace_security, product_editor, bulk_operations, omnichannel, billing, inventory, stock_sync, orders, webhooks, category_schema
from app.routers import hybrid_integrations, openrouter
from app.routers import worker_portal
from app.routers import beta
from app.routers import products
from app.services.feed_access_logs import install as install_feed_access_logs
from app.services.request_limits import RequestSizeLimit

APP_DIR = Path(__file__).resolve().parent


def ensure_local_columns(bind):
    """Add missing local columns without recreating tables or touching their rows."""
    if bind.dialect.name != "sqlite":
        return
    additions = {
        "saas_users": {"apple_sub": "VARCHAR(255)", "email_verified": "BOOLEAN NOT NULL DEFAULT 0",
                       "email_verified_at": "DATETIME", "password_strength": "INTEGER NOT NULL DEFAULT 0",
                       "last_password_change": "DATETIME", "failed_login_attempts": "INTEGER NOT NULL DEFAULT 0", "locked_until": "DATETIME",
                       "is_founder": "BOOLEAN NOT NULL DEFAULT 0", "is_beta_assistant": "BOOLEAN NOT NULL DEFAULT 0"},
        "saas_memberships": {"worker_config": "JSON NOT NULL DEFAULT '{}'", "worker_login": "VARCHAR(64)", "worker_password_hash": "VARCHAR(255)"},
        "saas_cards": {"cost_price": "NUMERIC(14, 2)", "stock": "INTEGER NOT NULL DEFAULT 0",
                       "marketplace_overrides": "JSON NOT NULL DEFAULT '{}'", "last_catalog_mutation": "VARCHAR(32)",
                       "short_summary": "VARCHAR(500) NOT NULL DEFAULT ''", "image_metadata": "JSON NOT NULL DEFAULT '{}'"},
        "pcm_team_invitations": {"encrypted_token": "TEXT"},
        "pcm_billing_contracts": {"addons": "JSON NOT NULL DEFAULT '{}'"},
    }
    with bind.begin() as connection:
        connection.exec_driver_sql("BEGIN IMMEDIATE")
        for table, fields in additions.items():
            existing = {row[1] for row in connection.execute(text(f'PRAGMA table_info("{table}")'))}
            if not existing: continue
            for name, ddl in fields.items():
                if name not in existing:
                    connection.execute(text(f'ALTER TABLE "{table}" ADD COLUMN "{name}" {ddl}'))
        connection.execute(text('CREATE UNIQUE INDEX IF NOT EXISTS ix_saas_memberships_worker_login ON saas_memberships(worker_login)'))


@asynccontextmanager
async def lifespan(application: FastAPI):
    signing_key()
    from app.services.production import validate_configuration
    validate_configuration()
    from app.services.secret_cipher import encryption_key
    encryption_key()

    if settings.environment != "local":
        if not settings.cookie_secure or not settings.public_url.startswith("https://"):
            raise RuntimeError("Production requires HTTPS and COOKIE_SECURE=true")
        if not settings.database_url.startswith("postgresql"):
            raise RuntimeError("Production SaaS requires PostgreSQL")

    # Local first-run bootstrap creates missing tables and preserves existing data.
    # Production schema upgrades remain the responsibility of Alembic.
    if settings.environment == "local":
        Base.metadata.create_all(bind=engine)
        ensure_local_columns(engine)

    try:
        with engine.begin() as connection:
            connection.execute(text("SELECT 1"))
    except Exception:
        raise RuntimeError("Database connection failed. Check DATABASE_URL and database availability.") from None
    with Session(engine) as db:
        from app.services.beta_seed import seed_closed_beta
        seed_closed_beta(db)

    if settings.environment == "local":
        backup_dir = PROJECT_ROOT / "backups"
        backup_dir.mkdir(parents=True, exist_ok=True)
        database_file = PROJECT_ROOT / "ai_product_processor.db"
        if settings.database_url.startswith("sqlite:///"):
            database_name = settings.database_url[len("sqlite:///"):].replace("/", "\\")
            candidate = Path(database_name)
            if not candidate.is_absolute():
                candidate = PROJECT_ROOT / candidate
            database_file = candidate
        if database_file.is_file():
            from datetime import datetime
            shutil.copy2(database_file, backup_dir / f"pcm_beta_backup_{datetime.now().strftime('%Y%m%d_%H%M%S')}.db")
            existing_backups = []
            for item in backup_dir.glob("pcm_beta_backup_*.db"):
                try:
                    if item.is_file():
                        existing_backups.append((item.stat().st_mtime, item))
                except FileNotFoundError:
                    continue
            backups = [item for _mtime, item in sorted(existing_backups, reverse=True)]
            for old_backup in backups[20:]:
                old_backup.unlink(missing_ok=True)

    from app.services.worker_runtime import start_tasks, stop_tasks
    tasks = start_tasks() if settings.run_workers else []
    try:
        yield
    finally:
        await stop_tasks(tasks)
        engine.dispose()


app = FastAPI(title=settings.app_name, lifespan=lifespan)
install_feed_access_logs()
app.add_middleware(
    CORSMiddleware,
    allow_origins=[*settings.cors_origins, settings.public_url.rstrip("/")],
    allow_origin_regex=r"^https://([a-zA-Z0-9-]+\.)?(trycloudflare\.com|ngrok-free\.app|ngrok\.io)$|^https?://(localhost|127\.0\.0\.1)(:[0-9]+)?$",
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-OpenRouter-Key", "X-OpenRouter-Model"],
    expose_headers=["Content-Disposition"],
)
install_error_handlers(app)
app.add_middleware(RequestSizeLimit)


@app.middleware("http")
async def protect_browser_mutations(request: Request, call_next):
    protected = request.url.path.startswith(("/api/v1/", "/api/auth/", "/api/ai/"))
    if protected and request.method in {"POST", "PUT", "PATCH", "DELETE"}:
        origin = request.headers.get("origin")
        allowed = {settings.public_url.rstrip("/"), *settings.cors_origins}
        apple_callback = request.url.path == "/api/v1/auth/apple/callback" and origin == "https://appleid.apple.com"
        if origin is not None and origin not in allowed and not apple_callback:
            return JSONResponse({"status": "error", "code": 403, "message": "Джерело запиту не дозволено", "severity": "warning"}, status_code=403)
    response = await call_next(request)
    if getattr(request.state, "restrict_financial", False) and "application/json" in response.headers.get("content-type", ""):
        body = b"".join([chunk async for chunk in response.body_iterator])
        def redact(value):
            if isinstance(value, list): return [redact(item) for item in value]
            if not isinstance(value, dict): return value
            sensitive = {"cost_price", "cost", "purchase_price", "margin", "profit", "gross_profit", "net_profit", "total_cost", "unit_cost", "cost_price_snapshot"}
            result = {key: None if key.lower() in sensitive or key.lower().startswith(("cost_", "margin_", "profit_")) else redact(item) for key, item in value.items()}
            if "sku" in result and "title" in result:
                result.pop("attributes", None)
                result.update(cost_price=None, margin=None, profit=None)
            return result
        headers = {key: value for key, value in response.headers.items() if key.lower() not in {"content-length", "etag"}}
        response = JSONResponse(redact(json.loads(body)), status_code=response.status_code, headers=headers, background=response.background)
    return response

# --- API Routes ---
# All business logic is strictly under /api/v1
api_v1_routers = [
    auth.router, 
    auth.password_router, 
    workspaces.router, 
    exports.router, 
    ai.router, 
    subscriptions.router, 
    prom.router, 
    supplier_imports.router, 
    team.router, 
    product_history.router, 
    engagement.router, 
    workspace_security.router, 
    product_editor.router,
    products.router,
    bulk_operations.router,
    omnichannel.router,
    billing.router,
    inventory.router,
    stock_sync.router,
    orders.router,
    webhooks.router,
    category_schema.router,
    hybrid_integrations.router,
    openrouter.router,
    worker_portal.router,
    beta.router,
]


for api_router in api_v1_routers:
    app.include_router(api_router)

if settings.enable_legacy_api:
    if settings.environment != "local":
        raise RuntimeError("Legacy API is local-only and must not be exposed in SaaS")
    app.include_router(router)
    app.include_router(ai_products_router)
    app.include_router(product_exports_router)

@app.get("/api/health")
def health():
    return {"status": "ok"}

@app.get("/health")
def beta_health():
    return {"status": "ok"}

@app.get("/api/ready", include_in_schema=False)
def readiness():
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
    except Exception:
        return JSONResponse({"status": "error", "code": 503, "message": "Database is unavailable"}, status_code=503)
    return {"status": "ok"}

# --- Static Files & SPA Support ---
FRONTEND_DIR = APP_DIR.parent / "frontend" / "dist"

# Mount assets (CSS, JS, Images)
if (FRONTEND_DIR / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=FRONTEND_DIR / "assets"), name="frontend-assets")

app.mount("/static", StaticFiles(directory=APP_DIR / "static"), name="static")

@app.api_route("/{catchall:path}", methods=["GET", "HEAD"], response_class=HTMLResponse, include_in_schema=False)
async def serve_spa(catchall: str):
    if catchall == "api" or catchall.startswith("api/"):
        return JSONResponse({"status": "error", "code": 404, "message": "API endpoint not found"}, status_code=404)

    headers = {"Cache-Control": "no-store, no-cache, must-revalidate, max-age=0", "Pragma": "no-cache", "Expires": "0"}
    index_file = FRONTEND_DIR / "index.html"
    if index_file.is_file():
        return FileResponse(index_file, headers=headers)

    return HTMLResponse(
        "<h1>PCM Enterprise</h1><p>Frontend build missing. Run <code>npm --prefix frontend run build</code>.</p>",
        headers=headers,
    )

