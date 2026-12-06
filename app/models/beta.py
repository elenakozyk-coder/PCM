from __future__ import annotations

from datetime import UTC, datetime
from sqlalchemy import Boolean, DateTime, Integer, JSON, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.saas import uid
from app.database.base import Base


class BetaConfig(Base):
    __tablename__ = "pcm_beta_configs"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    max_seats: Mapped[int] = mapped_column(Integer, default=7)
    launched_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))
    release_name: Mapped[str] = mapped_column(String(100), default="PCM Early Access")


class BetaInviteCode(Base):
    __tablename__ = "pcm_beta_invite_codes"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    code: Mapped[str] = mapped_column(String(32), unique=True)
    note: Mapped[str] = mapped_column(String(200), default="")
    created_by_email: Mapped[str] = mapped_column(String(320))
    used_by_email: Mapped[str | None] = mapped_column(String(320))
    status: Mapped[str] = mapped_column(String(16), default="active")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))
    used_at: Mapped[datetime | None] = mapped_column(DateTime)


class BetaAccessRequest(Base):
    __tablename__ = "pcm_beta_access_requests"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    full_name: Mapped[str] = mapped_column(String(120))
    contact: Mapped[str] = mapped_column(String(320))
    comment: Mapped[str] = mapped_column(Text, default="")
    type: Mapped[str] = mapped_column(String(32), default="direct_request")
    invited_by_email: Mapped[str | None] = mapped_column(String(320))
    status: Mapped[str] = mapped_column(String(16), default="pending")
    generated_code: Mapped[str | None] = mapped_column(String(32))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))


class BetaOnboardingSurvey(Base):
    __tablename__ = "pcm_beta_onboarding_surveys"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    user_id: Mapped[str] = mapped_column(String(32), index=True)
    email: Mapped[str] = mapped_column(String(320))
    answers_json: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))


class BetaFeedbackReport(Base):
    __tablename__ = "pcm_beta_feedback_reports"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    user_email: Mapped[str] = mapped_column(String(320), default="")
    report_type: Mapped[str] = mapped_column(String(32), default="general")
    rating: Mapped[int] = mapped_column(Integer, default=5)
    message: Mapped[str] = mapped_column(Text)
    page_context: Mapped[str] = mapped_column(String(500), default="")
    status: Mapped[str] = mapped_column(String(16), default="new")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))


class BetaFeatureVote(Base):
    __tablename__ = "pcm_beta_feature_votes"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    feature_key: Mapped[str] = mapped_column(String(100))
    user_email: Mapped[str] = mapped_column(String(320))
