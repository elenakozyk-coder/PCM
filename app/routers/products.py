"""Tenant-scoped product duplication, including independently owned photos."""
from copy import deepcopy
from pathlib import Path
import shutil
import time
from uuid import uuid4

from fastapi import APIRouter, Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.models.ai_economy import ProductAsset
from app.models.saas import Card, User, Workspace
from app.services import product_assets
from app.services.rbac import require_permission
from app.services.saas_core import card_data, lock_workspace, log_card, reserve_cards
from app.services.security import current_user, fail, rate_limit, ready_workspace, workspace_access

router = APIRouter(prefix="/api/v1", tags=["Products"])


def product_workspace(request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    identifier = request.path_params.get("workspace_id") or request.query_params.get("workspace_id") or getattr(request.state, "worker_workspace_id", None) or user.workspace_id
    if not identifier: fail(404, "Робочий простір не знайдено")
    return ready_workspace(workspace_access(str(identifier), request, user, db), user)


@router.api_route("/workspaces/{workspace_id}/products/{product_id}", methods=["PATCH", "POST"], include_in_schema=False)
@router.api_route("/products/{product_id}", methods=["PATCH", "POST", "DELETE"], include_in_schema=False)
@router.post("/products", include_in_schema=False)
def unsupported_product_mutation(workspace: Workspace = Depends(product_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    # Authenticate restricted actors before returning 405 for unsupported methods.
    require_permission(db, workspace, user, "products:write")
    fail(405, "Метод не підтримується; використайте маршрут робочого простору")


@router.get("/products")
def products_list(q: str = "", offset: int = 0, limit: int = 100, source: str = "", category: str = "",
                  workspace: Workspace = Depends(product_workspace), db: Session = Depends(get_db)):
    from app.routers.workspaces import list_cards
    return list_cards(q, offset, limit, source, category, workspace, db)


@router.post("/products/{product_id}/duplicate", status_code=201)
@router.post("/workspaces/{workspace_id}/products/{product_id}/duplicate", status_code=201)
def duplicate_product(product_id: str, workspace: Workspace = Depends(product_workspace),
                      user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_permission(db, workspace, user, "products:write")
    rate_limit(db, "duplicate:" + workspace.id, 20, 3600)
    lock_workspace(db, workspace)
    original = db.scalar(select(Card).where(Card.id == product_id, Card.workspace_id == workspace.id))
    if original is None: fail(404, "Товар не знайдено")
    reserve_cards(db, workspace, user)
    suffix = int(time.time()) % 10000
    for attempt in range(10000):
        ending = f"-COPY-{(suffix + attempt) % 10000}"
        sku = original.sku[:100 - len(ending)] + ending
        if not db.scalar(select(Card.id).where(Card.workspace_id == workspace.id, Card.sku == sku).execution_options(include_deleted=True)):
            break
    else: fail(409, "Не вдалося створити унікальний SKU копії")
    excluded = {"id", "workspace_id", "sku", "title", "status", "version", "prom_product_id", "created_at", "updated_at", "deleted_at", "deleted_by", "image_path"}
    values = {column.key: deepcopy(getattr(original, column.key)) for column in Card.__table__.columns if column.key not in excluded}
    copied = Card(workspace_id=workspace.id, sku=sku, title=original.title[:52] + " (Копія)", status="draft", version=1, **values)
    files = []
    try:
        db.add(copied)
        db.flush()
        urls = []
        def copy_file(filename):
            source = product_assets.PRIVATE_DIR / Path(filename).name
            if not source.is_file(): fail(404, "Файл фото не знайдено")
            destination = product_assets.PRIVATE_DIR / (uuid4().hex + source.suffix)
            files.append(destination)
            shutil.copyfile(source, destination)
            return destination.name
        for image in original.image_urls or []:
            match = product_assets.ASSET_URL.fullmatch(image)
            if not match:
                urls.append(image)
                continue
            if match[1] != workspace.id: fail(422, "Фото належить іншому простору")
            asset = product_assets.get_asset(db, workspace, match[2], user)
            clone = ProductAsset(workspace_id=workspace.id, user_id=user.id, card_id=copied.id,
                                 filename=copy_file(asset.filename), label=asset.label)
            db.add(clone)
            db.flush()
            urls.append(product_assets.url(clone))
        copied.image_urls = urls
        if original.image_path: copied.image_path = copy_file(original.image_path)
        log_card(db, copied, "catalog", "success", "Створено копію товару")
        db.commit()
    except Exception:
        db.rollback()
        for filename in files: filename.unlink(missing_ok=True)
        raise
    return card_data(copied)
