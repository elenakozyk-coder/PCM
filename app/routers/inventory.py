"""Authenticated inventory API. Each mutation owns exactly one transaction."""
from fastapi import APIRouter, Depends, Query
from sqlalchemy import case, func, or_, select
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.models.inventory import ProductFamily, ProductVariant, StockBalance, StockLedger, StockReservation, Warehouse
from app.models.saas import Card, User, Workspace
from app.schemas.inventory import FamilyCreate, ReservationCreate, StockAdjustment, VariantCreate, WarehouseCreate, WarehouseState
from app.services.inventory import InventoryService, data
from app.services.rbac import permitted_workspace
from app.services.security import current_user

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}/inventory", tags=["Inventory"])
read_workspace = permitted_workspace("inventory:read")
write_workspace = permitted_workspace("inventory:write")
manage_workspace = permitted_workspace("inventory:manage")


def page(db, query, offset, limit, serializer=data):
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    return {"items": [serializer(row) for row in db.scalars(query.offset(offset).limit(limit))], "total": total}


def variant_data(db, row):
    card = db.scalar(select(Card).where(Card.id == row.card_id, Card.workspace_id == row.workspace_id))
    return {**data(row), "sku": card.sku, "barcode": card.barcode, "title": card.title,
            "price": str(card.price) if card.price is not None else None, "currency": card.currency, "prom_product_id": card.prom_product_id}


def contains(value):
    return "%" + value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def movement_page(db, query, offset, limit):
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    return {
        "items": [{**data(row[0]), "sku": row.sku, "title": row.title, "warehouse_name": row.warehouse_name,
                   **({"order_id": row.order_id, "source": row.source} if "order_id" in row._mapping else {})}
                  for row in db.execute(query.offset(offset).limit(limit))], "total": total}


@router.get("/warehouses")
def warehouses(workspace: Workspace = Depends(read_workspace), db: Session = Depends(get_db)):
    return {"items": [data(row) for row in db.scalars(select(Warehouse).where(Warehouse.workspace_id == workspace.id).order_by(Warehouse.created_at, Warehouse.id))]}


@router.post("/warehouses", status_code=201)
def create_warehouse(payload: WarehouseCreate, workspace: Workspace = Depends(manage_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    row = InventoryService(db, workspace, user).create_warehouse(payload)
    db.commit()
    return data(row)


@router.patch("/warehouses/{warehouse_id}")
def warehouse_state(warehouse_id: str, payload: WarehouseState, workspace: Workspace = Depends(manage_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    row = InventoryService(db, workspace, user).set_warehouse_state(warehouse_id, payload.is_active)
    db.commit()
    return data(row)


@router.get("/families")
def families(q: str = Query("", max_length=200), offset: int = Query(0, ge=0), limit: int = Query(50, ge=1, le=100), workspace: Workspace = Depends(read_workspace), db: Session = Depends(get_db)):
    query = select(ProductFamily).where(ProductFamily.workspace_id == workspace.id)
    if q:
        query = query.where(ProductFamily.base_name.ilike(contains(q), escape="\\"))
    return page(db, query.order_by(ProductFamily.created_at, ProductFamily.id), offset, limit)


@router.post("/families", status_code=201)
def create_family(payload: FamilyCreate, workspace: Workspace = Depends(write_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    row = InventoryService(db, workspace, user).create_family(payload)
    db.commit()
    return data(row)


@router.post("/families/{family_id}/variants", status_code=201)
def create_variant(family_id: str, payload: VariantCreate, workspace: Workspace = Depends(write_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    row = InventoryService(db, workspace, user).create_variant(family_id, payload)
    db.commit()
    return variant_data(db, row)


@router.get("/variants")
def variants(family_id: str | None = Query(None, max_length=32), warehouse_id: str | None = Query(None, max_length=32), q: str = Query("", max_length=200), offset: int = Query(0, ge=0), limit: int = Query(50, ge=1, le=100), workspace: Workspace = Depends(read_workspace), db: Session = Depends(get_db)):
    balances = select(StockBalance.variant_id,
        func.sum(StockBalance.available_quantity).label("available"), func.sum(StockBalance.reserved_quantity).label("reserved"),
        func.sum(case((Warehouse.is_active.is_(True), StockBalance.available_quantity), else_=0)).label("sellable")
    ).join(Warehouse, Warehouse.id == StockBalance.warehouse_id).where(StockBalance.workspace_id == workspace.id)
    if warehouse_id:
        InventoryService(db, workspace).owned(Warehouse, warehouse_id)
        balances = balances.where(StockBalance.warehouse_id == warehouse_id)
    totals = balances.group_by(StockBalance.variant_id).subquery()
    # One aggregate query per page, rather than an HTTP/SQL lookup per SKU.
    query = select(ProductVariant, Card.sku, Card.barcode, Card.title, Card.price, Card.currency,
        ProductFamily.base_name.label("family_name"), func.coalesce(totals.c.available, 0).label("available"),
        func.coalesce(totals.c.reserved, 0).label("reserved"), func.coalesce(totals.c.sellable, 0).label("sellable")
    ).join(Card, Card.id == ProductVariant.card_id).join(ProductFamily, ProductFamily.id == ProductVariant.family_id).outerjoin(totals, totals.c.variant_id == ProductVariant.id).where(ProductVariant.workspace_id == workspace.id)
    if family_id:
        InventoryService(db, workspace).owned(ProductFamily, family_id)
        query = query.where(ProductVariant.family_id == family_id)
    if q:
        query = query.where(or_(Card.sku.ilike(contains(q), escape="\\"), Card.title.ilike(contains(q), escape="\\")))
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    rows = db.execute(query.order_by(ProductVariant.created_at, ProductVariant.id).offset(offset).limit(limit))
    return {"items": [{**data(row[0]), "sku": row.sku, "barcode": row.barcode, "title": row.title,
        "price": str(row.price) if row.price is not None else None, "currency": row.currency, "family_name": row.family_name,
        "total_available": int(row.available), "total_reserved": int(row.reserved), "total_on_hand": int(row.available + row.reserved),
        "sellable_available": int(row.sellable)} for row in rows], "total": total}


@router.get("/variants/{variant_id}/stock")
def stock_status(variant_id: str, workspace: Workspace = Depends(read_workspace), db: Session = Depends(get_db)):
    row = InventoryService(db, workspace).owned(ProductVariant, variant_id)
    balances = list(db.scalars(select(StockBalance).where(StockBalance.workspace_id == workspace.id, StockBalance.variant_id == row.id).order_by(StockBalance.warehouse_id)))
    available, reserved = sum(item.available_quantity for item in balances), sum(item.reserved_quantity for item in balances)
    # Totals include inactive warehouses. Each balance includes its availability
    # flag; clients must not treat physical totals as marketplace sellable stock.
    active = dict(db.execute(select(Warehouse.id, Warehouse.is_active).where(Warehouse.workspace_id == workspace.id)).all())
    return {**variant_data(db, row), "total_available": available, "total_reserved": reserved, "total_on_hand": available + reserved,
            "sellable_available": sum(item.available_quantity for item in balances if active[item.warehouse_id]),
            "balances": [{**data(item), "warehouse_active": active[item.warehouse_id]} for item in balances]}


@router.post("/adjustments")
def adjust_stock(payload: StockAdjustment, workspace: Workspace = Depends(write_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    row = InventoryService(db, workspace, user).adjust(payload)
    db.commit()
    return data(row)


@router.post("/reservations")
def reserve_stock(payload: ReservationCreate, workspace: Workspace = Depends(write_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    row = InventoryService(db, workspace, user).reserve_stock_atomic(payload)
    db.commit()
    return data(row)


@router.get("/reservations")
def reservations(status: str | None = Query(None, pattern=r"^(active|fulfilled|cancelled|expired|returned)$"), warehouse_id: str | None = Query(None, max_length=32), q: str = Query("", max_length=200), offset: int = Query(0, ge=0), limit: int = Query(50, ge=1, le=100), workspace: Workspace = Depends(read_workspace), db: Session = Depends(get_db)):
    query = select(StockReservation, Card.sku, Card.title, Warehouse.name.label("warehouse_name")).join(ProductVariant, ProductVariant.id == StockReservation.variant_id).join(Card, Card.id == ProductVariant.card_id).join(Warehouse, Warehouse.id == StockReservation.warehouse_id).where(StockReservation.workspace_id == workspace.id)
    if status:
        query = query.where(StockReservation.status == status)
    if warehouse_id:
        InventoryService(db, workspace).owned(Warehouse, warehouse_id)
        query = query.where(StockReservation.warehouse_id == warehouse_id)
    if q:
        query = query.where(or_(Card.sku.ilike(contains(q), escape="\\"), Card.title.ilike(contains(q), escape="\\"), StockReservation.order_id.ilike(contains(q), escape="\\")))
    return movement_page(db, query.order_by(StockReservation.created_at.desc(), StockReservation.id), offset, limit)


def transition(db, workspace, user, reservation_id, action):
    row = InventoryService(db, workspace, user).transition(reservation_id, action)
    db.commit()
    return data(row)


@router.post("/reservations/{reservation_id}/cancel")
def cancel(reservation_id: str, workspace: Workspace = Depends(write_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    return transition(db, workspace, user, reservation_id, "cancel")


@router.post("/reservations/{reservation_id}/fulfill")
def fulfill(reservation_id: str, workspace: Workspace = Depends(write_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    return transition(db, workspace, user, reservation_id, "fulfill")


@router.post("/reservations/{reservation_id}/return")
def return_stock(reservation_id: str, workspace: Workspace = Depends(write_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    return transition(db, workspace, user, reservation_id, "return")


@router.get("/ledger")
def ledger(variant_id: str | None = Query(None, max_length=32), warehouse_id: str | None = Query(None, max_length=32), q: str = Query("", max_length=200), offset: int = Query(0, ge=0), limit: int = Query(50, ge=1, le=100), workspace: Workspace = Depends(read_workspace), db: Session = Depends(get_db)):
    query = select(StockLedger, Card.sku, Card.title, Warehouse.name.label("warehouse_name"), StockReservation.order_id, StockReservation.source).join(ProductVariant, ProductVariant.id == StockLedger.variant_id).join(Card, Card.id == ProductVariant.card_id).join(Warehouse, Warehouse.id == StockLedger.warehouse_id).outerjoin(StockReservation, StockReservation.id == StockLedger.reservation_id).where(StockLedger.workspace_id == workspace.id)
    if variant_id:
        query = query.where(StockLedger.variant_id == variant_id)
    if warehouse_id:
        InventoryService(db, workspace).owned(Warehouse, warehouse_id)
        query = query.where(StockLedger.warehouse_id == warehouse_id)
    if q:
        query = query.where(or_(Card.sku.ilike(contains(q), escape="\\"), Card.title.ilike(contains(q), escape="\\"), StockReservation.order_id.ilike(contains(q), escape="\\")))
    return movement_page(db, query.order_by(StockLedger.created_at.desc(), StockLedger.id), offset, limit)
