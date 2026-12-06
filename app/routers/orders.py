"""Order API: idempotent ingestion, state machine transitions, packer projection, outbox monitoring."""
from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.models.saas import Membership, User, Workspace
from app.schemas.orders import (
    OrderCreate,
    OrderLineOut,
    OrderLinePackerOut,
    OrderList,
    OrderListItem,
    OrderOut,
    OrderPackerOut,
    OrderStatusUpdate,
    OutboxEventOut,
)
from app.services.order_service import OrderService
from app.services.rbac import permitted_workspace
from app.services.plans import ROLE_MIGRATION
from app.services.security import current_user, fail

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}/orders", tags=["Orders"])

read_workspace = permitted_workspace("orders:manage")

def packer_workspace(workspace_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    workspace = db.get(Workspace, workspace_id)
    member = db.scalar(select(Membership).where(Membership.workspace_id == workspace_id, Membership.user_id == user.id))
    if not workspace or not member:
        fail(404, "Робочий простір не знайдено")
    return workspace

packer_read = packer_workspace


def _serialize_order(order, lines) -> OrderOut:
    return OrderOut(
        id=order.id,
        internal_number=order.internal_number,
        status=order.status,
        channel=order.channel,
        external_order_id=order.external_order_id,
        total_amount=str(order.total_amount),
        customer_name=order.customer_name,
        customer_phone=order.customer_phone,
        delivery_provider=order.delivery_provider,
        ttn_number=order.ttn_number,
        assigned_manager_id=order.assigned_manager_id,
        created_at=order.created_at.isoformat().replace("+00:00", "Z"),
        updated_at=order.updated_at.isoformat().replace("+00:00", "Z"),
        lines=[
            OrderLineOut(
                id=line.id,
                variant_id=line.variant_id,
                sku=line.sku,
                quantity=line.quantity,
                unit_price=str(line.unit_price),
                cost_price_snapshot=str(line.cost_price_snapshot),
            )
            for line in lines
        ],
    )


def _serialize_order_list_item(order) -> OrderListItem:
    return OrderListItem(
        id=order.id,
        internal_number=order.internal_number,
        status=order.status,
        channel=order.channel,
        external_order_id=order.external_order_id,
        total_amount=str(order.total_amount),
        customer_name=order.customer_name,
        customer_phone=order.customer_phone,
        delivery_provider=order.delivery_provider,
        ttn_number=order.ttn_number,
        assigned_manager_id=order.assigned_manager_id,
        created_at=order.created_at.isoformat().replace("+00:00", "Z"),
    )


def _serialize_packer_order(order) -> OrderPackerOut:
    return OrderPackerOut(
        id=order.id,
        internal_number=order.internal_number,
        status=order.status,
        channel=order.channel,
        external_order_id=order.external_order_id,
        customer_name=order.customer_name,
        customer_phone=order.customer_phone,
        delivery_provider=order.delivery_provider,
        ttn_number=order.ttn_number,
        created_at=order.created_at.isoformat().replace("+00:00", "Z"),
        updated_at=order.updated_at.isoformat().replace("+00:00", "Z"),
        lines=[
            OrderLinePackerOut(
                id=line.id,
                variant_id=line.variant_id,
                sku=line.sku,
                quantity=line.quantity,
                unit_price=str(line.unit_price),
            )
            for line in order.lines
        ],
    )


@router.post("/ingest", response_model=OrderOut, status_code=201)
def ingest_order(
    payload: OrderCreate,
    workspace: Workspace = Depends(read_workspace),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    from app.models.orders import Order

    order = OrderService(db, workspace, user).ingest_external_order(payload)
    db.commit()
    order = db.get(Order, order.id)
    return _serialize_order(order, order.lines)


@router.get("", response_model=OrderList)
def list_orders(
    status: str | None = Query(None, pattern=r"^(new|confirmed|packing|shipped|delivered|cancelled|returned)$"),
    q: str | None = Query(None, max_length=200),
    offset: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    workspace: Workspace = Depends(read_workspace),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    rows, total = OrderService(db, workspace, user).list_orders(user, status=status, q=q, offset=offset, limit=limit)
    return {"items": [_serialize_order_list_item(r) for r in rows], "total": total}


@router.get("/packer", response_model=OrderList)
def packer_orders_list(
    workspace_id: str,
    offset: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    workspace = db.get(Workspace, workspace_id)
    if not workspace:
        fail(404, "Робочий простір не знайдено")
    rows, total = OrderService(db, workspace, user).packer_orders(offset=offset, limit=limit)
    return {
        "items": [
            OrderListItem(
                id=r.id,
                internal_number=r.internal_number,
                status=r.status,
                channel=r.channel,
                external_order_id=r.external_order_id,
                total_amount=None,
                customer_name=r.customer_name,
                customer_phone=r.customer_phone,
                delivery_provider=r.delivery_provider,
                ttn_number=r.ttn_number,
                assigned_manager_id=r.assigned_manager_id,
                created_at=r.created_at.isoformat().replace("+00:00", "Z"),
            )
            for r in rows
        ],
        "total": total,
    }


@router.get("/{order_id}", response_model=OrderOut)
def get_order(
    order_id: str,
    workspace: Workspace = Depends(read_workspace),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    from app.models.orders import Order

    order = db.get(Order, order_id)
    if not order or order.workspace_id != workspace.id:
        fail(404, "Замовлення не знайдено")
    return _serialize_order(order, order.lines)


@router.get("/packer/{order_id}", response_model=OrderPackerOut)
def get_packer_order(
    order_id: str,
    workspace_id: str,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    workspace = db.get(Workspace, workspace_id)
    if not workspace:
        fail(404, "Робочий простір не знайдено")
    from app.models.orders import Order

    order = db.get(Order, order_id)
    if not order or order.workspace_id != workspace.id:
        fail(404, "Замовлення не знайдено")
    return _serialize_packer_order(order)


@router.patch("/{order_id}/status", response_model=OrderOut)
def update_order_status(
    order_id: str,
    payload: OrderStatusUpdate,
    workspace: Workspace = Depends(read_workspace),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    order = OrderService(db, workspace, user).transition_status(
        order_id, payload.status, user=user, ttn_number=payload.ttn_number
    )
    db.commit()
    return _serialize_order(order, order.lines)


@router.get("/outbox", response_model=list[OutboxEventOut])
def outbox_events(
    workspace: Workspace = Depends(read_workspace),
    db: Session = Depends(get_db),
):
    from app.models.orders import OutboxEvent

    rows = (
        db.query(OutboxEvent)
        .filter(OutboxEvent.workspace_id == workspace.id)
        .order_by(OutboxEvent.created_at.desc())
        .limit(100)
        .all()
    )
    return [
        OutboxEventOut(
            id=r.id,
            aggregate_type=r.aggregate_type,
            aggregate_id=r.aggregate_id,
            event_type=r.event_type,
            status=r.status,
            retry_count=r.retry_count,
            next_attempt_at=r.next_attempt_at.isoformat().replace("+00:00", "Z") if r.next_attempt_at else None,
            created_at=r.created_at.isoformat().replace("+00:00", "Z"),
        )
        for r in rows
    ]