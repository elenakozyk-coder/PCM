"""Durable photo drafts, AI jobs and transactionally reserved tickets."""
from datetime import UTC, datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.database.base import Base
from app.models.enterprise import DOCUMENT
from app.models.saas import uid


class ProductAsset(Base):
    __tablename__ = "pcm_product_assets"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str] = mapped_column(String(32))
    card_id: Mapped[str | None] = mapped_column(String(32), index=True)
    filename: Mapped[str] = mapped_column(String(128), unique=True)
    label: Mapped[str] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None), index=True)


class TicketPeriod(Base):
    __tablename__ = "pcm_ticket_periods"
    __table_args__ = (UniqueConstraint("workspace_id", "starts_at"), CheckConstraint("used >= 0 AND reserved >= 0", name="ck_ticket_period_nonnegative"))
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    starts_at: Mapped[datetime] = mapped_column(DateTime)
    ends_at: Mapped[datetime] = mapped_column(DateTime)
    used: Mapped[int] = mapped_column(Integer, default=0)
    reserved: Mapped[int] = mapped_column(Integer, default=0)


class TicketWallet(Base):
    __tablename__ = "pcm_ticket_wallets"
    __table_args__ = (CheckConstraint("available >= 0 AND reserved >= 0 AND used >= 0", name="ck_ticket_wallet_nonnegative"),)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), primary_key=True)
    available: Mapped[int] = mapped_column(Integer, default=0)
    reserved: Mapped[int] = mapped_column(Integer, default=0)
    used: Mapped[int] = mapped_column(Integer, default=0)


class TicketReservation(Base):
    __tablename__ = "pcm_ticket_reservations"
    __table_args__ = (UniqueConstraint("workspace_id", "operation_key"), CheckConstraint("source IN ('monthly','pack')", name="ck_ticket_source"), CheckConstraint("status IN ('held','used','refunded')", name="ck_ticket_state"))
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str] = mapped_column(String(32))
    period_id: Mapped[str] = mapped_column(ForeignKey("pcm_ticket_periods.id", ondelete="CASCADE"))
    operation_key: Mapped[str] = mapped_column(String(100))
    source: Mapped[str] = mapped_column(String(16))
    status: Mapped[str] = mapped_column(String(16), default="held")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))


class TicketPackRequest(Base):
    __tablename__ = "pcm_ticket_pack_requests"
    __table_args__ = (UniqueConstraint("workspace_id", "request_key"), CheckConstraint("quantity IN (100,500,1000)", name="ck_ticket_pack_size"))
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str] = mapped_column(String(32))
    request_key: Mapped[str] = mapped_column(String(64))
    quantity: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(24), default="pending_checkout")
    payment_reference: Mapped[str | None] = mapped_column(String(200), unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))
    fulfilled_at: Mapped[datetime | None] = mapped_column(DateTime)


class AiAction(Base):
    __tablename__ = "pcm_ai_actions"
    __table_args__ = (UniqueConstraint("workspace_id", "request_key"),)
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str] = mapped_column(String(32))
    reservation_id: Mapped[str] = mapped_column(ForeignKey("pcm_ticket_reservations.id"), unique=True)
    request_key: Mapped[str] = mapped_column(String(64))
    fingerprint: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(24), default="queued", index=True)
    image_path: Mapped[str] = mapped_column(String(128))
    input: Mapped[dict] = mapped_column(DOCUMENT)
    result: Mapped[dict | None] = mapped_column(DOCUMENT)
    message: Mapped[str] = mapped_column(Text, default="")
    claim_id: Mapped[str | None] = mapped_column(String(32))
    claimed_at: Mapped[datetime | None] = mapped_column(DateTime)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None), index=True)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime)
