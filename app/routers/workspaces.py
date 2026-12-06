from __future__ import annotations

from typing import Literal
from pathlib import Path
from datetime import UTC, datetime
import httpx
from fastapi import APIRouter, Depends, Query
from fastapi.responses import FileResponse
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.config import PROJECT_ROOT, settings
from app.database.session import get_db
from app.models.saas import Card, Connection, User, Workspace
from app.schemas.saas import CardEdit, CardInput, ConnectionInput, Context, Selection
from app.services.category_validation import validate_product_against_schema
from app.services.saas_core import card_data, lock_workspace, log_card, new_workspace, reserve_cards, selected_cards
from app.services.security import cipher, current_user, fail, ready_workspace, require_account, require_owner, workspace_access
from app.schemas.prom import PromTokenInput
from app.schemas.integration_credentials import IntegrationCredentialInput, OpenRouterConfigInput
from app.schemas.review import ReviewSelection
from app.services import prom_credentials
from app.services.rbac import write_workspace, review_workspace, trash_workspace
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
def list_cards(q: str = "", offset: int = 0, limit: int = 100, source: str = "", category: str = "", workspace: Workspace = Depends(ready_workspace), db: Session = Depends(get_db)):
    from app.services.catalog_view import ORIGINS, catalog_summary, origin_expression
    if offset < 0 or not 1 <= limit <= 200 or len(q) > 200 or len(category) > 150 or (source and source not in ORIGINS):
        fail(422, "Некоректні параметри сторінки")
    origin = origin_expression()
    query = select(Card, origin.label("origin")).where(Card.workspace_id == workspace.id)
    if source:
        query = query.where(origin == source)
    if category:
        query = query.where(Card.category == category)
    if q:
        escaped = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        query = query.where(Card.title.ilike(f"%{escaped}%", escape="\\") | Card.sku.ilike(f"%{escaped}%", escape="\\"))
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    cards = db.execute(query.order_by(Card.created_at.desc(), Card.id).offset(offset).limit(limit))
    return {"items": [{**card_data(card), "origin": value} for card, value in cards], "total": total,
            "summary": catalog_summary(db, workspace.id)}


@router.post("/workspaces/{workspace_id}/products")
def create_card(payload: CardInput, workspace: Workspace = Depends(write_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    if payload.category:
        validation = validate_product_against_schema(db, workspace.id, payload.category, payload.model_dump())
        if not validation["valid"]:
            errors = "; ".join(e["message"] for e in validation["errors"])
            fail(422, f"Validation failed for category '{payload.category}': {errors}")

    reserve_cards(db, workspace, user)
    if db.scalar(select(Card.id).where(Card.workspace_id == workspace.id, Card.sku == payload.sku).execution_options(include_deleted=True)):
        fail(409, "SKU вже є в каталозі або кошику. Відновіть товар із кошика або змініть SKU")
    card = Card(workspace_id=workspace.id, **payload.model_dump())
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
    values = payload.model_dump(exclude={"version", "remove_original_image"}, exclude_unset=True)
    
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
    card.status = "draft"
    db.flush()
    log_card(db, card, "catalog", "success", "Зміни збережено")
    db.commit()
    return card_data(card)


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
    ))
    workspace.product_count = 0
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
        "verified": bool(row_config.get("verified")) if has_workspace_key else False,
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
    if payload.model is not None:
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
    from app.services.security import rate_limit
    require_account(user)
    require_owner(db, workspace, user)
    rate_limit(db, "openrouter-test:" + workspace.id, 20, 3600)
    config = workspace_provider.resolve(db, workspace.id)
    db.commit()
    with workspace_provider.use(config):
        openrouter.ensure_provider()
        token = openrouter.api_key()
        try:
            async with httpx.AsyncClient(timeout=10, follow_redirects=False, trust_env=False) as client:
                response = await client.get("https://openrouter.ai/api/v1/key", headers={"Authorization": "Bearer " + token})
            if response.status_code == 429:
                fail(429, "OpenRouter: забагато перевірок. Спробуйте пізніше")
            if response.status_code != 200 or not isinstance(response.json().get("data"), dict):
                row = db.scalar(
                    select(Connection).where(
                        Connection.workspace_id == workspace.id,
                        Connection.destination == "api_router",
                    )
                )
                if row and row.secret:
                    row_config = dict(row.config) if isinstance(row.config, dict) else {}
                    row_config["verified"] = False
                    row.config = row_config
                    db.commit()
                fail(502, "OpenRouter не підтвердив ключ. Перевірте налаштування доступу")
        except (httpx.RequestError, ValueError, AttributeError):
            fail(502, "Не вдалося перевірити OpenRouter")
    row = db.scalar(
        select(Connection).where(
            Connection.workspace_id == workspace.id,
            Connection.destination == "api_router",
        )
    )
    if row and row.secret:
        row_config = dict(row.config) if isinstance(row.config, dict) else {}
        row_config["verified"] = True
        row.config = row_config
        db.commit()
    return {"verified": True, "inference_verified": False, "message": "OpenRouter підтвердив ключ. Розпізнавання фото перевіряється під час генерації"}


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
