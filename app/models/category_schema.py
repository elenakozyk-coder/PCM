from datetime import UTC, datetime
from typing import Any

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database.base import Base
from app.models.saas import uid


class CategorySchema(Base):
    __tablename__ = "category_schemas"
    __table_args__ = (
        UniqueConstraint("workspace_id", "category", "version", name="uq_category_schema_ws_cat_ver"),
        Index("ix_category_schemas_workspace_category", "workspace_id", "category"),
        Index("ix_category_schemas_workspace_active", "workspace_id", "is_active"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(
        ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True
    )
    category: Mapped[str] = mapped_column(String(150), index=True)
    version: Mapped[int] = mapped_column(Integer, default=1)
    schema_json: Mapped[dict[str, Any]] = mapped_column(JSONB().with_variant(Text, "sqlite"), nullable=False)
    marketplace_map: Mapped[dict[str, Any]] = mapped_column(
        JSONB().with_variant(Text, "sqlite"), nullable=False, default=dict
    )
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(UTC))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(UTC), onupdate=lambda: datetime.now(UTC)
    )

    workspace: Mapped["Workspace"] = relationship(back_populates="category_schemas")