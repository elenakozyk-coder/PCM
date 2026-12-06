from datetime import UTC, datetime, timedelta
from pathlib import Path
import re

from sqlalchemy import and_, or_, select

from app.config import PROJECT_ROOT
from app.models.ai_economy import AiAction, ProductAsset
from app.models.saas import Card, Workspace
from app.services.security import fail
from app.services.saas_core import lock_workspace

PRIVATE_DIR = PROJECT_ROOT / ".runtime" / "images"
ASSET_URL = re.compile(r"^/api/v1/workspaces/([a-f0-9]{32})/assets/([a-f0-9]{32})$")


def url(asset):
    return f"/api/v1/workspaces/{asset.workspace_id}/assets/{asset.id}"


def get_asset(db, workspace, asset_id, user):
    asset = db.get(ProductAsset, asset_id)
    if not asset or asset.workspace_id != workspace.id or (not asset.card_id and asset.user_id != user.id and workspace.owner_id != user.id):
        fail(404, "Фото не знайдено")
    if not asset.card_id and asset.created_at < datetime.now(UTC).replace(tzinfo=None) - timedelta(hours=24):
        fail(410, "Тимчасове фото прострочено. Завантажте його повторно")
    if not (PRIVATE_DIR / Path(asset.filename).name).is_file():
        fail(404, "Файл фото не знайдено")
    return asset


def bind_assets(db, workspace, card, urls, user):
    selected = []
    for value in urls:
        match = ASSET_URL.fullmatch(value)
        if not match:
            continue
        if match[1] != workspace.id:
            fail(422, "Фото належить іншому простору")
        asset = get_asset(db, workspace, match[2], user)
        if asset.card_id and asset.card_id != card.id:
            fail(409, "Для іншого товару завантажте окрему копію фото")
        selected.append(asset.id)
        asset.card_id = card.id
    for asset in db.scalars(select(ProductAsset).where(ProductAsset.workspace_id == workspace.id, ProductAsset.card_id == card.id)):
        if asset.id not in selected:
            asset.card_id, asset.created_at = None, datetime.now(UTC).replace(tzinfo=None)


def cleanup_assets(db):
    expired = datetime.now(UTC).replace(tzinfo=None) - timedelta(hours=24)
    candidates = list(db.scalars(select(ProductAsset).join(Workspace).outerjoin(Card, Card.id == ProductAsset.card_id)
        .where(Workspace.security_locked_at.is_(None), or_(and_(ProductAsset.card_id.is_not(None), Card.id.is_(None)), and_(ProductAsset.card_id.is_(None), ProductAsset.created_at < expired)))
        .order_by(ProductAsset.created_at).limit(200).execution_options(include_deleted=True)))
    files = []
    for asset in candidates:
        workspace = db.get(Workspace, asset.workspace_id)
        lock_workspace(db, workspace, allow_locked=True)
        if workspace.security_locked_at:
            continue
        db.refresh(asset)
        bound = db.scalar(select(Card.id).where(Card.id == asset.card_id).execution_options(include_deleted=True)) if asset.card_id else None
        expired = asset.created_at < datetime.now(UTC).replace(tzinfo=None) - timedelta(hours=24)
        if (asset.card_id and not bound) or (not asset.card_id and expired):
            if db.scalar(select(AiAction.id).where(AiAction.image_path == asset.filename, AiAction.status.in_(["queued", "processing", "awaiting_unlock"]))):
                continue
            files.append(PRIVATE_DIR / Path(asset.filename).name)
            db.delete(asset)
    db.commit()
    for path in files:
        path.unlink(missing_ok=True)
