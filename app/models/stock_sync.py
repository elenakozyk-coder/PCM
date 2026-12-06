"""One coalescing transactional outbox per explicitly enabled SKU/channel."""
from datetime import datetime

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKey, ForeignKeyConstraint, Index, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.database.base import Base
from app.models.inventory import utcnow
from app.models.saas import uid


class StockSyncTarget(Base):
    __tablename__ = "pcm_stock_sync_targets"
    __table_args__ = (
        UniqueConstraint("workspace_id", "variant_id", "destination"),
        UniqueConstraint("workspace_id", "destination", "remote_id"),
        ForeignKeyConstraint(["workspace_id", "variant_id"], ["pcm_product_variants.workspace_id", "pcm_product_variants.id"]),
        CheckConstraint("destination = 'prom'", name="ck_stock_sync_destination"),
        CheckConstraint("status IN ('queued','waiting','reading','sending','success','error','unknown','paused','cancelled')", name="ck_stock_sync_status"),
        CheckConstraint("desired_version >= 1 AND acknowledged_version >= 0 AND acknowledged_version <= desired_version AND attempts >= 0", name="ck_stock_sync_versions"),
        Index("ix_stock_sync_due", "status", "next_attempt_at"),
    )
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    variant_id: Mapped[str] = mapped_column(String(32))
    destination: Mapped[str] = mapped_column(String(16), default="prom")
    remote_id: Mapped[str] = mapped_column(String(19))
    sku: Mapped[str] = mapped_column(String(100))
    credential_hash: Mapped[str] = mapped_column(String(64))
    enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    desired_version: Mapped[int] = mapped_column(Integer, default=1)
    acknowledged_version: Mapped[int] = mapped_column(Integer, default=0)
    status: Mapped[str] = mapped_column(String(16), default="cancelled")
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    next_attempt_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    claim_id: Mapped[str | None] = mapped_column(String(32))
    claimed_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    sent_version: Mapped[int | None] = mapped_column(Integer)
    sent_quantity: Mapped[int | None] = mapped_column(Integer)
    acknowledged_quantity: Mapped[int | None] = mapped_column(Integer)
    last_message: Mapped[str] = mapped_column(String(16000), default="")
    last_synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class PromStockGate(Base):
    """Shared stock-sync pacing across workspaces holding the same credential."""
    __tablename__ = "pcm_prom_stock_gates"
    credential_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    next_attempt_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    claim_id: Mapped[str | None] = mapped_column(String(32))
    claimed_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    paused: Mapped[bool] = mapped_column(Boolean, default=False)
