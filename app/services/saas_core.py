from __future__ import annotations

from datetime import datetime
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.config import settings
from app.models.saas import Card, Membership, SyncLog, User, Workspace
from app.services.security import fail
from app.services.plans import PLANS


def new_workspace(db: Session, user: User, name: str, account_type: str) -> Workspace:
    workspace = Workspace(owner_id=user.id, name=name, account_type=account_type)
    db.add(workspace)
    db.flush()
    db.add(Membership(workspace_id=workspace.id, user_id=user.id))
    if not user.workspace_id:
        user.workspace_id = workspace.id
        user.account_type = account_type
    return workspace


def lock_workspace(db: Session, workspace: Workspace, *, allow_locked=False):
    db.execute(update(Workspace).where(Workspace.id == workspace.id).values(product_count=Workspace.product_count))
    db.refresh(workspace)
    from app.services.lockdown import assert_open
    if not allow_locked:
        assert_open(workspace)


def reserve_cards(db: Session, workspace: Workspace, user: User, count: int = 1):
    if count <= 0:
        raise ValueError("The number of SKU slots must be positive")
    # Serialize the plan read and increment to prevent concurrent upgrade/downgrade races.
    lock_workspace(db, workspace)
    limit = settings.guest_sku_limit if user.is_guest else PLANS[workspace.plan]["sku_limit"]
    statement = update(Workspace).where(Workspace.id == workspace.id)
    if user.is_guest or not PLANS[workspace.plan].get("sku_unlimited", False):
        statement = statement.where(Workspace.product_count + count <= limit)
    changed = db.execute(statement.values(product_count=Workspace.product_count + count))
    if changed.rowcount != 1:
        db.rollback()
        fail(409, f"Досягнуто ліміту тарифу: {limit} SKU")


def card_data(card: Card) -> dict:
    fields = ("id", "workspace_id", "sku", "barcode", "title", "description", "short_summary", "category", "price", "cost_price", "stock", "currency", "attributes", "translations", "seo_tags", "marketplaces", "marketplace_overrides", "image_urls", "image_metadata", "height_cm", "width_cm", "length_cm", "weight_kg", "status", "notes", "version")
    data = {key: getattr(card, key) for key in fields}
    for key in ("price", "cost_price", "height_cm", "width_cm", "length_cm", "weight_kg"):
        data[key] = str(data[key]) if data[key] is not None else None
    data["image_url"] = f"/api/v1/workspaces/{card.workspace_id}/products/{card.id}/image" if card.image_path else (card.image_urls[0] if card.image_urls else None)
    data.update(created_at=card.created_at.isoformat() + "Z", updated_at=card.updated_at.isoformat() + "Z")
    return data


def log_card(db: Session, card: Card, destination: str, status: str, message: str, severity=None):
    missing = []
    for field, label in (("barcode", "штрихкод"), ("height_cm", "висота"), ("width_cm", "ширина"), ("length_cm", "довжина"), ("weight_kg", "вага")):
        if getattr(card, field) in (None, ""):
            missing.append(label)
    if status == "success" and missing:
        status = "missing"
        message += ". Відсутні дані: " + ", ".join(missing)
    db.add(SyncLog(workspace_id=card.workspace_id, card_id=card.id, destination=destination, status=status, severity=severity, message=message[:2000], snapshot=card_data(card)))


def selected_cards(db: Session, workspace_id: str, ids: list[str]) -> list[Card]:
    unique = set(ids)
    cards = list(db.scalars(select(Card).where(Card.workspace_id == workspace_id, Card.id.in_(unique)).order_by(Card.created_at)))
    if len(cards) != len(unique):
        fail(404, "Один або кілька товарів не знайдено")
    return cards
