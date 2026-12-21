from __future__ import annotations

import secrets
from datetime import UTC, datetime

import httpx
from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import settings
from app.database.session import get_db
from app.models.beta import (
    BetaAccessRequest,
    BetaConfig,
    BetaFeatureVote,
    BetaFeedbackReport,
    BetaInviteCode,
    BetaOnboardingSurvey,
)
from app.models.saas import User
from app.services.security import current_user, fail

router = APIRouter(tags=["PCM Early Access"])
FOUNDER_EMAIL = "illakozyk2014@gmail.com"


def _config(db: Session) -> BetaConfig:
    row = db.scalar(select(BetaConfig).order_by(BetaConfig.created_at if hasattr(BetaConfig, "created_at") else BetaConfig.id))
    if row is None:
        row = BetaConfig(max_seats=7, launched_at=datetime.now(UTC).replace(tzinfo=None), release_name="PCM Early Access")
        db.add(row)
        db.commit()
        db.refresh(row)
    else:
        changed = False
        if row.max_seats != 7:
            row.max_seats = 7
            changed = True
        if row.release_name != "PCM Early Access":
            row.release_name = "PCM Early Access"
            changed = True
        if changed:
            db.commit()
    return row


def _is_founder_or_assistant(user: User) -> bool:
    return (user.email or "").lower() == FOUNDER_EMAIL or bool(getattr(user, "is_beta_assistant", False))


def _routes(path: str):
    return ["/beta" + path, "/api/v1/beta" + path]


class VerifyCodeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: str = Field(min_length=3, max_length=32)


class AccessRequestInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    full_name: str = Field(min_length=2, max_length=120)
    contact: str = Field(min_length=2, max_length=320)
    comment: str = Field(default="", max_length=2000)
    type: str = Field(default="direct_request", pattern=r"^(direct_request|referral)$")
    invited_by_email: str | None = Field(default=None, max_length=320)


class OnboardingInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    answers: dict = Field(default_factory=dict)


class FeedbackInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    report_type: str = Field(pattern=r"^(bug|recommendation|general)$")
    rating: int = Field(ge=1, le=5)
    message: str = Field(min_length=1, max_length=5000)
    page_context: str = Field(default="", max_length=500)


class VoteInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    feature_key: str = Field(min_length=1, max_length=100)


class AssistantInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(min_length=3, max_length=320)
    enabled: bool = True


class GenerateInviteInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    note: str = Field(default="", max_length=200)


@router.get(_routes("/status")[0])
@router.get(_routes("/status")[1])
def beta_status(db: Session = Depends(get_db)):
    config = _config(db)
    used = db.scalar(select(func.count()).select_from(BetaInviteCode).where(BetaInviteCode.status == "used")) or 0
    occupied = min(config.max_seats, used)
    return {
        "release_name": config.release_name,
        "max_seats": config.max_seats,
        "occupied_seats": occupied,
        "available_seats": max(0, config.max_seats - occupied),
        "launched_at": config.launched_at.isoformat() + "Z",
    }


@router.post(_routes("/verify-code")[0])
@router.post(_routes("/verify-code")[1])
def verify_beta_code(payload: VerifyCodeInput, db: Session = Depends(get_db)):
    code = payload.code.strip().upper()
    if code == "PCM-BETA-2026":
        return {"valid": True, "code": code, "master": True}
    config = _config(db)
    used = db.scalar(select(func.count()).select_from(BetaInviteCode).where(BetaInviteCode.status == "used")) or 0
    if used >= config.max_seats:
        fail(409, "Усі місця Early Access вже зайняті")
    row = db.scalar(select(BetaInviteCode).where(BetaInviteCode.code == code))
    if row:
        if row.status != "active":
            fail(409, "Інвайт-код уже використано або відкликано")
        return {"valid": True, "code": code, "note": row.note}
    if code == "PCM-EA-OWNER":
        return {"valid": True, "code": code, "master": True}
    fail(401, "Невірний або неактивний інвайт-код")


@router.post(_routes("/request-access")[0])
@router.post(_routes("/request-access")[1])
def request_access(payload: AccessRequestInput, db: Session = Depends(get_db)):
    if payload.type == "referral" and payload.invited_by_email:
        referrals = db.scalar(
            select(func.count()).select_from(BetaAccessRequest).where(
                BetaAccessRequest.invited_by_email == payload.invited_by_email.lower(),
                BetaAccessRequest.type == "referral",
            )
        ) or 0
        if referrals >= 2:
            fail(409, "Цей тестер уже використав ліміт 2 рефералів")
    db.add(BetaAccessRequest(
        full_name=payload.full_name.strip(),
        contact=payload.contact.strip(),
        comment=payload.comment.strip(),
        type=payload.type,
        invited_by_email=(payload.invited_by_email or "").lower() or None,
    ))
    db.commit()
    return {"status": "pending", "message": "Заявку надіслано власнику"}


def _require_founder(user: User):
    if (user.email or "").lower() != FOUNDER_EMAIL:
        fail(403, "Генерацію інвайт-кодів може виконувати лише власник")


@router.post(_routes("/invites/generate")[0])
@router.post(_routes("/invites/generate")[1])
def generate_invite(payload: GenerateInviteInput | None = None, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _require_founder(user)
    config = _config(db)
    used = db.scalar(select(func.count()).select_from(BetaInviteCode).where(BetaInviteCode.status == "used")) or 0
    active = db.scalar(select(func.count()).select_from(BetaInviteCode).where(BetaInviteCode.status == "active")) or 0
    if used + active >= config.max_seats:
        fail(409, "Ліміт 7 місць уже використано або зарезервовано")
    code = "PCM-EA-" + secrets.token_hex(4).upper()
    note = payload.note.strip() if payload and payload.note else ""
    db.add(BetaInviteCode(code=code, note=note, created_by_email=user.email or "", status="active"))
    db.commit()
    return {"code": code, "note": note}


@router.get(_routes("/admin/dashboard")[0])
@router.get(_routes("/admin/dashboard")[1])
def beta_dashboard(user: User = Depends(current_user), db: Session = Depends(get_db)):
    if not _is_founder_or_assistant(user):
        fail(403, "Потрібні права власника або помічника власника")
    requests = db.scalars(select(BetaAccessRequest).order_by(BetaAccessRequest.created_at.desc()))
    invites = db.scalars(select(BetaInviteCode).order_by(BetaInviteCode.created_at.desc()))
    config = _config(db)
    used = db.scalar(select(func.count()).select_from(BetaInviteCode).where(BetaInviteCode.status == "used")) or 0
    return {"items": [
        {"id": row.id, "full_name": row.full_name, "contact": row.contact, "comment": row.comment,
         "type": row.type, "status": row.status, "generated_code": row.generated_code, "created_at": row.created_at.isoformat() + "Z"}
        for row in requests
    ], "invites": [
        {"code": row.code, "note": row.note, "status": row.status, "used_by_email": row.used_by_email,
         "used_at": row.used_at.isoformat() + "Z" if row.used_at else None}
        for row in invites
    ], "max_seats": config.max_seats, "occupied_seats": min(config.max_seats, used),
    "available_seats": max(0, config.max_seats - used)}


@router.post(_routes("/admin/requests/{req_id}/approve")[0])
@router.post(_routes("/admin/requests/{req_id}/approve")[1])
def approve_request(req_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if not _is_founder_or_assistant(user):
        fail(403, "Потрібні права власника або помічника власника")
    row = db.get(BetaAccessRequest, req_id)
    if row is None:
        fail(404, "Заявку не знайдено")
    if row.status != "pending":
        fail(409, "Заявку вже оброблено")
    config = _config(db)
    used = db.scalar(select(func.count()).select_from(BetaInviteCode).where(BetaInviteCode.status == "used")) or 0
    active = db.scalar(select(func.count()).select_from(BetaInviteCode).where(BetaInviteCode.status == "active")) or 0
    if used + active >= config.max_seats:
        fail(409, "Ліміт місць Early Access вичерпано")
    code = "PCM-EA-" + secrets.token_hex(2).upper()
    db.add(BetaInviteCode(code=code, note=row.full_name, created_by_email=user.email or "", status="active"))
    row.status, row.generated_code = "approved", code
    db.commit()
    return {"status": "approved", "code": code}


@router.post(_routes("/admin/assistants")[0])
@router.post(_routes("/admin/assistants")[1])
def set_beta_assistant(payload: AssistantInput, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _require_founder(user)
    target = db.scalar(select(User).where(User.email == payload.email.strip().lower()))
    if target is None:
        fail(404, "Користувача з таким email не знайдено")
    target.is_beta_assistant = bool(payload.enabled)
    db.commit()
    return {"email": target.email, "is_beta_assistant": target.is_beta_assistant}


@router.post(_routes("/onboarding")[0])
@router.post(_routes("/onboarding")[1])
def onboarding(payload: OnboardingInput, user: User = Depends(current_user), db: Session = Depends(get_db)):
    db.add(BetaOnboardingSurvey(user_id=user.id, email=user.email or "", answers_json=payload.answers))
    user.onboarded = True
    db.commit()
    return {"status": "completed"}


@router.post(_routes("/feedback")[0])
@router.post(_routes("/feedback")[1])
def feedback(payload: FeedbackInput, user: User = Depends(current_user), db: Session = Depends(get_db)):
    row = BetaFeedbackReport(user_email=user.email or "", report_type=payload.report_type, rating=payload.rating,
                             message=payload.message, page_context=payload.page_context)
    db.add(row)
    db.commit()
    token_value = settings.telegram_bot_token
    token = token_value.get_secret_value() if hasattr(token_value, "get_secret_value") else str(token_value)
    chat_id = settings.telegram_chat_id
    if token and chat_id:
        try:
            httpx.post(
                f"https://api.telegram.org/bot{token}/sendMessage",
                json={"chat_id": chat_id, "text": f"PCM beta feedback: {payload.report_type} ★{payload.rating}\n{payload.message}"},
                timeout=5,
            )
        except httpx.RequestError:
            pass
    return {"status": "saved", "id": row.id}


@router.get(_routes("/roadmap")[0])
@router.get(_routes("/roadmap")[1])
def roadmap():
    return {"features": [
        {"key": "ai_card_generation", "title": "Спаркі Gemini AI та генерація карток"},
        {"key": "ttn", "title": "Генерація ТТН"},
        {"key": "marketplaces", "title": "Нові маркетплейси"},
        {"key": "inventory", "title": "Розширений складський облік"},
        {"key": "mobile_app", "title": "Мобільний застосунок"},
    ]}


@router.post(_routes("/roadmap/vote")[0])
@router.post(_routes("/roadmap/vote")[1])
def roadmap_vote(payload: VoteInput, user: User = Depends(current_user), db: Session = Depends(get_db)):
    existing = db.scalar(select(BetaFeatureVote).where(BetaFeatureVote.feature_key == payload.feature_key,
                                                       BetaFeatureVote.user_email == (user.email or "")))
    if existing:
        db.delete(existing)
        db.commit()
        return {"voted": False}
    db.add(BetaFeatureVote(feature_key=payload.feature_key, user_email=user.email or ""))
    db.commit()
    return {"voted": True}


@router.get(_routes("/system/status")[0])
@router.get(_routes("/system/status")[1])
@router.get("/api/v1/system/status")
def system_status():
    return {"status": "operational", "environment": settings.environment, "release": "PCM Early Access"}


class ReportErrorInput(FeedbackInput):
    pass


@router.post(_routes("/system/report-error")[0])
@router.post(_routes("/system/report-error")[1])
@router.post("/api/v1/system/report-error")
def report_error(payload: ReportErrorInput, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return feedback(FeedbackInput(report_type=payload.report_type, rating=payload.rating,
                                  message=payload.message, page_context=payload.page_context),
                    user=user, db=db)
