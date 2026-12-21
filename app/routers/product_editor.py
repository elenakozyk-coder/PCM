import asyncio
import hashlib
import json
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.config import settings
from app.database.session import get_db
from app.models.ai_economy import AiAction, ProductAsset, TicketPackRequest
from app.models.saas import Card, User, Workspace
from app.schemas.ai_product import GeneratedProduct, ProductDraftMapping
from app.schemas.magic import MagicInput, TicketPackInput
from app.schemas.saas import CardInput, BulkUpdateInput
from app.services import magic_queue, tickets
from app.services.ai import vision
from app.services.ai.product_generation import GenerationError, MAX_IMAGE_BYTES, normalize_image
from app.services.ai.product_generation_provider import generate_product, is_configured as image_generation_is_configured
from app.services.integrations.ai_product_mapping import to_pim_draft
from app.services.product_assets import PRIVATE_DIR, get_asset, url
from app.services.rbac import write_workspace
from app.services.saas_core import card_data, lock_workspace, log_card, selected_cards
from app.services.rbac import require_permission, role_for
from app.services.security import current_user, fail, rate_limit, ready_workspace
from uuid import uuid4

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}", tags=["PCM product editor and Gemini"])
product_image_generation_slots = asyncio.Semaphore(4)


@router.get("/products/{card_id}")
def product(card_id: str, workspace: Workspace = Depends(ready_workspace), db: Session = Depends(get_db)):
    card = db.scalar(select(Card).where(Card.id == card_id, Card.workspace_id == workspace.id))
    if not card:
        fail(404, "Товар не знайдено")
    return card_data(card)


@router.post("/assets", status_code=201)
async def upload_asset(file: UploadFile = File(...), workspace: Workspace = Depends(write_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    path = None
    try:
        rate_limit(db, "editor-photos:" + workspace.id, 10 if user.is_guest else 120, 3600)
        try:
            raw = await file.read(MAX_IMAGE_BYTES + 1)
            image = await run_in_threadpool(normalize_image, raw)
        except GenerationError as cause:
            fail(cause.status, cause.message)
        PRIVATE_DIR.mkdir(parents=True, exist_ok=True)
        path = PRIVATE_DIR / (uuid4().hex + ".jpg")
        await run_in_threadpool(path.write_bytes, image)
        lock_workspace(db, workspace)
        asset = ProductAsset(workspace_id=workspace.id, user_id=user.id, filename=path.name, label=Path(file.filename or "Фото").name[:255])
        db.add(asset); db.flush(); db.commit()
        return {"id": asset.id, "url": url(asset), "label": asset.label}
    except BaseException:
        db.rollback()
        if path:
            path.unlink(missing_ok=True)
        raise
    finally:
        await file.close()


@router.post("/ai/products/generate-from-image", response_model=GeneratedProduct)
async def generate_product_from_image(
    file: UploadFile = File(...),
    workspace: Workspace = Depends(write_workspace),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> GeneratedProduct:
    acquired = False
    reservation_id = None

    def refund_ticket() -> None:
        nonlocal reservation_id
        if reservation_id:
            db.rollback()
            tickets.settle(db, reservation_id, success=False)
            db.commit()
            reservation_id = None

    try:
        from app.services.ai import workspace_provider

        provider_config = workspace_provider.resolve(db, workspace.id)
        with workspace_provider.use(provider_config):
            if not image_generation_is_configured():
                raise HTTPException(status_code=503, detail={"code": "AI_NOT_CONFIGURED", "message": "AI Vision не налаштовано"})
        rate_limit(db, "image-product-generation:" + workspace.id + ":" + user.id, 30, 3600)
        try:
            await asyncio.wait_for(product_image_generation_slots.acquire(), timeout=0.1)
            acquired = True
        except asyncio.TimeoutError as exc:
            raise HTTPException(status_code=503, detail={"code": "SERVER_BUSY", "message": "Сервіс зайнятий. Спробуйте пізніше"}) from exc

        raw = await file.read(MAX_IMAGE_BYTES + 1)
        image = await run_in_threadpool(normalize_image, raw)
        reservation = tickets.reserve(db, workspace, user, "product-image:" + uuid4().hex)
        reservation_id = reservation.id
        db.commit()

        try:
            with workspace_provider.use(provider_config):
                product = await asyncio.wait_for(generate_product(image), timeout=60)
        except asyncio.TimeoutError as exc:
            raise GenerationError("AI_TIMEOUT", "Час очікування AI вичерпано", 504) from exc

        tickets.settle(db, reservation_id, success=True)
        db.commit()
        reservation_id = None
        return product
    except GenerationError as exc:
        refund_ticket()
        raise HTTPException(exc.status, detail={"code": exc.code, "message": exc.message}) from exc
    except HTTPException:
        refund_ticket()
        raise
    except Exception as exc:
        refund_ticket()
        raise HTTPException(502, detail={"code": "AI_UNAVAILABLE", "message": "Не вдалося створити картку з фото"}) from exc
    finally:
        if acquired:
            product_image_generation_slots.release()
        await file.close()


@router.post("/ai/products/map-draft", response_model=CardInput)
def map_generated_product_draft(
    payload: ProductDraftMapping,
    workspace: Workspace = Depends(write_workspace),
    db: Session = Depends(get_db),
) -> dict:
    try:
        return to_pim_draft(
            payload.product,
            sku=payload.sku,
            image_urls=payload.image_urls,
            db=db,
            workspace_id=workspace.id,
        )
    except ValueError as exc:
        raise HTTPException(422, detail=str(exc)) from exc


@router.get("/assets/{asset_id}")
def asset_image(asset_id: str, workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    asset = get_asset(db, workspace, asset_id, user)
    return FileResponse(PRIVATE_DIR / Path(asset.filename).name, media_type="image/jpeg", headers={"Cache-Control": "private, no-store"})


@router.get("/ai/tickets")
def ticket_status(workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    orders = list(db.scalars(select(TicketPackRequest).where(TicketPackRequest.workspace_id == workspace.id).order_by(TicketPackRequest.created_at.desc()).limit(10))) if workspace.owner_id == user.id and not user.is_guest else []
    from app.services.ai import workspace_provider
    with workspace_provider.use(workspace_provider.resolve(db, workspace.id)):
        info = vision.capabilities()
    return {**tickets.balance(db, workspace, user), **info,
        "orders": [{"id": order.id, "quantity": order.quantity, "status": order.status, "created_at": order.created_at.isoformat() + "Z"} for order in orders]}


@router.post("/ai/ticket-pack-requests", status_code=201)
def order_pack(payload: TicketPackInput, workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    rate_limit(db, "ticket-pack:" + workspace.id + ":" + user.id, 20, 3600)
    order = tickets.order_pack(db, workspace, user, payload.quantity, payload.request_key)
    db.commit()
    return {"id": order.id, "quantity": order.quantity, "status": order.status, "payment_connected": False,
            "message": "Заявку збережено. Оплата пакетів ще не підключена; квитки не нараховано."}


def owned_action(db, workspace, user, identifier=None, key=None):
    query = select(AiAction).where(AiAction.workspace_id == workspace.id)
    query = query.where(AiAction.id == identifier) if identifier else query.where(AiAction.request_key == key)
    action = db.scalar(query)
    if not action or (action.user_id != user.id and workspace.owner_id != user.id):
        fail(404, "AI-дію не знайдено")
    return action


@router.get("/ai/actions/by-key/{request_key}")
def action_by_key(request_key: str, workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    return magic_queue.serialize(owned_action(db, workspace, user, key=request_key))


@router.get("/ai/actions/{action_id}")
def action_state(action_id: str, workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    return magic_queue.serialize(owned_action(db, workspace, user, identifier=action_id))


@router.post("/ai/actions", status_code=202)
def start_magic(payload: MagicInput, workspace: Workspace = Depends(write_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    rate_limit(db, "magic:" + workspace.id, 60, 3600)
    lock_workspace(db, workspace)
    fingerprint = hashlib.sha256(json.dumps(payload.model_dump(mode="json", exclude={"request_key"}), sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    previous = db.scalar(select(AiAction).where(AiAction.workspace_id == workspace.id, AiAction.request_key == payload.request_key))
    if previous:
        if previous.fingerprint != fingerprint or previous.user_id != user.id:
            fail(409, "Ключ AI-дії вже використано для інших даних")
        return magic_queue.serialize(previous)
    from app.services.ai import workspace_provider
    provider_config = workspace_provider.resolve(db, workspace.id)
    with workspace_provider.use(provider_config):
        vision.ensure_provider()
    if not settings.run_workers:
        fail(503, "Обробник AI-завдань вимкнено")
    if db.scalar(select(func.count()).select_from(AiAction).where(AiAction.workspace_id == workspace.id, AiAction.status.in_(magic_queue.ACTIVE))) >= 3:
        fail(429, "Дочекайтеся завершення поточних AI-дій")
    card = None
    if payload.card_id:
        card = db.scalar(select(Card).where(Card.workspace_id == workspace.id, Card.id == payload.card_id))
        if not card:
            fail(404, "Товар не знайдено")
        if card.version != payload.version:
            fail(409, "Товар змінено іншим учасником. Оновіть його перед генерацією")
    if payload.asset_id:
        filename = get_asset(db, workspace, payload.asset_id, user).filename
    elif card and card.image_path:
        filename = Path(card.image_path).name
    else:
        fail(422, "Завантажте фото з пристрою для аналізу Gemini")
    reservation = tickets.reserve(db, workspace, user, "magic:" + payload.request_key)
    action = AiAction(workspace_id=workspace.id, user_id=user.id, request_key=payload.request_key, fingerprint=fingerprint,
        image_path=filename, reservation_id=reservation.id, input={**payload.model_dump(mode="json"), **provider_config["metadata"]})
    db.add(action); db.flush(); db.commit()
    return magic_queue.serialize(action)


@router.post("/ai/actions/{action_id}/cancel")
def cancel_magic(action_id: str, workspace: Workspace = Depends(write_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    lock_workspace(db, workspace)
    action = owned_action(db, workspace, user, identifier=action_id)
    magic_queue.failure(db, action, "AI-дію скасовано. Резерв квитка повернуто", status="cancelled")
    db.commit()
    return magic_queue.serialize(action)


# ===== Bulk Operations =====

@router.patch("/products/bulk")
@router.patch("/products/batch/actions/status")
def bulk_update_products(
    payload: BulkUpdateInput,
    workspace: Workspace = Depends(write_workspace),
    user: User = Depends(current_user),
    db: Session = Depends(get_db)
):
    rate_limit(db, "bulk-update:" + workspace.id, 10, 3600)
    lock_workspace(db, workspace)
    updates = {item.id: item for item in payload.updates}
    if len(updates) != len(payload.updates):
        fail(422, "Кожен товар можна вказати лише один раз")
    cards = selected_cards(db, workspace.id, list(updates))
    if any(card.version != updates[card.id].version for card in cards):
        fail(409, "Один із вибраних товарів уже змінено. Оновіть каталог")
    role = role_for(db, workspace, user)
    for card in cards:
        changes = updates[card.id].model_dump(exclude={"id", "version"}, exclude_unset=True)
        if role == "content_editor" and not set(changes) <= {"title", "description", "category", "attributes", "tags"}:
            fail(403, "Редактор контенту може змінювати лише вміст картки")
        if "status" in changes:
            require_permission(db, workspace, user, "products:review")
            if changes["status"] not in {"confirmed", "pending_review", "draft", "archived", "approved", "published"}:
                fail(422, "Невідомий статус товару")
            if changes["status"] in {"confirmed", "approved", "published"} and not (changes.get("description", card.description) or "").strip():
                fail(422, "Перед активацією заповніть опис кожного товару")
        if "tags" in changes:
            changes["seo_tags"] = changes.pop("tags") or []
        for key, value in changes.items():
            if value is None and key != "price":
                fail(422, "Укажіть значення для змінюваного поля")
            setattr(card, key, value)
        card.version += 1
        log_card(db, card, "catalog", "success", "Застосовано групові зміни")
    db.commit()
    return {"updated": [card_data(card) for card in cards], "errors": [], "updated_count": len(cards), "error_count": 0}


# ===== Extended Product List with Marketplace Readiness =====

@router.get("/products")
def list_products(
    q: str = "",
    offset: int = 0,
    limit: int = 50,
    source: str = "",
    category: str = "",
    workspace: Workspace = Depends(ready_workspace),
    user: User = Depends(current_user),
    db: Session = Depends(get_db)
):
    """List products with marketplace readiness info."""
    query = select(Card).where(Card.workspace_id == workspace.id, Card.deleted_at.is_(None))
    
    if q:
        query = query.where(Card.title.ilike(f"%{q}%") | Card.sku.ilike(f"%{q}%"))
    if source:
        query = query.where(Card.origin == source)
    if category:
        query = query.where(Card.category == category)
    
    query = query.order_by(Card.updated_at.desc()).offset(offset).limit(limit)
    cards = db.scalars(query).all()
    
    # Get total count
    from sqlalchemy import func
    count_query = select(func.count()).select_from(Card).where(Card.workspace_id == workspace.id, Card.deleted_at.is_(None))
    if q:
        count_query = count_query.where(Card.title.ilike(f"%{q}%") | Card.sku.ilike(f"%{q}%"))
    if source:
        count_query = count_query.where(Card.origin == source)
    if category:
        count_query = count_query.where(Card.category == category)
    total = db.scalar(count_query)
    
    # Add marketplace readiness
    from app.services.category_schema import get_marketplace_readiness, get_all_categories
    all_categories = get_all_categories()
    
    items = []
    for card in cards:
        item = card_data(card)
        readiness = {}
        enabled = {k for k, v in (card.marketplaces or {}).items() if v}
        for mp in enabled:
            if card.category in all_categories:
                readiness[mp] = get_marketplace_readiness(card.category, mp, item)
            else:
                readiness[mp] = {"status": "not_enabled", "missing_fields": [], "invalid_fields": []}
        item["marketplace_readiness"] = readiness
        item["images_count"] = len(card.image_urls or [])
        item["last_synced_at"] = None  # Would come from sync logs
        items.append(item)
    
    return {"items": items, "total": total}
