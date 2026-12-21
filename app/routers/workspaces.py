from __future__ import annotations

from typing import Literal
from pathlib import Path
from datetime import UTC, datetime
from fastapi import APIRouter, Depends, Query
from fastapi.responses import FileResponse
from sqlalchemy import case, func, or_, select, update
from sqlalchemy.orm import Session

from app.config import PROJECT_ROOT, settings
from app.database.session import get_db
from app.models.saas import Card, Connection, User, Workspace
from app.schemas.saas import CardCreate, CardEdit, CardInput, CatalogRecovery, ConnectionInput, Context, DemoCatalogInput, Selection, StockCardEdit
from app.services.category_validation import validate_product_against_schema
from app.services.saas_core import card_data, lock_workspace, log_card, new_workspace, reserve_cards, selected_cards
from app.services.security import cipher, current_user, fail, ready_workspace, require_account, require_owner, workspace_access
from app.schemas.prom import PromTokenInput
from app.schemas.integration_credentials import IntegrationCredentialInput, OpenRouterConfigInput
from app.schemas.review import ReviewSelection
from app.services import prom_credentials
from app.services.rbac import create_workspace_product, write_workspace, review_workspace, trash_workspace, require_permission, role_for
from app.services.trash import move_to_trash

router = APIRouter(prefix="/api/v1", tags=["Workspaces and products"])
PRIVATE_DIR = PROJECT_ROOT / ".runtime" / "images"


@router.get("/workspaces/{workspace_id}/attribute-catalog")
def attribute_catalog(q: str = Query("", max_length=150), category_id: str = Query("", max_length=30),
                      workspace: Workspace = Depends(ready_workspace)):
    from app.services.attribute_catalog import search
    return search(q, category_id)


@router.post("/workspaces")
def create_workspace(payload: Context, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    count = db.scalar(select(func.count()).select_from(Workspace).where(Workspace.owner_id == user.id))
    if count >= 10:
        fail(409, "Доступно до 10 робочих просторів")
    workspace = new_workspace(db, user, payload.workspace_name, payload.account_type)
    db.commit()
    return {"id": workspace.id, "name": workspace.name}


@router.get("/workspaces/{workspace_id}/products")
def list_cards(q: str = "", offset: int = 0, limit: int = 100, source: str = "", category: str = "",
               workspace: Workspace = Depends(ready_workspace), db: Session = Depends(get_db),
               search_fields: Literal["catalog", "command"] = "catalog",
               status: Literal["", "active", "draft", "archived"] = "",
               sort: Literal["", "title", "sku", "category", "status", "price", "cost_price", "stock", "margin"] = "",
               direction: Literal["asc", "desc"] = "asc"):
    from app.services.catalog_view import ORIGINS, catalog_summary, origin_expression
    if offset < 0 or not 1 <= limit <= 200 or len(q) > 200 or len(category) > 150 or (source and source not in ORIGINS):
        fail(422, "Некоректні параметри сторінки")
    origin = origin_expression()
    query = select(Card, origin.label("origin")).where(Card.workspace_id == workspace.id)
    if source:
        query = query.where(origin == source)
    if category:
        query = query.where(Card.category == category)
    active = ("confirmed", "synced", "active", "approved", "published")
    if status == "active":
        query = query.where(Card.status.in_(active))
    elif status == "draft":
        query = query.where(Card.status.not_in((*active, "archived")))
    elif status == "archived":
        query = query.where(Card.status == "archived")
    unicode_search = q and not q.isascii() and db.get_bind().dialect.name == "sqlite"
    fields = [Card.title, Card.sku]
    if search_fields == "command":
        fields += [Card.category, Card.attributes["brand"].as_string(), Card.attributes["Бренд"].as_string()]
    if q and not unicode_search:
        escaped = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        query = query.where(or_(*(field.ilike(f"%{escaped}%", escape="\\") for field in fields)))
    column = {
        "price": Card.price, "cost_price": Card.cost_price, "stock": Card.stock,
        "margin": case((Card.price > 0, (Card.price - Card.cost_price) * 100.0 / func.nullif(Card.price, 0)), else_=None),
        "title": func.lower(Card.title), "sku": func.lower(Card.sku),
        "category": func.lower(Card.category), "status": func.lower(Card.status),
    }.get(sort)
    order = Card.created_at.desc() if column is None else (column.asc() if direction == "asc" else column.desc()).nulls_last()
    query = query.order_by(order, Card.id)
    if unicode_search:
        term = q.casefold()
        matches = [row[0] for row in db.execute(query.with_only_columns(Card.id, *fields))
                   if any(term in str(value or "").casefold() for value in row[1:])]
        total = len(matches)
        cards = db.execute(query.where(Card.id.in_(matches[offset:offset + limit])))
    else:
        total = db.scalar(select(func.count()).select_from(query.order_by(None).subquery()))
        cards = db.execute(query.offset(offset).limit(limit))
    return {"items": [{**card_data(card), "origin": value} for card, value in cards], "total": total,
            "summary": catalog_summary(db, workspace.id)}


@router.post("/workspaces/{workspace_id}/products")
def create_card(payload: CardCreate, workspace: Workspace = Depends(create_workspace_product), user: User = Depends(current_user), db: Session = Depends(get_db)):
    lock_workspace(db, workspace)
    if payload.client_id:
        existing = db.scalar(select(Card).where(Card.id == payload.client_id, Card.workspace_id == workspace.id).execution_options(include_deleted=True))
        if existing:
            if existing.deleted_at is not None or existing.sku != payload.sku:
                fail(409, "Цей запит на створення товару вже використано")
            return card_data(existing)
    if payload.category:
        validation = validate_product_against_schema(db, workspace.id, payload.category, payload.model_dump())
        if not validation["valid"]:
            errors = "; ".join(e["message"] for e in validation["errors"])
            fail(422, f"Validation failed for category '{payload.category}': {errors}")

    reserve_cards(db, workspace, user)
    if db.scalar(select(Card.id).where(Card.workspace_id == workspace.id, Card.sku == payload.sku).execution_options(include_deleted=True)):
        fail(409, "SKU вже є в каталозі або кошику. Відновіть товар із кошика або змініть SKU")
    card = Card(workspace_id=workspace.id, id=payload.client_id, **payload.model_dump(exclude={"client_id"}))
    db.add(card)
    db.flush()
    from app.services.product_assets import bind_assets
    bind_assets(db, workspace, card, payload.image_urls, user)
    log_card(db, card, "catalog", "success", "Картку створено")
    db.commit()
    return card_data(card)


@router.put("/workspaces/{workspace_id}/products/{card_id}")
def edit_card(card_id: str, payload: CardEdit, workspace: Workspace = Depends(write_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    lock_workspace(db, workspace)
    card = selected_cards(db, workspace.id, [card_id])[0]
    if payload.client_mutation_id and payload.client_mutation_id == card.last_catalog_mutation:
        return card_data(card)
    values = payload.model_dump(exclude={"version", "remove_original_image", "client_mutation_id"}, exclude_unset=True)
    if role_for(db, workspace, user) == "content_editor":
        editable = {"title", "description", "short_summary", "category", "attributes", "translations",
                    "image_urls", "image_metadata", "seo_tags", "marketplace_overrides"}
        if any(key not in editable and value != getattr(card, key) for key, value in values.items()):
            fail(403, "Редактор контенту може змінювати лише вміст картки")
        if "marketplace_overrides" in values:
            old = card.marketplace_overrides or {}
            new = values["marketplace_overrides"]
            if any(old.get(channel, {}).get(field) != new.get(channel, {}).get(field)
                   for channel in old.keys() | new.keys() for field in ("customPrice", "categoryCode")):
                fail(403, "Редактор контенту не може змінювати ціну або код категорії каналу")
    
    # Validate against category schema if category is being changed or attributes are updated
    category = values.get("category", card.category)
    if category and (values.get("attributes") is not None or values.get("category") is not None):
        # Merge existing card data with new values for validation
        validation_payload = {**card_data(card), **values}
        validation = validate_product_against_schema(db, workspace.id, category, validation_payload)
        if not validation["valid"]:
            errors = "; ".join(e["message"] for e in validation["errors"])
            fail(422, f"Validation failed for category '{category}': {errors}")

    if card.version != payload.version:
        fail(409, "Картку вже змінено. Оновіть таблицю перед збереженням")
    if "image_urls" in values:
        from app.services.product_assets import bind_assets
        bind_assets(db, workspace, card, values["image_urls"], user)
    if payload.remove_original_image:
        card.image_path = None
    for key, value in values.items():
        setattr(card, key, value)
    card.version += 1
    card.last_catalog_mutation = payload.client_mutation_id
    card.status = "draft"
    db.flush()
    log_card(db, card, "catalog", "success", "Зміни збережено")
    db.commit()
    return card_data(card)


@router.patch("/workspaces/{workspace_id}/products/{card_id}/stock")
def update_stock(card_id: str, payload: StockCardEdit, workspace: Workspace = Depends(ready_workspace),
                 user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_permission(db, workspace, user, "products:stock")
    lock_workspace(db, workspace)
    card = selected_cards(db, workspace.id, [card_id])[0]
    if card.version != payload.version:
        fail(409, "Картку вже змінено. Оновіть каталог")
    card.stock = payload.stock
    card.version += 1
    log_card(db, card, "catalog", "success", "Залишок товару оновлено")
    db.commit()
    return card_data(card)


@router.post("/workspaces/{workspace_id}/products/catalog/recover")
def recover_catalog(payload: CatalogRecovery, workspace: Workspace = Depends(create_workspace_product),
                    user: User = Depends(current_user), db: Session = Depends(get_db)):
    from app.models.enterprise import AuditLog
    lock_workspace(db, workspace)
    any_card = db.scalar(select(Card.id).where(Card.workspace_id == workspace.id).limit(1).execution_options(include_deleted=True))
    prior_removal = db.scalar(select(AuditLog.id).where(AuditLog.workspace_id == workspace.id, or_(
        AuditLog.action == "catalog_reset",
        (AuditLog.action.in_(["trash", "purge"])) & (AuditLog.entity_id.in_([item.id for item in payload.cards])),
    )).limit(1))
    if any_card or prior_removal:
        return {"restored": False, "items": []}
    return {"restored": True, "items": add_catalog_cards(db, workspace, user, payload.cards, "Товар відновлено з локальної копії")}


@router.post("/workspaces/{workspace_id}/products/catalog/demo")
def add_demo_catalog(payload: DemoCatalogInput, workspace: Workspace = Depends(create_workspace_product),
                     user: User = Depends(current_user), db: Session = Depends(get_db)):
    lock_workspace(db, workspace)
    if workspace.product_count or db.scalar(select(Card.id).where(Card.workspace_id == workspace.id).limit(1)):
        fail(409, "Демо-товари можна завантажити в порожній каталог")
    return {"items": add_catalog_cards(db, workspace, user, payload.cards, "Додано демонстраційний товар")}


def add_catalog_cards(db, workspace, user, payload, message):
    from app.services.product_assets import bind_assets
    reserve_cards(db, workspace, user, len(payload))
    cards = []
    for item in payload:
        card = Card(workspace_id=workspace.id, **item.model_dump())
        db.add(card)
        db.flush()
        bind_assets(db, workspace, card, item.image_urls, user)
        log_card(db, card, "catalog", "success", message)
        cards.append(card)
    db.commit()
    return [card_data(card) for card in cards]

@router.post("/workspaces/{workspace_id}/products/confirm")
def confirm_cards(payload: Selection, workspace: Workspace = Depends(review_workspace), db: Session = Depends(get_db)):
    # Kept for existing API clients; the current UI uses version-bound /review.
    return {"confirmed": review_selection(db, workspace, payload.card_ids)["confirmed"]}


@router.post("/workspaces/{workspace_id}/products/review")
def review_cards(payload: ReviewSelection, workspace: Workspace = Depends(review_workspace), db: Session = Depends(get_db)):
    return review_selection(db, workspace, payload.card_ids, payload.versions)


def review_selection(db, workspace, card_ids, versions=None):
    lock_workspace(db, workspace)
    cards = selected_cards(db, workspace.id, card_ids)
    if versions is not None and any(card.version != versions[card.id] for card in cards):
        fail(409, "Вибрану картку вже змінено. Оновіть каталог, перевірте дані й виберіть товар повторно")
    for card in cards:
        from app.services.rich_text import plain_text
        if not card.title.strip() or not card.sku.strip() or not plain_text(card.description).strip():
            fail(422, "Перед підтвердженням заповніть артикул, назву та опис")
    for card in cards:
        if card.status not in {"confirmed", "synced"}:
            card.status, card.version = "confirmed", card.version + 1
            log_card(db, card, "review", "success", "Картку підтверджено користувачем")
    db.commit()
    return {"confirmed": len(cards), "versions": {card.id: card.version for card in cards}}


@router.delete("/workspaces/{workspace_id}/products/{card_id}")
def delete_card(card_id: str, workspace: Workspace = Depends(trash_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    lock_workspace(db, workspace)
    card = selected_cards(db, workspace.id, [card_id])[0]
    move_to_trash(db, workspace, card, user)
    db.commit()
    return {"status": "ok"}


@router.post("/workspaces/{workspace_id}/workspace/reset-data")
def reset_workspace_data(workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    require_owner(db, workspace, user)
    lock_workspace(db, workspace)
    now = datetime.now(UTC).replace(tzinfo=None)
    db.execute(update(Card).where(Card.workspace_id == workspace.id, Card.deleted_at.is_(None)).values(
        deleted_at=now,
        deleted_by=user.id,
        version=Card.version + 1,
    ).execution_options(workspace_expiry=True))
    workspace.product_count = 0
    from app.services.product_lifecycle import record_audit
    record_audit(db, workspace.id, "catalog", workspace.id, "catalog_reset", {})
    db.commit()
    return {"status": "reset", "product_count": 0}


def _openrouter_status(db: Session, workspace: Workspace, user: User) -> dict:
    row = db.scalar(
        select(Connection).where(
            Connection.workspace_id == workspace.id,
            Connection.destination == "api_router",
        )
    )
    has_workspace_key = bool(row and row.secret)
    has_server_key = bool(settings.openrouter_api_key.get_secret_value())
    row_config = row.config if row and isinstance(row.config, dict) else {}
    selected_model = (
        row_config.get("model")
        if isinstance(row_config.get("model"), str) and row_config.get("model")
        else settings.openrouter_model
    )
    return {
        "configured": has_workspace_key,
        "verified": bool(row_config.get("inference_verified")) if has_workspace_key else False,
        "source": "workspace" if has_workspace_key else "server" if has_server_key else "none",
        "model": selected_model,
        "default_model": settings.openrouter_model,
        "free_only": settings.ai_free_only,
        "can_manage": not user.is_guest and workspace.owner_id == user.id,
    }


@router.get("/workspaces/{workspace_id}/integration-credentials")
def integration_credentials(workspace: Workspace = Depends(ready_workspace), db: Session = Depends(get_db)):
    rows = {
        row.destination: row
        for row in db.scalars(
            select(Connection).where(
                Connection.workspace_id == workspace.id,
                Connection.destination.in_(["rozetka", "shopify", "api_router"]),
            )
        )
    }
    items = []
    for platform in ("rozetka", "shopify", "api_router"):
        row = rows.get(platform)
        configured = bool(row and row.secret)
        verified = bool(row.config.get("verified")) if configured and isinstance(row.config, dict) else False
        items.append({"platform": platform, "configured": configured, "verified": verified})
    return {"items": items}


@router.put("/workspaces/{workspace_id}/integration-credentials")
def save_integration_credential(payload: IntegrationCredentialInput, workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    require_owner(db, workspace, user)
    lock_workspace(db, workspace)
    connection = db.scalar(select(Connection).where(Connection.workspace_id == workspace.id,
                                                   Connection.destination == payload.platform))
    if not connection:
        connection = Connection(workspace_id=workspace.id, destination=payload.platform, config={})
        db.add(connection)
    connection.secret = cipher().encrypt(payload.token.get_secret_value().encode()).decode()
    # Saving credentials is not a claim that a remote API has been tested.
    existing_config = dict(connection.config) if isinstance(connection.config, dict) else {}
    existing_config["verified"] = False
    connection.config = existing_config
    db.commit()
    return {"platform": payload.platform, "configured": True, "verified": False}


@router.delete("/workspaces/{workspace_id}/integration-credentials/{platform}")
def delete_integration_credential(
    platform: Literal["rozetka", "shopify", "api_router"],
    workspace: Workspace = Depends(ready_workspace),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    require_account(user)
    require_owner(db, workspace, user)
    lock_workspace(db, workspace)
    connection = db.scalar(
        select(Connection).where(Connection.workspace_id == workspace.id, Connection.destination == platform)
    )
    if connection:
        connection.secret = None
        existing_config = dict(connection.config) if isinstance(connection.config, dict) else {}
        existing_config["verified"] = False
        connection.config = existing_config
        db.commit()
    return {"platform": platform, "configured": False, "verified": False}


@router.get("/workspaces/{workspace_id}/integrations/openrouter")
def get_openrouter_integration(
    workspace: Workspace = Depends(ready_workspace),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    return _openrouter_status(db, workspace, user)


@router.put("/workspaces/{workspace_id}/integrations/openrouter")
def save_openrouter_integration(
    payload: OpenRouterConfigInput,
    workspace: Workspace = Depends(ready_workspace),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    require_account(user)
    require_owner(db, workspace, user)
    lock_workspace(db, workspace)
    connection = db.scalar(
        select(Connection).where(Connection.workspace_id == workspace.id, Connection.destination == "api_router")
    )
    if not connection:
        connection = Connection(workspace_id=workspace.id, destination="api_router", config={})
        db.add(connection)
    existing_config = dict(connection.config) if isinstance(connection.config, dict) else {}
    if payload.token is not None:
        connection.secret = cipher().encrypt(payload.token.get_secret_value().encode()).decode()
        existing_config["verified"] = False
        existing_config["inference_verified"] = False
    if payload.model is not None:
        if existing_config.get("model") != payload.model:
            existing_config.update(verified=False, inference_verified=False)
        existing_config["model"] = payload.model
    connection.config = existing_config
    db.commit()
    return _openrouter_status(db, workspace, user)


@router.delete("/workspaces/{workspace_id}/integrations/openrouter")
def delete_openrouter_integration(
    workspace: Workspace = Depends(ready_workspace),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    require_account(user)
    require_owner(db, workspace, user)
    lock_workspace(db, workspace)
    connection = db.scalar(
        select(Connection).where(Connection.workspace_id == workspace.id, Connection.destination == "api_router")
    )
    if connection:
        connection.secret = None
        connection.config = {"verified": False}
        db.commit()
    return _openrouter_status(db, workspace, user)


@router.post("/workspaces/{workspace_id}/integrations/openrouter/test")
async def test_openrouter(workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    from app.services.ai import openrouter, workspace_provider
    from app.services.ai.openrouter_transport import call_openrouter, choice_text
    from app.services.security import rate_limit
    require_account(user)
    require_owner(db, workspace, user)
    rate_limit(db, "openrouter-test:" + workspace.id, 20, 3600)
    config = workspace_provider.resolve(db, workspace.id)
    db.commit()
    with workspace_provider.use(config):
        openrouter.ensure_provider()
        token = openrouter.api_key()
        model = openrouter.model()
        status, _ = await call_openrouter(token)
        output = {}
        if status == 200:
            status, output = await call_openrouter(token, {
                "model": model, "max_tokens": 20, "temperature": 0,
                "messages": [{"role": "user", "content": "Відповідай одним словом українською: Готово"}],
            })
    verified = status == 200 and bool(choice_text(output))
    row = db.scalar(
        select(Connection).where(
            Connection.workspace_id == workspace.id,
            Connection.destination == "api_router",
        )
    )
    if row and row.secret and config.get("workspace_key") and cipher().decrypt(row.secret.encode()).decode() == token:
        row_config = dict(row.config) if isinstance(row.config, dict) else {}
        if (row_config.get("model") or settings.openrouter_model) == model:
            row_config.update(verified=verified, inference_verified=verified)
            row.config = row_config
            db.commit()
    if not verified:
        fail(429 if status == 429 else 502, "OpenRouter не підтвердив генерацію. Перевірте ключ, баланс і модель")
    return {"verified": True, "inference_verified": True, "message": "OpenRouter підтвердив з’єднання та генерацію"}


@router.get("/workspaces/{workspace_id}/products/{card_id}/image")
def card_image(card_id: str, workspace: Workspace = Depends(ready_workspace), db: Session = Depends(get_db)):
    card = selected_cards(db, workspace.id, [card_id])[0]
    if not card.image_path:
        fail(404, "Фото не знайдено")
    path = PRIVATE_DIR / Path(card.image_path).name
    if not path.is_file():
        fail(404, "Фото не знайдено")
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "private, no-store"})


@router.get("/workspaces/{workspace_id}/connections")
def connections(workspace: Workspace = Depends(ready_workspace), db: Session = Depends(get_db)):
    from app.services.sheets_client import service_account_email
    return {"items": [{"destination": c.destination, "config": c.config, "configured": bool(workspace.prom_api_token_encrypted or c.secret) if c.destination == "prom" else bool(c.config.get("spreadsheet_id") or c.config.get("webhook_url"))} for c in db.scalars(select(Connection).where(Connection.workspace_id == workspace.id))], "service_account_email": service_account_email()}


@router.put("/workspaces/{workspace_id}/connections")
def save_connection(payload: ConnectionInput, workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    require_owner(db, workspace, user)
    lock_workspace(db, workspace)
    connection = db.scalar(select(Connection).where(Connection.workspace_id == workspace.id, Connection.destination == payload.destination))
    if not connection:
        connection = Connection(workspace_id=workspace.id, destination=payload.destination)
        db.add(connection)
    if payload.destination == "google_sheets":
        from app.services.integrations.google_sheets import GoogleSheetsIntegration
        spreadsheet_id = GoogleSheetsIntegration.spreadsheet_id_from_url(payload.spreadsheet_id)
        connection.config = {"spreadsheet_id": spreadsheet_id, "worksheet": payload.worksheet}
    elif payload.destination in {"prom", "rozetka", "shopify", "api_router"}:
        if payload.token:
            try:
                parsed = PromTokenInput(prom_api_token=payload.token)
            except ValueError:
                fail(422, "Токен містить некоректні символи")
            db.flush()
            prom_credentials.save_token(db, workspace, parsed.prom_api_token.get_secret_value())
        if payload.webhook_url:
            connection.config = {
                **(connection.config or {}),
                "webhook_url": payload.webhook_url,
                "webhook_secret": payload.webhook_secret,
            }
        if not (workspace.prom_api_token_encrypted or connection.secret or connection.config.get("webhook_url")):
            fail(422, "Вкажіть API-токен або webhook URL")
    db.commit()
    return {"status": "ok"}
