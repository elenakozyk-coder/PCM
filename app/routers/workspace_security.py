from datetime import UTC, datetime, timedelta
import secrets
import time

from fastapi import APIRouter, Depends, Request
from pydantic import Field, SecretStr, StrictBool
import hmac
import pyotp
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.models.saas import Membership, User, Workspace
from app.models.engagement import SecurityIncident
from app.schemas.saas import Input
from app.services import lockdown
from app.services.product_lifecycle import record_audit
from app.services.security import cipher, current_user, digest, fail, rate_limit

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}/security", tags=["PCM workspace protection"])


def security_workspace(workspace_id: str, request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    # Explicit recovery surface: membership is still required, the workspace's
    # normal routes stay frozen. No prefix-based bypass in the generic guard.
    request.state.security_exempt = True
    workspace = db.get(Workspace, workspace_id)
    member = db.scalar(select(Membership.id).where(Membership.workspace_id == workspace_id, Membership.user_id == user.id))
    if not workspace or not member:
        fail(404, "Робочий простір не знайдено")
    return workspace


class Proof(Input):
    recent_login_confirmation: StrictBool = False
    password: SecretStr = Field(default=SecretStr(""), max_length=1024)
    code: str = Field(default="", pattern=r"^([0-9]{6})?$")
    recovery_code: str = Field(default="", max_length=40)


class UnlockInput(Proof):
    incident_id: str = Field(min_length=32, max_length=32)
    notification_token: str = Field(default="", max_length=128)


class ContactInput(Proof):
    telegram_chat_id: str = Field(default="", pattern=r"^(-?\d{1,20})?$")


@router.get("/status")
def status(request: Request, workspace: Workspace = Depends(security_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    return response_state(db, workspace, user, request)


def recent_login(request):
    issued = getattr(request.state, "authenticated_at", None)
    return isinstance(issued, (float, int)) and 0 <= time.time() - issued <= 300


def response_state(db, workspace, user, request):
    return {**lockdown.state(db, workspace, user), "recent_login_available": not user.hashed_password and recent_login(request)}


@router.post("/unlock")
def unlock(payload: UnlockInput, request: Request, workspace: Workspace = Depends(security_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    lockdown.require_boss(db, workspace, user)
    rate_limit(db, "unlock:" + workspace.id + ":" + user.id, 5, 60)
    lockdown.unlock(db, workspace, user, payload, recent_login=recent_login(request))
    return response_state(db, workspace, user, request)


@router.post("/notify")
def resend(request: Request, workspace: Workspace = Depends(security_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    lockdown.require_boss(db, workspace, user)
    rate_limit(db, "security-notify:" + workspace.id, 3, 3600)
    lockdown.lock_row(db, workspace)
    if not workspace.security_locked_at:
        fail(409, "Активного інциденту немає")
    lockdown.schedule_notifications(db, workspace, db.get(SecurityIncident, workspace.security_incident_id))
    db.commit()
    return response_state(db, workspace, user, request)


def authorize_settings(db, workspace, user, proof, request):
    lockdown.require_boss(db, workspace, user)
    lockdown.lock_row(db, workspace)
    lockdown.assert_open(workspace)
    if user.hashed_password:
        lockdown.verify_password_proof(user, proof.password.get_secret_value())
    elif not (proof.recent_login_confirmation and recent_login(request)):
        fail(403, "Увійдіть повторно через Google або email та підтвердьте дію протягом 5 хвилин")
    config = lockdown.protection(db, workspace)
    if config.totp_secret_encrypted and not lockdown.use_factor(config, workspace.id, proof.code, proof.recovery_code):
        fail(403, "Потрібен новий код автентифікатора або резервний код")
    return config


@router.post("/totp/setup")
def setup_totp(payload: Proof, request: Request, workspace: Workspace = Depends(security_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    lockdown.require_boss(db, workspace, user)
    rate_limit(db, "totp-setup:" + workspace.id, 5, 300)
    config = authorize_settings(db, workspace, user, payload, request)
    secret = pyotp.random_base32()
    config.pending_secret_encrypted, config.pending_expires_at = cipher().encrypt(secret.encode()).decode(), datetime.now(UTC).replace(tzinfo=None) + timedelta(minutes=10)
    db.commit()
    return {"secret": secret, "provisioning_uri": pyotp.TOTP(secret).provisioning_uri(name=user.email or user.full_name, issuer_name="PCM Workspace"), "expires_in": 600}


@router.post("/totp/confirm")
def confirm_totp(payload: Proof, workspace: Workspace = Depends(security_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    lockdown.require_boss(db, workspace, user)
    rate_limit(db, "totp-confirm:" + workspace.id, 5, 60)
    lockdown.lock_row(db, workspace)
    lockdown.assert_open(workspace)
    config = lockdown.protection(db, workspace)
    if not config.pending_secret_encrypted or not config.pending_expires_at or config.pending_expires_at <= datetime.now(UTC).replace(tzinfo=None):
        fail(410, "Налаштування автентифікатора прострочено. Почніть знову")
    secret = cipher().decrypt(config.pending_secret_encrypted.encode()).decode()
    step = int(time.time()) // 30
    matched = next((value for value in (step - 1, step, step + 1) if hmac.compare_digest(pyotp.TOTP(secret).at(value * 30), payload.code)), None)
    if matched is None:
        fail(403, "Неправильний код автентифікатора")
    codes = [secrets.token_hex(8).upper() for _ in range(10)]
    config.totp_secret_encrypted, config.last_totp_step = config.pending_secret_encrypted, matched
    config.pending_secret_encrypted = config.pending_expires_at = None
    config.recovery_hashes = [digest("recovery:" + workspace.id + ":" + code) for code in codes]
    record_audit(db, workspace.id, "security", workspace.id, "workspace_factor_enabled", {})
    db.commit()
    return {"enabled": True, "recovery_codes": [code[:8] + "-" + code[8:] for code in codes]}


@router.put("/contact")
def contact(payload: ContactInput, request: Request, workspace: Workspace = Depends(security_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    lockdown.require_boss(db, workspace, user)
    rate_limit(db, "security-contact:" + workspace.id, 5, 300)
    config = authorize_settings(db, workspace, user, payload, request)
    config.telegram_chat_id = payload.telegram_chat_id
    record_audit(db, workspace.id, "security", workspace.id, "security_contact_changed", {})
    db.commit()
    return response_state(db, workspace, user, request)
