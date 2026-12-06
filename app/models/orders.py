"""Order core: workspace-owned orders, order lines, external marketplace links (idempotency) and transactional outbox."""
from datetime import UTC, datetime
from decimal import Decimal
from enum import StrEnum

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    JSON,
    Numeric,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database.base import Base
from app.models.inventory import utcnow
from app.models.saas import uid


class OrderStatus(StrEnum):
    NEW = "new"
    CONFIRMED = "confirmed"
    PACKING = "packing"
    SHIPPED = "shipped"
    DELIVERED = "delivered"
    CANCELLED = "cancelled"
    RETURNED = "returned"


class DeliveryProvider(StrEnum):
    NOVA_POSHTA = "nova_poshta"
    UKRPOSTA = "ukrposhta"
    MEEST = "meest"


class OrderChannel(StrEnum):
    PROM = "prom"
    ROZETKA = "rozetka"
    FOXTROT = "foxtrot"
    SHOPIFY = "shopify"
    MANUAL = "manual"


class OutboxStatus(StrEnum):
    PENDING = "pending"
    PROCESSING = "processing"
    SENT = "sent"
    FAILED = "failed"


class Order(Base):
    """Єдина таблиця замовлень з усіх каналів (Prom, Rozetka, Foxtrot, Shopify, ручне)."""
    __tablename__ = "pcm_orders"
    __table_args__ = (
        UniqueConstraint("workspace_id", "internal_number", name="uq_order_internal_number"),
        ForeignKeyConstraint(
            ["workspace_id", "assigned_manager_id"],
            ["saas_memberships.workspace_id", "saas_memberships.user_id"],
        ),
        Index("ix_pcm_orders_workspace_status", "workspace_id", "status"),
        Index("ix_pcm_orders_created_at", "workspace_id", "created_at"),
        CheckConstraint("total_amount >= 0", name="ck_order_total_nonnegative"),
        CheckConstraint(
            "status IN ('new','confirmed','packing','shipped','delivered','cancelled','returned')",
            name="ck_order_status",
        ),
        CheckConstraint(
            "delivery_provider IN ('nova_poshta','ukrposhta','meest')",
            name="ck_order_delivery_provider",
        ),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(
        String(32), ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True
    )
    internal_number: Mapped[str] = mapped_column(String(64), index=True)
    status: Mapped[str] = mapped_column(String(16), default=OrderStatus.NEW, index=True)
    channel: Mapped[str] = mapped_column(String(16), default=OrderChannel.MANUAL)
    external_order_id: Mapped[str | None] = mapped_column(String(128), index=True, default=None)
    warehouse_id: Mapped[str] = mapped_column(String(32), index=True)
    total_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), default=Decimal("0.00"))
    customer_name: Mapped[str] = mapped_column(String(200), default="")
    customer_phone: Mapped[str] = mapped_column(String(50), default="")
    delivery_provider: Mapped[str] = mapped_column(String(32), default=DeliveryProvider.NOVA_POSHTA)
    ttn_number: Mapped[str] = mapped_column(String(64), default="")
    assigned_manager_id: Mapped[str | None] = mapped_column(String(32), index=True, default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    lines: Mapped[list["OrderLine"]] = relationship(
        back_populates="order", cascade="all, delete-orphan", passive_deletes=True
    )


class OrderLine(Base):
    """Позиція замовлення з закупівою ціною на момент замовлення (cost_price_snapshot)."""
    __tablename__ = "pcm_order_lines"
    __table_args__ = (
        ForeignKeyConstraint(
            ["workspace_id", "variant_id"],
            ["pcm_product_variants.workspace_id", "pcm_product_variants.id"],
        ),
        CheckConstraint("quantity > 0", name="ck_order_line_quantity_positive"),
        CheckConstraint("unit_price >= 0", name="ck_order_line_unit_price_nonnegative"),
        CheckConstraint("cost_price_snapshot >= 0", name="ck_order_line_cost_price_nonnegative"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(
        String(32), ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True
    )
    order_id: Mapped[str] = mapped_column(String(32), ForeignKey("pcm_orders.id", ondelete="CASCADE"), index=True)
    variant_id: Mapped[str] = mapped_column(String(32), index=True)
    sku: Mapped[str] = mapped_column(String(100), default="")
    quantity: Mapped[int] = mapped_column(Integer, default=1)
    unit_price: Mapped[Decimal] = mapped_column(Numeric(14, 2), default=Decimal("0.00"))
    cost_price_snapshot: Mapped[Decimal] = mapped_column(Numeric(14, 2), default=Decimal("0.00"))

    order: Mapped["Order"] = relationship(back_populates="lines")


class ExternalOrderLink(Base):
    """Зв'язок маркетплейс-замовлення → PCM-замовлення (ідемпотентність вебхуків)."""
    __tablename__ = "pcm_external_order_links"
    __table_args__ = (
        UniqueConstraint("workspace_id", "channel", "external_order_id", name="uq_external_order_link"),
        Index("ix_pcm_external_order_link_order", "order_id"),
        Index("ix_pcm_external_order_link_channel_ext", "channel", "external_order_id"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(
        String(32), ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True
    )
    channel: Mapped[str] = mapped_column(String(16), index=True)
    external_order_id: Mapped[str] = mapped_column(String(128), index=True)
    order_id: Mapped[str] = mapped_column(String(32), ForeignKey("pcm_orders.id", ondelete="CASCADE"), index=True)


class OutboxEvent(Base):
    """Transactional outbox: надійна доставка подій зовнішнім системам."""
    __tablename__ = "pcm_outbox_events"
    __table_args__ = (
        Index("ix_pcm_outbox_status_next", "status", "next_attempt_at"),
        Index("ix_pcm_outbox_workspace", "workspace_id"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(
        String(32), ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True
    )
    aggregate_type: Mapped[str] = mapped_column(String(32), index=True)  # order | stock
    aggregate_id: Mapped[str] = mapped_column(String(64), index=True)
    event_type: Mapped[str] = mapped_column(String(64))
    payload: Mapped[dict] = mapped_column(JSON().with_variant(JSONB(), "postgresql"), default=dict)
    status: Mapped[str] = mapped_column(String(16), default=OutboxStatus.PENDING, index=True)
    retry_count: Mapped[int] = mapped_column(Integer, default=0)
    next_attempt_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
    error_message: Mapped[str | None] = mapped_column(Text, default=None)
