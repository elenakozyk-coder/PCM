"""Workspace freeze, authenticated abuse detection and Boss-only recovery."""
from datetime import UTC, datetime, timedelta
import hashlib
import hmac
import json
import secrets
import time

from fastapi import HTTPException
import pyotp
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.config import settings
from app.models.engagement import SecurityIncident, SecurityNotification, WorkspaceProtection
from app.models.saas import Membership, RateBucket, User, Workspace
from app.services.error_levels import LOCK_MESSAGE
from app.services.product_lifecycle import record_audit
from app.services.security import cipher, digest, fail


def assert_open(workspace):
    if workspace.security_locked_at:
        raise HTTPException(423, detail={"message": LOCK_MESSAGE, "severity": "security", "error_id": "WORKSPACE_LOCKED",
                                        "workspace_id": workspace.id, "incident_id": workspace.security_incident_id})


def lock_row(db, workspace):
    db.execute(update(Workspace).where(Workspace.id == workspace.id).values(product_count=Workspace.product_count))
    db.refresh(workspace)


def protection(db, workspace):
    config = db.get(WorkspaceProtection, workspace.id)
    if not config:
        config = WorkspaceProtection(workspace_id=workspace.id)
        db.add(config)
        db.flush()
    return config


def require_boss(db, workspace, user):
    membership = db.scalar(select(Membership).where(Membership.workspace_id == workspace.id, Membership.user_id == user.id))
    if user.is_guest or workspace.owner_id != user.id or not membership or membership.role != "owner":
        fail(403, "Підтвердження доступне лише Owner цього простору")


def _bucket(db, key, seconds):
    from app.services.achievements import insert_for
    window = int(time.time()) // seconds
    statement = insert_for(db.connection(), RateBucket).values(id=digest(f"safety:{key}:{window}"), count=1, reset_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(seconds=seconds))
    count = db.execute(statement.on_conflict_do_update(index_elements=[RateBucket.id], set_={"count": RateBucket.count + 1}).returning(RateBucket.count)).scalar_one()
    db.commit()
    return count


def schedule_notifications(db, workspace, incident):
    now = datetime.now(UTC).replace(tzinfo=None)
    token = secrets.token_urlsafe(32)
    incident.token_digest, incident.token_expires_at = digest("unlock:" + token), now + timedelta(minutes=30)
    boss = db.get(User, workspace.owner_id)
    config = db.get(WorkspaceProtection, workspace.id)
    targets = [("email", boss.email)] if boss and boss.email else []
    if config and config.telegram_chat_id:
        targets.append(("telegram", config.telegram_chat_id))
    # Cancel obsolete queued links on resend. Never expose delivery tokens in a DTO/log.
    for row in db.scalars(select(SecurityNotification).where(SecurityNotification.incident_id == incident.id, SecurityNotification.status != "sent")):
        row.status, row.payload_encrypted = "cancelled", None
    content = {"workspace_id": workspace.id, "workspace_name": workspace.name, "incident_id": incident.id, "token": token}
    for channel, recipient in targets:
        db.add(SecurityNotification(incident_id=incident.id, channel=channel, recipient=recipient,
                                    payload_encrypted=cipher().encrypt(json.dumps(content).encode()).decode()))


def activate(db, workspace, actor_id, reason):
    lock_row(db, workspace)
    if workspace.security_locked_at:
        return db.get(SecurityIncident, workspace.security_incident_id)
    incident = SecurityIncident(workspace_id=workspace.id, actor_id=actor_id, reason=reason,
                                token_digest="pending", token_expires_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(minutes=30))
    db.add(incident)
    db.flush()
    workspace.security_locked_at, workspace.security_incident_id = incident.locked_at, incident.id
    schedule_notifications(db, workspace, incident)
    record_audit(db, workspace.id, "security", incident.id, "workspace_locked", {"reason": {"after": reason}, "actor_id": {"after": actor_id}})
    db.commit()
    return incident


def admit(db, workspace, user, request):
    assert_open(workspace)
    if request.method not in {"POST", "PUT", "PATCH", "DELETE"}:
        return
    count = _bucket(db, f"writes:{workspace.id}:{user.id}", 60)
    if count > settings.security_mutations_per_minute:
        if user.is_guest:
            fail(429, "Забагато дій за хвилину. Зачекайте перед повтором")
        activate(db, workspace, user.id, "authenticated_mutation_spam")
        assert_open(workspace)
    # Counter commit released the transaction. Refresh before continuing admission.
    db.refresh(workspace)
    assert_open(workspace)


def record_denial(request):
    """Only an authenticated member can accumulate workspace strikes.

    Unknown users, foreign workspace probes and ordinary validation errors never
    let an outsider freeze an arbitrary tenant.
    """
    if getattr(request.state, "security_exempt", False) or not getattr(request.state, "security_workspace_id", None):
        return None
    with Session(bind=request.state.security_bind, expire_on_commit=False) as db:
        workspace = db.get(Workspace, request.state.security_workspace_id)
        user = db.get(User, request.state.security_user_id)
        if not workspace or not user or user.is_guest or workspace.security_locked_at:
            return None
        if _bucket(db, f"denials:{workspace.id}:{user.id}", 60) >= settings.security_denials_per_minute:
            activate(db, workspace, user.id, "repeated_permission_violations")
            return {"workspace_id": workspace.id, "incident_id": workspace.security_incident_id}
    return None


def verify_password_proof(user, value):
    from app.services.passwords import verify_password
    if not user.hashed_password or not verify_password(value, user.hashed_password):
        fail(403, "Підтвердьте дію правильним паролем облікового запису")


def use_factor(config, workspace_id, code, recovery_code):
    if recovery_code:
        candidate = digest("recovery:" + workspace_id + ":" + recovery_code.replace("-", "").replace(" ", "").upper())
        for index, stored in enumerate(config.recovery_hashes):
            if hmac.compare_digest(candidate, stored):
                config.recovery_hashes = config.recovery_hashes[:index] + config.recovery_hashes[index + 1:]
                return True
        return False
    if not config.totp_secret_encrypted or not code:
        return False
    secret = cipher().decrypt(config.totp_secret_encrypted.encode()).decode()
    totp, step = pyotp.TOTP(secret), int(time.time()) // 30
    for candidate in (step - 1, step, step + 1):
        if candidate > config.last_totp_step and hmac.compare_digest(str(code), totp.at(candidate * 30)):
            config.last_totp_step = candidate
            return True
    return False


def unlock(db, workspace, user, payload, recent_login=False):
    require_boss(db, workspace, user)
    lock_row(db, workspace)
    if not workspace.security_locked_at:
        return
    if workspace.security_incident_id != payload.incident_id:
        fail(409, "Інцидент уже змінився. Оновіть стан захисту")
    incident = db.get(SecurityIncident, workspace.security_incident_id)
    config = protection(db, workspace)
    valid = False
    if config.totp_secret_encrypted:
        valid = use_factor(config, workspace.id, payload.code, payload.recovery_code)
    elif payload.notification_token:
        valid = incident.token_expires_at > datetime.now(UTC).replace(tzinfo=None) and hmac.compare_digest(incident.token_digest, digest("unlock:" + payload.notification_token))
    elif user.hashed_password:
        from app.services.passwords import verify_password
        valid = verify_password(payload.password.get_secret_value(), user.hashed_password)
    elif recent_login and payload.recent_login_confirmation:
        valid = True
    if not valid:
        incident.attempts += 1
        db.commit()
        fail(403, "Підтвердження недійсне або вже використане. Перевірте код чи пароль")
    incident.unlocked_at, incident.unlocked_by, incident.token_digest = datetime.now(UTC).replace(tzinfo=None), user.id, "used"
    workspace.security_locked_at = workspace.security_incident_id = None
    for row in db.scalars(select(SecurityNotification).where(SecurityNotification.incident_id == incident.id)):
        row.payload_encrypted = None
        if row.status != "sent":
            row.status = "cancelled"
    record_audit(db, workspace.id, "security", incident.id, "workspace_unlocked", {"confirmed_by": {"after": user.id}})
    db.commit()


def state(db, workspace, user):
    config = db.get(WorkspaceProtection, workspace.id)
    is_boss = not user.is_guest and workspace.owner_id == user.id
    incident = db.get(SecurityIncident, workspace.security_incident_id) if workspace.security_incident_id else None
    notifications = db.scalars(select(SecurityNotification).where(SecurityNotification.incident_id == incident.id).order_by(SecurityNotification.created_at.desc()).limit(10)) if incident and is_boss else []
    return {"locked": bool(workspace.security_locked_at), "incident_id": workspace.security_incident_id,
            "locked_at": workspace.security_locked_at.isoformat() + "Z" if workspace.security_locked_at else None,
            "message": LOCK_MESSAGE if workspace.security_locked_at else "Простір активний", "can_unlock": is_boss,
            "totp_enabled": bool(config and config.totp_secret_encrypted) if is_boss else False,
            "password_confirmation_available": bool(user.hashed_password) if is_boss else False,
            "recovery_codes_remaining": len(config.recovery_hashes) if config and is_boss else 0,
            "telegram_chat_id": config.telegram_chat_id if config and is_boss else "",
            "email_configured": settings.security_notifications_enabled and bool(settings.smtp_host and settings.smtp_from), "telegram_configured": settings.security_notifications_enabled and bool(settings.telegram_bot_token.get_secret_value()),
            "notifications": [{"channel": row.channel, "status": row.status, "message": row.message,
                               "sent_at": row.sent_at.isoformat() + "Z" if row.sent_at else None} for row in notifications]}
