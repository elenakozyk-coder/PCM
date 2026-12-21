"""Tenant-scoped product duplication, including independently owned photos."""
from copy import deepcopy
from pathlib import Path
import shutil
from uuid import uuid4

from fastapi import APIRouter, Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.models.ai_economy import ProductAsset
from app.models.saas import Card, User, Workspace
from app.services import product_assets
from app.services.rbac import require_permission
from app.services.saas_core import card_data, lock_workspace, log_card, reserve_cards, selected_cards
from app.schemas.review import ReviewSelection
from app.services.trash import move_to_trash
from app.services.security import current_user, fail, rate_limit, ready_workspace, workspace_access

router = APIRouter(prefix="/api/v1", tags=["Products"])


def product_workspace(request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    identifier = request.path_params.get("workspace_id") or request.query_params.get("workspace_id") or getattr(request.state, "worker_workspace_id", None) or user.workspace_id
    if not identifier: fail(404, "Робочий простір не знайдено")
    return ready_workspace(workspace_access(str(identifier), request, user, db), user, db)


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
    require_permission(db, workspace, user, "products:create")
    rate_limit(db, "duplicate:" + workspace.id, 20, 3600)
    lock_workspace(db, workspace)
    return duplicate_cards(db, workspace, user, selected_cards(db, workspace.id, [product_id]))[0]


@router.post("/workspaces/{workspace_id}/products/batch/actions/duplicate", status_code=201)
def bulk_duplicate(payload: ReviewSelection, workspace: Workspace = Depends(product_workspace),
                   user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_permission(db, workspace, user, "products:create")
    rate_limit(db, "duplicate:" + workspace.id, 20, 3600)
    if len(payload.versions) > 100:
        fail(422, "За один раз можна дублювати до 100 товарів")
    originals = versioned_cards(db, workspace, payload)
    copies = duplicate_cards(db, workspace, user, originals)
    return {"items": copies, "sources": {copied["id"]: original.id for copied, original in zip(copies, originals)}}


@router.post("/workspaces/{workspace_id}/products/batch/actions/delete")
def bulk_delete(payload: ReviewSelection, workspace: Workspace = Depends(product_workspace),
                user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_permission(db, workspace, user, "products:trash")
    cards = versioned_cards(db, workspace, payload)
    for card in cards:
        move_to_trash(db, workspace, card, user)
    db.commit()
    return {"deleted": [card.id for card in cards]}


def versioned_cards(db, workspace, payload):
    lock_workspace(db, workspace)
    cards = selected_cards(db, workspace.id, payload.card_ids)
    if any(card.version != payload.versions[card.id] for card in cards):
        fail(409, "Один із вибраних товарів уже змінено. Оновіть каталог")
    return cards


def duplicate_cards(db, workspace, user, originals):
    reserve_cards(db, workspace, user, len(originals))
    skus = set(db.scalars(select(Card.sku).where(Card.workspace_id == workspace.id).execution_options(include_deleted=True)))
    files = []
    try:
        copied = [copy_card(db, workspace, user, original, skus, files) for original in originals]
        db.commit()
    except Exception:
        db.rollback()
        for filename in files:
            filename.unlink(missing_ok=True)
        raise
    return [card_data(card) for card in copied]


def copy_card(db, workspace, user, original, skus, files):
    for attempt in range(1, len(skus) + 2):
        ending = f"-COPY-{attempt}"
        sku = original.sku[:100 - len(ending)] + ending
        if sku not in skus:
            skus.add(sku)
            break
    else: fail(409, "Не вдалося створити унікальний SKU копії")
    excluded = {"id", "workspace_id", "sku", "title", "status", "version", "prom_product_id", "created_at", "updated_at", "deleted_at", "deleted_by", "image_path", "last_catalog_mutation"}
    values = {column.key: deepcopy(getattr(original, column.key)) for column in Card.__table__.columns if column.key not in excluded}
    copied = Card(workspace_id=workspace.id, sku=sku, title=original.title[:52] + " (Копія)", status="draft", version=1, **values)
    db.add(copied)
    db.flush()

    def copy_file(filename):
        source = product_assets.PRIVATE_DIR / Path(filename).name
        if not source.is_file(): fail(404, "Файл фото не знайдено")
        destination = product_assets.PRIVATE_DIR / (uuid4().hex + source.suffix)
        files.append(destination)
        shutil.copyfile(source, destination)
        return destination.name

    urls = []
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
    photo_urls = dict(zip(original.image_urls or [], urls))
    if original.image_path:
        copied.image_path = copy_file(original.image_path)
        prefix = f"/api/v1/workspaces/{workspace.id}/products/"
        photo_urls[prefix + original.id + "/image"] = prefix + copied.id + "/image"
    copied.image_metadata = {photo_urls[url]: value for url, value in (original.image_metadata or {}).items() if url in photo_urls}
    log_card(db, copied, "catalog", "success", "Створено копію товару")
    return copied
