from datetime import UTC, datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, LargeBinary, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.database.base import Base
from app.models.enterprise import DOCUMENT
from app.models.saas import uid


class PromImport(Base):
    __tablename__ = "pcm_prom_imports"
    __table_args__ = (UniqueConstraint("workspace_id", "request_key"),)
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str] = mapped_column(String(32))
    request_key: Mapped[str] = mapped_column(String(64))
    credential_hash: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(16), default="queued", index=True)
    last_id: Mapped[str | None] = mapped_column(String(32))
    scanned: Mapped[int] = mapped_column(Integer, default=0)
    created: Mapped[int] = mapped_column(Integer, default=0)
    skipped: Mapped[int] = mapped_column(Integer, default=0)
    errors: Mapped[int] = mapped_column(Integer, default=0)
    pages: Mapped[int] = mapped_column(Integer, default=0)
    failures: Mapped[int] = mapped_column(Integer, default=0)
    message: Mapped[str] = mapped_column(Text, default="")
    claim_id: Mapped[str | None] = mapped_column(String(32))
    claimed_at: Mapped[datetime | None] = mapped_column(DateTime)
    next_attempt: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None), index=True)
    pending_page: Mapped[dict | None] = mapped_column(DOCUMENT)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime)


class XmlFeed(Base):
    __tablename__ = "pcm_xml_feeds"
    __table_args__ = (UniqueConstraint("workspace_id", "destination"),)
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    destination: Mapped[str] = mapped_column(String(16))
    currency: Mapped[str] = mapped_column(String(3), default="UAH")
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    token_hash: Mapped[str] = mapped_column(String(64))
    token_encrypted: Mapped[str] = mapped_column(Text)
    revision: Mapped[int] = mapped_column(Integer, default=1)
    snapshot_revision: Mapped[int | None] = mapped_column(Integer)
    body_gzip: Mapped[bytes | None] = mapped_column(LargeBinary, deferred=True)
    etag: Mapped[str | None] = mapped_column(String(64))
    summary: Mapped[dict] = mapped_column(DOCUMENT, default=dict)
    generated_at: Mapped[datetime | None] = mapped_column(DateTime)
    next_refresh_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None), index=True)
    message: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))


class XmlFeedImage(Base):
    __tablename__ = "pcm_xml_feed_images"
    feed_id: Mapped[str] = mapped_column(ForeignKey("pcm_xml_feeds.id", ondelete="CASCADE"), primary_key=True)
    source_id: Mapped[str] = mapped_column(String(64), primary_key=True)
