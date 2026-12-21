from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.beta import BetaConfig, BetaInviteCode
from app.models.saas import Membership, User, Workspace


FOUNDER_EMAIL = "illakozyk2014@gmail.com"
STARTER_INVITES = (
    ("PCM-VIP-TEACHER", "Вчителька (VIP)"),
    ("PCM-VIP-FAMILY1", "Тато / Сім'я"),
    ("PCM-EA-START03", "Тестер першої хвилі"),
)


def seed_closed_beta(db: Session) -> None:
    config = db.scalar(select(BetaConfig).order_by(BetaConfig.id).limit(1))
    if config is None:
        config = BetaConfig(
            max_seats=7,
            launched_at=datetime.now(UTC).replace(tzinfo=None),
            release_name="PCM Early Access",
        )
        db.add(config)
    else:
        config.max_seats = 7
        config.release_name = "PCM Early Access"

    founder = db.scalar(select(User).where(User.email == FOUNDER_EMAIL))
    if founder is not None and (founder.email_verified or founder.is_founder):
        founder.full_name = "Ілля Козук"
        founder.is_founder = True
        for membership in db.scalars(select(Membership).join(Workspace).where(
            Membership.user_id == founder.id, Workspace.owner_id == founder.id,
        )):
            membership.role = "owner"

    for code, note in STARTER_INVITES:
        existing = db.scalar(select(BetaInviteCode.id).where(BetaInviteCode.code == code).limit(1))
        if existing is None:
            db.add(BetaInviteCode(
                code=code,
                note=note,
                created_by_email=FOUNDER_EMAIL,
                status="active",
            ))

    db.commit()
