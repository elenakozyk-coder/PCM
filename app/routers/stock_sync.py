from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.models.inventory import ProductVariant
from app.models.saas import Card, User, Workspace
from app.models.stock_sync import PromStockGate, StockSyncTarget
from app.schemas.stock_sync import StockSyncConfig, StockSyncRetry
from app.services import prom_credentials, stock_sync
from app.services.rbac import permitted_workspace
from app.services.security import current_user

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}/inventory", tags=["Stock sync"])
read_workspace = permitted_workspace("inventory:read")
manage_workspace = permitted_workspace("inventory:manage")


@router.get("/stock-sync")
def listing(variant_id: str | None = Query(None, max_length=32), q: str = Query("", max_length=200), offset: int = Query(0, ge=0), limit: int = Query(50, ge=1, le=100), workspace: Workspace = Depends(read_workspace), db: Session = Depends(get_db)):
    query = select(StockSyncTarget, Card.title).join(ProductVariant, ProductVariant.id == StockSyncTarget.variant_id).join(Card, Card.id == ProductVariant.card_id).where(StockSyncTarget.workspace_id == workspace.id)
    if variant_id:
        query = query.where(StockSyncTarget.variant_id == variant_id)
    if q:
        needle = "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        query = query.where(Card.sku.ilike(needle, escape="\\") | Card.title.ilike(needle, escape="\\"))
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    rows = db.execute(query.order_by(StockSyncTarget.updated_at.desc(), StockSyncTarget.id).offset(offset).limit(limit))
    return {"items": [{**stock_sync.target_data(row), "title": title, "channel_paused": bool((gate := db.get(PromStockGate, row.credential_hash)) and gate.paused)} for row, title in rows],
            "total": total, "token_configured": bool(prom_credentials.encrypted_token(db, workspace)),
            "supported_destinations": ["prom"], "supported_fields": ["quantity_in_stock", "in_stock", "presence"], "default_enabled": False}


@router.put("/variants/{variant_id}/stock-sync/prom")
def configure(variant_id: str, payload: StockSyncConfig, workspace: Workspace = Depends(manage_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    row = stock_sync.configure(db, workspace, user, variant_id, payload)
    db.commit()
    return stock_sync.target_data(row)


@router.post("/stock-sync/{target_id}/retry")
def retry(target_id: str, payload: StockSyncRetry, workspace: Workspace = Depends(manage_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    row = stock_sync.retry(db, workspace, user, target_id, payload)
    db.commit()
    return stock_sync.target_data(row)
