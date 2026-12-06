from datetime import UTC, datetime
import gzip
import hashlib
from pathlib import Path
import secrets
from typing import Literal

from fastapi import APIRouter, Depends, Request
from fastapi.responses import FileResponse, Response
from pydantic import Field, StrictBool
from sqlalchemy import delete, select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.config import settings
from app.database.session import get_db
from app.models.ai_economy import ProductAsset
from app.models.omnichannel import PromImport, XmlFeed, XmlFeedImage
from app.models.saas import Card, User, Workspace
from app.schemas.saas import Input
from app.services import feed_builder, feed_cache, prom_credentials, prom_import_queue
from app.services.lockdown import assert_open
from app.services.product_assets import PRIVATE_DIR
from app.services.product_lifecycle import record_audit
from app.services.rbac import export_workspace, import_workspace
from app.services.saas_core import lock_workspace
from app.services.security import cipher, current_user, fail, rate_limit, require_account, require_owner

router = APIRouter(tags=["Omnichannel: Prom import and hourly XML feeds"])
PREFIX = "/api/v1/workspaces/{workspace_id}"


class ImportInput(Input):
    request_key: str = Field(min_length=16, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")


class FeedInput(Input):
    destination: Literal["prom", "rozetka", "allo", "generic"]
    currency: Literal["UAH", "EUR", "USD"] = "UAH"


class FeedEdit(Input):
    enabled: StrictBool
    currency: Literal["UAH", "EUR", "USD"] = "UAH"


def get_import(db, workspace, identifier):
    job = db.scalar(select(PromImport).where(PromImport.id == identifier, PromImport.workspace_id == workspace.id))
    if not job: fail(404, "Імпорт Prom не знайдено")
    return job


@router.get(PREFIX + "/prom/imports")
def list_imports(workspace: Workspace = Depends(import_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    return {"items": [prom_import_queue.serialize(job) for job in db.scalars(select(PromImport).where(PromImport.workspace_id == workspace.id).order_by(PromImport.created_at.desc()).limit(20))]}


@router.post(PREFIX + "/prom/imports", status_code=202)
def start_import(payload: ImportInput, workspace: Workspace = Depends(import_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    rate_limit(db, "prom-pull:" + workspace.id, 20, 3600)
    lock_workspace(db, workspace)
    previous = db.scalar(select(PromImport).where(PromImport.workspace_id == workspace.id, PromImport.request_key == payload.request_key))
    if previous: return prom_import_queue.serialize(previous)
    if not settings.run_workers: fail(503, "Обробник імпорту вимкнено")
    token = prom_credentials.read_token(db, workspace)
    if db.scalar(select(PromImport.id).where(PromImport.workspace_id == workspace.id, PromImport.status.in_(prom_import_queue.ACTIVE))):
        fail(409, "Інший імпорт Prom ще виконується")
    job = PromImport(workspace_id=workspace.id, user_id=user.id, request_key=payload.request_key, credential_hash=hashlib.sha256(token.encode()).hexdigest())
    db.add(job); db.flush(); db.commit()
    return prom_import_queue.serialize(job)


@router.get(PREFIX + "/prom/imports/{identifier}")
def import_state(identifier: str, workspace: Workspace = Depends(import_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    return prom_import_queue.serialize(get_import(db, workspace, identifier))


@router.post(PREFIX + "/prom/imports/{identifier}/{action}")
def control_import(identifier: str, action: Literal["cancel", "resume"], workspace: Workspace = Depends(import_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user); lock_workspace(db, workspace)
    job = get_import(db, workspace, identifier)
    if job.user_id != user.id and workspace.owner_id != user.id: fail(403, "Імпортом керує його автор або Boss")
    if action == "cancel" and job.status in prom_import_queue.ACTIVE:
        prom_import_queue.finish(db, job, "Імпорт зупинено. Уже створені товари збережено", "cancelled")
    elif action == "resume" and job.status in {"failed", "cancelled"}:
        if not settings.run_workers: fail(503, "Обробник імпорту вимкнено")
        token = prom_credentials.read_token(db, workspace)
        if hashlib.sha256(token.encode()).hexdigest() != job.credential_hash: fail(409, "Токен змінився. Створіть новий імпорт")
        if db.scalar(select(PromImport.id).where(PromImport.workspace_id == workspace.id, PromImport.status.in_(prom_import_queue.ACTIVE))): fail(409, "Інший імпорт уже виконується")
        job.status, job.failures, job.finished_at, job.next_attempt, job.message = "queued", 0, None, datetime.now(UTC).replace(tzinfo=None), "Імпорт продовжено"
        job.claim_id = None
    db.commit()
    return prom_import_queue.serialize(job)


def get_feed(db, workspace, identifier):
    feed = db.scalar(select(XmlFeed).where(XmlFeed.id == identifier, XmlFeed.workspace_id == workspace.id))
    if not feed: fail(404, "XML-фід не знайдено")
    return feed


def feed_data(feed):
    token = cipher().decrypt(feed.token_encrypted.encode()).decode()
    return {"id": feed.id, "destination": feed.destination, "currency": feed.currency, "enabled": feed.enabled,
        "url": feed_builder.public_url(feed, token), "ready": bool(feed.etag), "pending_changes": feed.snapshot_revision != feed.revision,
        "generated_at": feed.generated_at.isoformat() + "Z" if feed.generated_at else None,
        "next_refresh_at": feed.next_refresh_at.isoformat() + "Z", "summary": feed.summary, "message": feed.message}


@router.get(PREFIX + "/feeds")
async def list_feeds(workspace: Workspace = Depends(export_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    items = [feed_data(feed) for feed in db.scalars(select(XmlFeed).where(XmlFeed.workspace_id == workspace.id).order_by(XmlFeed.created_at))]
    db.commit()
    return {"items": items, "can_manage": workspace.owner_id == user.id, "cache": "redis" if await run_in_threadpool(feed_cache.available) else "database",
        "interval_seconds": 3600, "workers_enabled": settings.run_workers,
        "local_only": settings.public_url.startswith(("http://127.0.0.1", "http://localhost"))}


@router.post(PREFIX + "/feeds", status_code=201)
def create_feed(payload: FeedInput, workspace: Workspace = Depends(export_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user); require_owner(db, workspace, user)
    rate_limit(db, "feeds:" + workspace.id, 30, 3600); lock_workspace(db, workspace)
    if db.scalar(select(XmlFeed.id).where(XmlFeed.workspace_id == workspace.id, XmlFeed.destination == payload.destination)):
        fail(409, "Фід цього каналу вже існує. Відредагуйте його налаштування")
    token = secrets.token_urlsafe(32)
    feed = XmlFeed(workspace_id=workspace.id, destination=payload.destination, currency=payload.currency,
        token_hash=hashlib.sha256(token.encode()).hexdigest(), token_encrypted=cipher().encrypt(token.encode()).decode())
    db.add(feed); db.flush()
    record_audit(db, workspace.id, "feed", feed.id, "feed_created", {"destination": {"after": feed.destination}})
    db.commit()
    return feed_data(feed)


@router.patch(PREFIX + "/feeds/{identifier}")
def edit_feed(identifier: str, payload: FeedEdit, workspace: Workspace = Depends(export_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user); require_owner(db, workspace, user); lock_workspace(db, workspace)
    feed = get_feed(db, workspace, identifier)
    changed = feed.currency != payload.currency
    feed.currency, feed.enabled = payload.currency, payload.enabled
    if changed: feed.revision += 1
    record_audit(db, workspace.id, "feed", feed.id, "feed_updated", {"enabled": {"after": feed.enabled}, "currency": {"after": feed.currency}})
    db.commit()
    return feed_data(feed)


@router.post(PREFIX + "/feeds/{identifier}/rotate")
def rotate_feed(identifier: str, workspace: Workspace = Depends(export_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user); require_owner(db, workspace, user); lock_workspace(db, workspace)
    feed = get_feed(db, workspace, identifier)
    token = secrets.token_urlsafe(32)
    feed.token_hash, feed.token_encrypted = hashlib.sha256(token.encode()).hexdigest(), cipher().encrypt(token.encode()).decode()
    feed.body_gzip, feed.etag = None, None
    db.execute(delete(XmlFeedImage).where(XmlFeedImage.feed_id == feed.id))
    feed.revision += 1
    feed.message = "Попереднє посилання відкликано. Новий XML і фото стануть доступні під час наступного планового оновлення"
    record_audit(db, workspace.id, "feed", feed.id, "feed_link_rotated", {"access": {"after": "rotated"}})
    db.commit()
    return feed_data(feed)


def public_feed(db, identifier, token):
    if len(identifier) != 32 or len(token) != 43: fail(404, "Фід недоступний")
    feed = db.get(XmlFeed, identifier)
    if not feed or not feed.enabled or not secrets.compare_digest(feed.token_hash, hashlib.sha256(token.encode()).hexdigest()): fail(404, "Фід недоступний")
    workspace = db.get(Workspace, feed.workspace_id)
    if not workspace: fail(404, "Фід недоступний")
    assert_open(workspace)
    from app.services.billing import has_paid_access
    if not has_paid_access(db, workspace.id): fail(404, "Фід недоступний")
    owner = db.get(User, workspace.owner_id)
    if not owner or not owner.is_active or owner.is_guest: fail(404, "Фід недоступний")
    return feed


@router.api_route("/public/feeds/{identifier}/{token}.xml", methods=["GET", "HEAD"], include_in_schema=False)
async def xml_content(identifier: str, token: str, request: Request, db: Session = Depends(get_db)):
    rate_limit(db, "public-xml:" + (request.client.host if request.client else "unknown"), 120, 60)
    feed = public_feed(db, identifier, token)
    if not feed.etag:
        return Response("XML ще формується або очікує планового оновлення", status_code=503, headers={"Retry-After": "30", "Cache-Control": "no-store"})
    headers = {"ETag": '"' + feed.etag + '"', "Cache-Control": "private, no-cache", "Vary": "Accept-Encoding", "Referrer-Policy": "no-referrer"}
    if request.headers.get("if-none-match") in {headers["ETag"], "*"}:
        return Response(status_code=304, headers=headers)
    if request.method == "HEAD": return Response(media_type="application/xml", headers=headers)
    content = await run_in_threadpool(feed_cache.get, feed)
    if not content:
        content = feed.body_gzip
        if not content: return Response(status_code=503, headers={"Retry-After": "30"})
        await run_in_threadpool(feed_cache.put, feed)
    if "gzip" in request.headers.get("accept-encoding", ""):
        headers["Content-Encoding"] = "gzip"
    else:
        content = await run_in_threadpool(gzip.decompress, content)
    return Response(content, media_type="application/xml", headers=headers)


@router.get("/public/feeds/{identifier}/{token}/images/{source_id}.jpg", include_in_schema=False)
def image_content(identifier: str, token: str, source_id: str, request: Request, db: Session = Depends(get_db)):
    rate_limit(db, "public-feed-image:" + (request.client.host if request.client else "unknown"), 6000, 60)
    feed = public_feed(db, identifier, token)
    if not feed.etag or not db.get(XmlFeedImage, (feed.id, source_id)): fail(404, "Фото недоступне")
    kind, _, item_id = source_id.partition("-")
    if kind == "asset":
        asset = db.get(ProductAsset, item_id)
        filename = asset.filename if asset and asset.workspace_id == feed.workspace_id else None
    else:
        card = db.scalar(select(Card).where(Card.id == item_id, Card.workspace_id == feed.workspace_id).execution_options(include_deleted=True))
        filename = card.image_path if card else None
    path = PRIVATE_DIR / Path(filename).name if filename else None
    if not path or not path.is_file(): fail(404, "Фото недоступне")
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer"})
