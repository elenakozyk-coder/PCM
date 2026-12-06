"""Workspace-owned stock. A variant links to one existing catalogue SKU."""
from datetime import UTC, datetime
from enum import StrEnum

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKey, ForeignKeyConstraint, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.database.base import Base
from app.models.saas import uid


def utcnow():
    return datetime.now(UTC)


class ChangeType(StrEnum):
    IMPORT = "import"
    RESERVE = "reserve"
    RELEASE = "release"
    SHIP = "ship"
    RETURN = "return"


class ReservationStatus(StrEnum):
    ACTIVE = "active"
    FULFILLED = "fulfilled"
    CANCELLED = "cancelled"
    EXPIRED = "expired"
    RETURNED = "returned"


class Warehouse(Base):
    __tablename__ = "pcm_warehouses"
    __table_args__ = (UniqueConstraint("workspace_id", "id"), UniqueConstraint("workspace_id", "name"))
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(100))
    location: Mapped[str] = mapped_column(String(255), default="")
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class ProductFamily(Base):
    __tablename__ = "pcm_product_families"
    __table_args__ = (UniqueConstraint("workspace_id", "id"),)
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    base_name: Mapped[str] = mapped_column(String(255))
    brand: Mapped[str] = mapped_column(String(100), default="")
    description: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class ProductVariant(Base):
    __tablename__ = "pcm_product_variants"
    __table_args__ = (
        UniqueConstraint("workspace_id", "id"), UniqueConstraint("workspace_id", "card_id"),
        ForeignKeyConstraint(["workspace_id", "family_id"], ["pcm_product_families.workspace_id", "pcm_product_families.id"]),
        ForeignKeyConstraint(["workspace_id", "card_id"], ["saas_cards.workspace_id", "saas_cards.id"]),
    )
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    family_id: Mapped[str] = mapped_column(String(32), index=True)
    # SKU, barcode, price and currency remain on Card, including its plan quota.
    card_id: Mapped[str] = mapped_column(String(32))
    color: Mapped[str] = mapped_column(String(50), default="")
    size: Mapped[str] = mapped_column(String(50), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class StockBalance(Base):
    __tablename__ = "pcm_stock_balances"
    __table_args__ = (
        UniqueConstraint("workspace_id", "warehouse_id", "variant_id"),
        ForeignKeyConstraint(["workspace_id", "warehouse_id"], ["pcm_warehouses.workspace_id", "pcm_warehouses.id"]),
        ForeignKeyConstraint(["workspace_id", "variant_id"], ["pcm_product_variants.workspace_id", "pcm_product_variants.id"]),
        CheckConstraint("available_quantity >= 0 AND reserved_quantity >= 0 AND available_quantity + reserved_quantity <= 1000000000", name="ck_inventory_nonnegative"),
    )
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    warehouse_id: Mapped[str] = mapped_column(String(32))
    variant_id: Mapped[str] = mapped_column(String(32), index=True)
    available_quantity: Mapped[int] = mapped_column(Integer, default=0)
    reserved_quantity: Mapped[int] = mapped_column(Integer, default=0)


class StockReservation(Base):
    __tablename__ = "pcm_stock_reservations"
    __table_args__ = (
        UniqueConstraint("workspace_id", "id"),
        UniqueConstraint("workspace_id", "source", "order_id", "order_line_id", "warehouse_id", "variant_id", name="uq_stock_reservation_external_line"),
        ForeignKeyConstraint(["workspace_id", "warehouse_id"], ["pcm_warehouses.workspace_id", "pcm_warehouses.id"]),
        ForeignKeyConstraint(["workspace_id", "variant_id"], ["pcm_product_variants.workspace_id", "pcm_product_variants.id"]),
        CheckConstraint("quantity BETWEEN 1 AND 1000000000 AND hold_seconds BETWEEN 60 AND 604800", name="ck_stock_reservation_quantity"),
        CheckConstraint("status IN ('active','fulfilled','cancelled','expired','returned')", name="ck_stock_reservation_status"),
        Index("ix_stock_reservation_expiry", "status", "expires_at"),
    )
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    variant_id: Mapped[str] = mapped_column(String(32))
    warehouse_id: Mapped[str] = mapped_column(String(32))
    source: Mapped[str] = mapped_column(String(32))
    order_id: Mapped[str] = mapped_column(String(100))
    order_line_id: Mapped[str] = mapped_column(String(100), default="")
    quantity: Mapped[int] = mapped_column(Integer)
    hold_seconds: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(16), default=ReservationStatus.ACTIVE)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class StockLedger(Base):
    __tablename__ = "pcm_stock_ledgers"
    __table_args__ = (
        UniqueConstraint("workspace_id", "operation_key"),
        ForeignKeyConstraint(["workspace_id", "warehouse_id"], ["pcm_warehouses.workspace_id", "pcm_warehouses.id"]),
        ForeignKeyConstraint(["workspace_id", "variant_id"], ["pcm_product_variants.workspace_id", "pcm_product_variants.id"]),
        ForeignKeyConstraint(["workspace_id", "reservation_id"], ["pcm_stock_reservations.workspace_id", "pcm_stock_reservations.id"]),
        CheckConstraint("change_type IN ('import','reserve','release','ship','return')", name="ck_stock_ledger_type"),
        CheckConstraint("available_after >= 0 AND reserved_after >= 0 AND available_after + reserved_after <= 1000000000", name="ck_stock_ledger_balance"),
        Index("ix_stock_ledger_timeline", "workspace_id", "created_at", "id"),
    )
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"))
    variant_id: Mapped[str] = mapped_column(String(32))
    warehouse_id: Mapped[str] = mapped_column(String(32))
    reservation_id: Mapped[str | None] = mapped_column(String(32))
    change_type: Mapped[str] = mapped_column(String(16))
    operation_key: Mapped[str] = mapped_column(String(128))
    fingerprint: Mapped[str] = mapped_column(String(64))
    available_delta: Mapped[int] = mapped_column(Integer)
    reserved_delta: Mapped[int] = mapped_column(Integer)
    available_after: Mapped[int] = mapped_column(Integer)
    reserved_after: Mapped[int] = mapped_column(Integer)
    actor_id: Mapped[str | None] = mapped_column(String(32))
    notes: Mapped[str] = mapped_column(String(1000), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
