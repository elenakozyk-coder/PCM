from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal
from uuid import uuid4

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKey, Index, Integer, JSON, Numeric, String, Text, UniqueConstraint, text
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship, synonym
from app.database.base import Base


def uid() -> str:
    return uuid4().hex


class User(Base):
    __tablename__ = "saas_users"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    email: Mapped[str | None] = mapped_column(String(320), unique=True)
    google_sub: Mapped[str | None] = mapped_column(String(255), unique=True)
    apple_sub: Mapped[str | None] = mapped_column(String(255), unique=True)
    full_name: Mapped[str] = mapped_column(String(120), default="")
    name = synonym("full_name")  # Preserve existing profile/OTP integrations.
    hashed_password: Mapped[str | None] = mapped_column(String(255))
    account_type: Mapped[str] = mapped_column(String(16), default="FOP")
    # Default workspace; Membership remains the authority for access to all spaces.
    workspace_id: Mapped[str | None] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="SET NULL", use_alter=True, name="fk_saas_users_workspace_id"), index=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    is_guest: Mapped[bool] = mapped_column(Boolean, default=False)
    is_founder: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    is_beta_assistant: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    onboarded: Mapped[bool] = mapped_column(Boolean, default=False)
    email_verified: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    email_verified_at: Mapped[datetime | None] = mapped_column(DateTime)
    password_strength: Mapped[int] = mapped_column(Integer, default=0)
    last_password_change: Mapped[datetime | None] = mapped_column(DateTime)
    failed_login_attempts: Mapped[int] = mapped_column(Integer, default=0)
    locked_until: Mapped[datetime | None] = mapped_column(DateTime)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))


class Workspace(Base):
    __tablename__ = "saas_workspaces"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    name: Mapped[str] = mapped_column(String(100))
    account_type: Mapped[str] = mapped_column(String(16), default="FOP")
    plan: Mapped[str] = mapped_column(String(16), default="LITE")
    mcp_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    product_count: Mapped[int] = mapped_column(Integer, default=0)
    extra_manager_seats: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    extra_worker_seats: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    security_locked_at: Mapped[datetime | None] = mapped_column(DateTime)
    security_incident_id: Mapped[str | None] = mapped_column(String(32))
    # Fernet ciphertext only; never include this column in response DTOs.
    prom_api_token_encrypted: Mapped[str | None] = mapped_column(Text)
    owner_id: Mapped[str] = mapped_column(ForeignKey("saas_users.id"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))

    category_schemas: Mapped[list["CategorySchema"]] = relationship(
        back_populates="workspace", cascade="all, delete-orphan"
    )


class Membership(Base):
    __tablename__ = "saas_memberships"
    __table_args__ = (UniqueConstraint("workspace_id", "user_id"),
                      CheckConstraint("role IN ('owner', 'admin', 'manager', 'content_editor', 'packer', 'worker', 'viewer')", name="ck_membership_role"),
                      Index("uq_workspace_owner", "workspace_id", unique=True, postgresql_where=text("role = 'owner'"), sqlite_where=text("role = 'owner'")))
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("saas_users.id", ondelete="CASCADE"), index=True)
    role: Mapped[str] = mapped_column(String(24), default="owner")
    worker_config: Mapped[dict] = mapped_column(JSON, default=dict, server_default="{}")
    worker_login: Mapped[str | None] = mapped_column(String(64), unique=True, index=True)
    worker_password_hash: Mapped[str | None] = mapped_column(String(255))



class LoginSession(Base):
    __tablename__ = "saas_sessions"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("saas_users.id", ondelete="CASCADE"), index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime)
    revoked: Mapped[bool] = mapped_column(Boolean, default=False)


class AuthChallenge(Base):
    __tablename__ = "saas_challenges"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    kind: Mapped[str] = mapped_column(String(20))
    email: Mapped[str | None] = mapped_column(String(320), index=True)
    digest: Mapped[str] = mapped_column(String(128))
    payload: Mapped[dict] = mapped_column(JSON, default=dict)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    expires_at: Mapped[datetime] = mapped_column(DateTime)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))


class RateBucket(Base):
    __tablename__ = "saas_rate_buckets"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    count: Mapped[int] = mapped_column(Integer, default=0)
    reset_at: Mapped[datetime] = mapped_column(DateTime)


class Card(Base):
    __tablename__ = "saas_cards"
    __table_args__ = (UniqueConstraint("workspace_id", "sku"), Index("ix_saas_cards_workspace_prom", "workspace_id", "prom_product_id"), Index("uq_cards_workspace_id", "workspace_id", "id", unique=True))
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    sku: Mapped[str] = mapped_column(String(100))
    barcode: Mapped[str] = mapped_column(String(100), default="")
    title: Mapped[str] = mapped_column(String(60))
    description: Mapped[str] = mapped_column(Text, default="")
    category: Mapped[str] = mapped_column(String(150), default="")
    price: Mapped[Decimal | None] = mapped_column(Numeric(14, 2))
    cost_price: Mapped[Decimal | None] = mapped_column(Numeric(14, 2))
    # Catalog snapshot; authoritative warehouse movements remain in StockBalance.
    stock: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    currency: Mapped[str] = mapped_column(String(3), default="UAH")
    attributes: Mapped[dict] = mapped_column(JSON().with_variant(JSONB(), "postgresql"), default=dict)
    translations: Mapped[dict] = mapped_column(JSON().with_variant(JSONB(), "postgresql"), default=dict, server_default="{}")
    seo_tags: Mapped[list] = mapped_column(JSON().with_variant(ARRAY(Text()), "postgresql"), default=list)
    marketplaces: Mapped[dict] = mapped_column(JSON().with_variant(JSONB(), "postgresql"), default=dict, server_default="{}")
    marketplace_overrides: Mapped[dict] = mapped_column(JSON().with_variant(JSONB(), "postgresql"), default=dict, server_default="{}")
    short_summary: Mapped[str] = mapped_column(String(500), default="", server_default="")
    image_metadata: Mapped[dict] = mapped_column(JSON().with_variant(JSONB(), "postgresql"), default=dict, server_default="{}")
    last_catalog_mutation: Mapped[str | None] = mapped_column(String(32))
    image_urls: Mapped[list] = mapped_column(JSON, default=list)
    image_path: Mapped[str | None] = mapped_column(String(128))
    prom_product_id: Mapped[str | None] = mapped_column(String(32))
    height_cm: Mapped[Decimal | None] = mapped_column(Numeric(12, 3))
    width_cm: Mapped[Decimal | None] = mapped_column(Numeric(12, 3))
    length_cm: Mapped[Decimal | None] = mapped_column(Numeric(12, 3))
    weight_kg: Mapped[Decimal | None] = mapped_column(Numeric(12, 3))
    status: Mapped[str] = mapped_column(String(32), default="draft")
    notes: Mapped[str] = mapped_column(Text, default="")
    version: Mapped[int] = mapped_column(Integer, default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None), onupdate=lambda: datetime.now(UTC).replace(tzinfo=None))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime, index=True)
    deleted_by: Mapped[str | None] = mapped_column(String(32))


class SyncLog(Base):
    __tablename__ = "saas_sync_logs"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    card_id: Mapped[str | None] = mapped_column(String(32))
    destination: Mapped[str] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(32))
    severity: Mapped[str | None] = mapped_column(String(16))
    message: Mapped[str] = mapped_column(Text)
    snapshot: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))


class Connection(Base):
    __tablename__ = "saas_connections"
    __table_args__ = (UniqueConstraint("workspace_id", "destination"),)
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    destination: Mapped[str] = mapped_column(String(32))
    config: Mapped[dict] = mapped_column(JSON, default=dict)
    secret: Mapped[str | None] = mapped_column(Text)


class Batch(Base):
    __tablename__ = "saas_batches"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("saas_users.id"))
    status: Mapped[str] = mapped_column(String(32), default="queued")
    total: Mapped[int] = mapped_column(Integer)
    done: Mapped[int] = mapped_column(Integer, default=0)
    errors: Mapped[int] = mapped_column(Integer, default=0)
    options: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))


class BatchItem(Base):
    __tablename__ = "saas_batch_items"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    batch_id: Mapped[str] = mapped_column(ForeignKey("saas_batches.id", ondelete="CASCADE"), index=True)
    filename: Mapped[str] = mapped_column(String(255))
    image_path: Mapped[str] = mapped_column(String(128))
    status: Mapped[str] = mapped_column(String(32), default="queued")
    message: Mapped[str] = mapped_column(Text, default="")
    card_id: Mapped[str | None] = mapped_column(String(32))
    claimed_at: Mapped[datetime | None] = mapped_column(DateTime)
    staged_result: Mapped[dict | None] = mapped_column(JSON)
    ticket_reservation_id: Mapped[str | None] = mapped_column(String(32))


class ExportRun(Base):
    __tablename__ = "saas_export_runs"
    __table_args__ = (UniqueConstraint("workspace_id", "request_key"),)
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    request_key: Mapped[str] = mapped_column(String(100))
    fingerprint: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(32), default="running")
    result: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))
