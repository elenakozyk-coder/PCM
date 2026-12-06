"""Durable achievements, private team rankings and workspace incident recovery."""
from datetime import UTC, datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.database.base import Base
from app.models.enterprise import DOCUMENT
from app.models.saas import uid


class UserPreferences(Base):
    __tablename__ = "pcm_user_preferences"
    user_id: Mapped[str] = mapped_column(ForeignKey("saas_users.id", ondelete="CASCADE"), primary_key=True)
    leaderboard_opt_in: Mapped[bool] = mapped_column(Boolean, default=False)
    mascot_enabled: Mapped[bool] = mapped_column(Boolean, default=True)


class ActivityEvent(Base):
    __tablename__ = "pcm_activity_events"
    __table_args__ = (UniqueConstraint("workspace_id", "metric", "event_key"),)
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("saas_users.id", ondelete="CASCADE"), index=True)
    metric: Mapped[str] = mapped_column(String(40))
    event_key: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))


class ActivityCounter(Base):
    __tablename__ = "pcm_activity_counters"
    __table_args__ = (UniqueConstraint("workspace_id", "user_id", "metric"),)
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("saas_users.id", ondelete="CASCADE"), index=True)
    metric: Mapped[str] = mapped_column(String(40))
    value: Mapped[int] = mapped_column(Integer, default=0)


class EarnedAchievement(Base):
    __tablename__ = "pcm_earned_achievements"
    __table_args__ = (UniqueConstraint("workspace_id", "user_id", "achievement_id"),)
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("saas_users.id", ondelete="CASCADE"), index=True)
    achievement_id: Mapped[str] = mapped_column(String(64))
    earned_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))


class WorkspaceProtection(Base):
    __tablename__ = "pcm_workspace_protection"
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), primary_key=True)
    totp_secret_encrypted: Mapped[str | None] = mapped_column(Text)
    pending_secret_encrypted: Mapped[str | None] = mapped_column(Text)
    pending_expires_at: Mapped[datetime | None] = mapped_column(DateTime)
    last_totp_step: Mapped[int] = mapped_column(Integer, default=-1)
    recovery_hashes: Mapped[list] = mapped_column(DOCUMENT, default=list)
    telegram_chat_id: Mapped[str] = mapped_column(String(30), default="")


class SecurityIncident(Base):
    __tablename__ = "pcm_security_incidents"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("saas_workspaces.id", ondelete="CASCADE"), index=True)
    reason: Mapped[str] = mapped_column(String(80))
    actor_id: Mapped[str | None] = mapped_column(String(32))
    token_digest: Mapped[str] = mapped_column(String(128))
    token_expires_at: Mapped[datetime] = mapped_column(DateTime)
    locked_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))
    unlocked_at: Mapped[datetime | None] = mapped_column(DateTime)
    unlocked_by: Mapped[str | None] = mapped_column(String(32))
    attempts: Mapped[int] = mapped_column(Integer, default=0)


class SecurityNotification(Base):
    __tablename__ = "pcm_security_notifications"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    incident_id: Mapped[str] = mapped_column(ForeignKey("pcm_security_incidents.id", ondelete="CASCADE"), index=True)
    channel: Mapped[str] = mapped_column(String(16))
    recipient: Mapped[str] = mapped_column(String(320))
    payload_encrypted: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(16), default="pending")
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    next_attempt_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None), index=True)
    claimed_at: Mapped[datetime | None] = mapped_column(DateTime)
    claim_id: Mapped[str | None] = mapped_column(String(32))
    message: Mapped[str] = mapped_column(String(250), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))
    sent_at: Mapped[datetime | None] = mapped_column(DateTime)
