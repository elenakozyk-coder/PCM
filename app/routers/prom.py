import hashlib
import json

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.models.saas import Card, ExportRun, SyncLog, User, Workspace
from app.schemas.prom import PromSyncInput, PromSyncResult, PromTokenInput
from app.schemas.saas import Selection
from app.services import prom_credentials
from app.services.prom_integration import PromError, PromIntegration
from app.services.saas_core import card_data, selected_cards
from app.services.security import current_user, fail, rate_limit, ready_workspace, require_account, require_owner
from app.services.rbac import export_workspace
from app.services.saas_core import lock_workspace
from app.services.achievements import export_credits

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}/prom", tags=["Prom direct JSON API"])


@router.get("/connection")
def connection(workspace: Workspace = Depends(export_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    return {"configured": bool(prom_credentials.encrypted_token(db, workspace)), "can_manage": workspace.owner_id == user.id,
            "supported_fields": ["name", "description", "price"], "unchanged_fields": ["sku", "images"], "can_create_products": False}


@router.put("/connection")
def save_connection(payload: PromTokenInput, workspace: Workspace = Depends(export_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    require_owner(db, workspace, user)
    prom_credentials.save_token(db, workspace, payload.prom_api_token.get_secret_value())
    db.commit()
    return {"configured": True}


@router.post("/connection/test")
async def test_connection(workspace: Workspace = Depends(export_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    token = prom_credentials.read_token(db, workspace)
    rate_limit(db, "prom-test:" + workspace.id, 30, 3600)
    db.commit()
    try:
        await PromIntegration(token).check_connection()
    except PromError as exc:
        # Upstream auth failures must not expire the user's PIM session.
        fail(429 if exc.http_status == 429 else 502, exc.message)
    return {"status": "success", "message": "Prom підтвердив доступ до списку товарів"}


@router.post("/preview")
def preview(payload: Selection, workspace: Workspace = Depends(export_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    cards = selected_cards(db, workspace.id, payload.card_ids)
    return {"items": [{"card_id": card.id, "sku": card.sku, "title": card.title, "prom_product_id": card.prom_product_id} for card in cards]}


def run_result(run: ExportRun) -> dict:
    return {"run_id": run.id, "status": "running" if run.status == "running" else run.result.get("status", "unknown"), "items": run.result.get("items", []),
            "synced_fields": ["name", "description", "price"], "unchanged_fields": ["sku", "images"]}


@router.get("/sync/{request_key}", response_model=PromSyncResult)
def get_sync(request_key: str, workspace: Workspace = Depends(export_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    run = db.scalar(select(ExportRun).where(ExportRun.workspace_id == workspace.id, ExportRun.request_key == "prom-api:" + request_key))
    if not run:
        fail(404, "Операцію Prom API не знайдено")
    return run_result(run)


@router.post("/sync", response_model=PromSyncResult)
async def sync(payload: PromSyncInput, workspace: Workspace = Depends(export_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    if set(payload.prom_ids) - set(payload.card_ids):
        fail(422, "ID Prom дозволено вказувати лише для вибраних карток")
    rate_limit(db, "prom-api:" + workspace.id, 30, 3600)
    # Read credentials only after admission: another request may have rotated them.
    db.execute(update(Workspace).where(Workspace.id == workspace.id).values(product_count=Workspace.product_count))
    db.refresh(workspace, attribute_names=["prom_api_token_encrypted"])
    cards = selected_cards(db, workspace.id, payload.card_ids)
    if any(card.status not in {"confirmed", "synced"} for card in cards):
        fail(409, "Спочатку підтвердьте вибрані картки")
    token = prom_credentials.read_token(db, workspace)
    snapshots = [card_data(card) for card in cards]
    products = [{**snapshot, "prom_product_id": card.prom_product_id} for card, snapshot in zip(cards, snapshots)]
    fingerprint = hashlib.sha256(json.dumps({"cards": sorted((card.id, card.version) for card in cards), "ids": payload.prom_ids,
        "credential": hashlib.sha256(token.encode()).hexdigest()}, sort_keys=True).encode()).hexdigest()
    request_key = "prom-api:" + payload.request_key
    previous = db.scalar(select(ExportRun).where(ExportRun.workspace_id == workspace.id, ExportRun.request_key == request_key))
    if previous:
        if previous.fingerprint != fingerprint:
            fail(409, "Ключ операції вже використано для інших даних")
        return run_result(previous)
    active = db.scalar(select(ExportRun.id).where(ExportRun.workspace_id == workspace.id, ExportRun.status == "running", ExportRun.request_key.like("prom-api:%")))
    if active:
        fail(409, "Інша синхронізація Prom API ще виконується. Перевірте журнал")
    run = ExportRun(workspace_id=workspace.id, request_key=request_key, fingerprint=fingerprint, result={"items": []})
    db.add(run)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        fail(409, "Операцію вже прийнято. Перевірте її результат")
    run_id = run.id
    snapshot_by_id = {card["id"]: card for card in snapshots}
    db.commit()
    items = []
    def before_product():
        from app.services.lockdown import assert_open
        db.refresh(workspace)
        try:
            assert_open(workspace)
        except HTTPException:
            raise PromError("Простір заблоковано. Цей товар не надсилався", http_status=423)
        finally:
            db.commit()
    async for item in PromIntegration(token).push_products(products, payload.prom_ids, before_product=before_product):
        items.append(item)
        snapshot = snapshot_by_id[item["card_id"]]
        # Keep the exact per-SKU API error and the original reviewed snapshot.
        db.add(SyncLog(workspace_id=workspace.id, card_id=item["card_id"], destination="prom_api", status=item["status"], severity="security" if item.get("http_status") == 423 else None, message=item["message"], snapshot=snapshot))
        if item["status"] == "success":
            lock_workspace(db, workspace, allow_locked=True)
            card = db.scalar(select(Card).where(Card.id == item["card_id"], Card.workspace_id == workspace.id, Card.version == snapshot["version"]))
            if card and not workspace.security_locked_at:
                card.prom_product_id = item["prom_product_id"]
            export_credits(db, workspace, user, [snapshot], "prom_api", run_id)
        db.execute(update(ExportRun).where(ExportRun.id == run_id).values(result={"items": items.copy()}))
        db.commit()  # Persist every receipt before proceeding to the next product.
    statuses = {item["status"] for item in items}
    status = "success" if statuses == {"success"} else "partial" if "success" in statuses else "unknown" if "unknown" in statuses else "error"
    db.execute(update(ExportRun).where(ExportRun.id == run_id).values(status="finished", result={"items": items, "status": status}))
    db.commit()
    run = db.get(ExportRun, run_id, populate_existing=True)
    return run_result(run)
