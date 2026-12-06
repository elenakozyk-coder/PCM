"""Inbound marketplace webhooks with HMAC-SHA256 verification and ExternalOrderLink idempotency."""
from decimal import Decimal
import hashlib
import hmac
import json
import logging
from typing import Any, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.models.inventory import ProductVariant, Warehouse
from app.models.orders import ExternalOrderLink, Order, OrderChannel
from app.models.saas import Card, Connection, Workspace
from app.schemas.orders import OrderCreate, OrderLineIn
from app.services.order_service import OrderService

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}/webhooks", tags=["Webhooks"])

WebhookChannel = Literal["rozetka", "foxtrot", "shopify", "prom"]


class NormalizedOrderLine(BaseModel):
    sku: str = Field(min_length=1, max_length=100)
    quantity: int = Field(gt=0)
    unit_price: Decimal = Field(ge=0)
    variant_id: str | None = None


class NormalizedWebhookOrder(BaseModel):
    channel: OrderChannel
    external_order_id: str = Field(min_length=1, max_length=128)
    customer_name: str
    customer_phone: str
    warehouse_id: str | None = None
    lines: list[NormalizedOrderLine] = Field(min_length=1)


def _verify_hmac_signature(raw_body: bytes, signature: str | None, secret: str | None) -> bool:
    """Перевірка криптографічного підпису вебхука (HMAC-SHA256)."""
    if not secret:
        # У Sandbox-режимі без заданого секрету дозволяємо тестовий прогін.
        return True
    if not signature:
        return False
    provided = signature.strip()
    if provided.lower().startswith("sha256="):
        provided = provided[7:]
    expected = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, provided)


def _resolve_webhook_secret(db: Session, workspace_id: str, channel: OrderChannel) -> str | None:
    connection = db.scalar(
        select(Connection).where(
            Connection.workspace_id == workspace_id,
            Connection.destination == channel.value,
        )
    )
    if not connection or not isinstance(connection.config, dict):
        return None
    secret = connection.config.get("webhook_secret")
    return str(secret).strip() if secret else None


def _normalize_channel_payload(channel: OrderChannel, data: dict[str, Any]) -> NormalizedWebhookOrder:
    """Зводить формати Rozetka, Foxtrot, Shopify та Prom.ua до єдиного стандарту PCM."""
    if channel == OrderChannel.SHOPIFY:
        raw_items = data.get("line_items") or []
        items = [
            NormalizedOrderLine(
                sku=str(item.get("sku") or item.get("variant_id") or "").strip(),
                quantity=int(item.get("quantity", 1)),
                unit_price=Decimal(str(item.get("price", "0"))),
                variant_id=str(item["variant_id"]) if item.get("variant_id") else None,
            )
            for item in raw_items
        ]
        customer = data.get("customer") or {}
        ext_id = data.get("id")
        if ext_id is None or not str(ext_id).strip():
            raise ValueError("Missing Shopify order id")
        return NormalizedWebhookOrder(
            channel=channel,
            external_order_id=str(ext_id).strip(),
            customer_name=f"{customer.get('first_name', '')} {customer.get('last_name', '')}".strip() or "Shopify Клієнт",
            customer_phone=str(data.get("phone") or customer.get("phone") or "Не вказано"),
            warehouse_id=str(data["warehouse_id"]) if data.get("warehouse_id") else None,
            lines=items,
        )

    raw_items = data.get("items") or data.get("products") or []
    items = [
        NormalizedOrderLine(
            sku=str(item.get("sku") or "").strip(),
            quantity=int(item.get("quantity", 1)),
            unit_price=Decimal(str(item.get("price", "0"))),
            variant_id=str(item["variant_id"]) if item.get("variant_id") else None,
        )
        for item in raw_items
    ]
    ext_id = data.get("order_id") or data.get("id")
    if ext_id is None or not str(ext_id).strip():
        raise ValueError("Missing external order_id")
    return NormalizedWebhookOrder(
        channel=channel,
        external_order_id=str(ext_id).strip(),
        customer_name=str(data.get("customer_name") or data.get("client_name") or "Покупець маркетплейсу"),
        customer_phone=str(data.get("customer_phone") or data.get("phone") or "Не вказано"),
        warehouse_id=str(data["warehouse_id"]) if data.get("warehouse_id") else None,
        lines=items,
    )


def _resolve_warehouse_id(db: Session, workspace_id: str, requested_id: str | None) -> str:
    if requested_id:
        wh = db.scalar(
            select(Warehouse).where(
                Warehouse.workspace_id == workspace_id,
                Warehouse.id == requested_id,
                Warehouse.is_active.is_(True),
            )
        )
    else:
        wh = db.scalar(
            select(Warehouse)
            .where(Warehouse.workspace_id == workspace_id, Warehouse.is_active.is_(True))
            .order_by(Warehouse.created_at.asc(), Warehouse.id.asc())
        )
    if not wh:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Активний склад не знайдено")
    return wh.id


def _resolve_order_lines(db: Session, workspace_id: str, lines: list[NormalizedOrderLine]) -> list[OrderLineIn]:
    resolved: list[OrderLineIn] = []
    for line in lines:
        variant = None
        if line.variant_id:
            variant = db.scalar(
                select(ProductVariant).where(
                    ProductVariant.workspace_id == workspace_id,
                    ProductVariant.id == line.variant_id,
                )
            )
        if variant is None:
            variant = db.scalar(
                select(ProductVariant)
                .join(Card, (Card.workspace_id == ProductVariant.workspace_id) & (Card.id == ProductVariant.card_id))
                .where(ProductVariant.workspace_id == workspace_id, Card.sku == line.sku)
            )
        if variant is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Варіант товару для SKU '{line.sku}' не знайдено",
            )
        resolved.append(
            OrderLineIn(
                variant_id=variant.id,
                sku=line.sku,
                quantity=line.quantity,
                unit_price=line.unit_price,
                cost_price_snapshot=Decimal("0.00"),
            )
        )
    return resolved


@router.post("/{channel}", status_code=status.HTTP_202_ACCEPTED)
async def receive_marketplace_webhook(
    workspace_id: str,
    channel: WebhookChannel,
    request: Request,
    x_webhook_signature: str | None = Header(default=None, alias="X-Webhook-Signature"),
    db: Session = Depends(get_db),
):
    workspace = db.get(Workspace, workspace_id)
    if not workspace:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Робочий простір не знайдено")

    order_channel = OrderChannel(channel)
    raw_body = await request.body()
    webhook_secret = _resolve_webhook_secret(db, workspace_id, order_channel)

    if not _verify_hmac_signature(raw_body, x_webhook_signature, webhook_secret):
        logger.warning(
            "Invalid webhook HMAC signature",
            extra={"workspace_id": workspace_id, "channel": order_channel.value},
        )
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Невалідний підпис вебхука")

    try:
        payload_dict = json.loads(raw_body.decode("utf-8"))
        if not isinstance(payload_dict, dict):
            raise ValueError("JSON payload must be an object")
        normalized = _normalize_channel_payload(order_channel, payload_dict)
    except Exception as exc:
        logger.warning(
            "Malformed webhook payload",
            extra={"workspace_id": workspace_id, "channel": order_channel.value},
        )
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=f"Помилка формату: {exc}")

    existing_link = db.scalar(
        select(ExternalOrderLink).where(
            ExternalOrderLink.workspace_id == workspace_id,
            ExternalOrderLink.channel == order_channel.value,
            ExternalOrderLink.external_order_id == normalized.external_order_id,
        )
    )
    if existing_link:
        logger.info(
            "Duplicate webhook ignored idempotently",
            extra={"workspace_id": workspace_id, "channel": order_channel.value, "ext_id": normalized.external_order_id},
        )
        existing_order = db.get(Order, existing_link.order_id)
        return {
            "status": "already_processed",
            "order_id": existing_link.order_id,
            "internal_number": existing_order.internal_number if existing_order else None,
            "external_order_id": normalized.external_order_id,
        }

    warehouse_id = _resolve_warehouse_id(db, workspace_id, normalized.warehouse_id)
    order_lines = _resolve_order_lines(db, workspace_id, normalized.lines)
    request_key = hashlib.sha256(
        f"webhook:{workspace_id}:{order_channel.value}:{normalized.external_order_id}".encode("utf-8")
    ).hexdigest()[:32]

    order_payload = OrderCreate(
        channel=order_channel.value,
        external_order_id=normalized.external_order_id,
        warehouse_id=warehouse_id,
        customer_name=normalized.customer_name,
        customer_phone=normalized.customer_phone,
        request_key=request_key,
        lines=order_lines,
    )

    service = OrderService(db, workspace)
    try:
        order = service.ingest_external_order(order_payload)
        db.commit()
        return {
            "status": "accepted",
            "order_id": order.id,
            "internal_number": order.internal_number,
        }
    except IntegrityError:
        db.rollback()
        logger.info(
            "Duplicate webhook race ignored idempotently",
            extra={"workspace_id": workspace_id, "channel": order_channel.value, "ext_id": normalized.external_order_id},
        )
        return {"status": "already_processed", "external_order_id": normalized.external_order_id}
