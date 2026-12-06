from datetime import UTC, datetime, timedelta
import secrets

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.config import settings
from app.models.enterprise import SeatRequest, TeamInvitation
from app.models.saas import Membership, User, Workspace
from app.schemas.team import AcceptInvitation, InviteInput, RoleChange, SeatRequestInput
from app.services.plans import PLANS, ROLE_MIGRATION
from app.services.product_lifecycle import record_audit
from app.services.rbac import PERMISSIONS, role_for
from app.services.saas_core import lock_workspace
from app.services.security import current_user, digest, fail, rate_limit, ready_workspace, require_account, require_owner
from app.services.team import ensure_seat, pending_invitations, seat_limits, seat_usage
from app.services.plans import normalize_role

router = APIRouter(prefix="/api/v1", tags=["PCM workspace team"])


VALID_ROLES = ("owner", "admin", "manager", "content_editor", "packer", "worker", "viewer")
WORKER_ROLES = ("packer", "worker", "viewer")


class WorkerCredentialsInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    worker_login: str = Field(pattern=r"^[A-Za-z0-9_.-]{3,64}$")
    worker_password: SecretStr = Field(min_length=4, max_length=72)

    @field_validator("worker_login")
    @classmethod
    def canonical_login(cls, value):
        return value.lower()

    @field_validator("worker_password")
    @classmethod
    def password_bytes(cls, value):
        password = value.get_secret_value()
        if len(password.encode("utf-8")) > 72 or "\x00" in password or password.isspace():
            raise ValueError("Некоректний пароль: до 72 байтів UTF-8")
        return value


class PackerCreateInput(WorkerCredentialsInput):
    full_name: str = Field(min_length=2, max_length=120)


def worker_admin(request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    from app.services.security import workspace_access
    identifier = request.path_params.get("workspace_id") or request.query_params.get("workspace_id") or user.workspace_id
    if not identifier: fail(404, "Робочий простір не знайдено")
    workspace = workspace_access(str(identifier), request, user, db)
    require_account(user)
    if role_for(db, workspace, user) not in {"owner", "admin"}:
        fail(403, "Потрібні права власника або адміністратора")
    lock_workspace(db, workspace)
    return workspace


def save_worker_credentials(db, member, payload):
    from app.services.passwords import hash_password
    previous = db.scalar(select(Membership.id).where(Membership.worker_login == payload.worker_login, Membership.id != member.id))
    if previous: fail(409, "Такий складський логін уже використовується")
    member.worker_login = payload.worker_login
    member.worker_password_hash = hash_password(payload.worker_password.get_secret_value())
    member.worker_config = {**(member.worker_config or {}), "portal_active": True}
    # Replacing credentials invalidates already-issued portal sessions.
    from app.models.worker_portal import WorkerSession
    from sqlalchemy import delete
    db.execute(delete(WorkerSession).where(WorkerSession.workspace_id == member.workspace_id, WorkerSession.user_id == member.user_id))
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        fail(409, "Такий складський логін уже використовується")
    return {"member_id": member.id, "worker_login": member.worker_login, "has_worker_password": True}


@router.post("/team/members/{member_id}/worker-credentials")
@router.post("/workspaces/{workspace_id}/team/members/{member_id}/worker-credentials")
def worker_credentials(member_id: str, payload: WorkerCredentialsInput, workspace: Workspace = Depends(worker_admin), db: Session = Depends(get_db)):
    member = db.scalar(select(Membership).where(Membership.id == member_id, Membership.workspace_id == workspace.id))
    if not member: fail(404, "Учасника не знайдено")
    if normalize_role(member.role) != "packer": fail(422, "Складські облікові дані доступні лише пакувальнику")
    return save_worker_credentials(db, member, payload)


@router.post("/team/packers", status_code=201)
@router.post("/workspaces/{workspace_id}/team/packers", status_code=201)
def create_packer(payload: PackerCreateInput, workspace: Workspace = Depends(worker_admin), db: Session = Depends(get_db)):
    ensure_seat(db, workspace, "packer")
    email = payload.worker_login + "@worker.local"
    if db.scalar(select(Membership.id).where(Membership.worker_login == payload.worker_login)) or db.scalar(select(User.id).where(User.email == email)):
        fail(409, "Такий складський логін уже використовується")
    user = User(email=email, full_name=payload.full_name.strip(), is_active=True, is_guest=False,
                onboarded=True, email_verified=False, workspace_id=workspace.id)
    db.add(user)
    try:
        db.flush()
        member = Membership(workspace_id=workspace.id, user_id=user.id, role="packer", worker_config={"portal_active": True})
        db.add(member)
        db.flush()
        result = save_worker_credentials(db, member, payload)
    except IntegrityError:
        db.rollback()
        fail(409, "Такий складський логін уже використовується")
    return {**result, "user_id": user.id, "full_name": user.full_name, "role": "packer", "workspace_id": workspace.id}


def owner(db, workspace, user):
    require_account(user)
    require_owner(db, workspace, user)
    lock_workspace(db, workspace)
    require_owner(db, workspace, user)


@router.get("/workspaces/{workspace_id}/team")
def team(workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    role = role_for(db, workspace, user)
    used, pending = seat_usage(db, workspace.id)
    legacy_used = {
        "boss": used["owner"],
        "manager": used["manager"] + used["admin"] + used["content_editor"],
        "worker": used["packer"] + used["worker"] + used["viewer"],
    }
    legacy_pending = {
        "manager": pending["manager"] + pending["admin"] + pending["content_editor"],
        "worker": pending["packer"] + pending["worker"] + pending["viewer"],
    }
    members = db.execute(select(Membership, User).join(User, Membership.user_id == User.id).where(Membership.workspace_id == workspace.id).order_by(User.full_name, User.id))
    invites = db.scalars(select(TeamInvitation).where(*pending_invitations(workspace.id)).order_by(TeamInvitation.created_at.desc())) if role == "owner" else []
    orders = db.scalars(select(SeatRequest).where(SeatRequest.workspace_id == workspace.id).order_by(SeatRequest.created_at.desc()).limit(20)) if role == "owner" else []
    return {"role": role, "permissions": sorted(PERMISSIONS.get(role, set())), "limits": seat_limits(workspace), "used": legacy_used, "pending": legacy_pending,
            "ai_tickets_monthly": PLANS[workspace.plan]["ai_tickets_monthly"], "payment_connected": False, "billing_enabled": settings.billing_enabled,
            "active_seats": legacy_used,
            "used": legacy_used,
            "pending": legacy_pending,
            "extra_seats": {role: (workspace.extra_manager_seats or 0) if role in {"admin", "manager", "content_editor"} else (workspace.extra_worker_seats or 0) if role in {"packer", "viewer"} else 0 for role in VALID_ROLES},
            "members": [{"id": member.id, "user_id": person.id, "email": person.email, "name": person.full_name, "role": normalize_role(member.role), "is_active": person.is_active, "worker_config": member.worker_config,
                         "worker_login": member.worker_login, "has_worker_password": bool(member.worker_password_hash)} for member, person in members],
            "invitations": [{"id": entry.id, "email": entry.email, "role": entry.role, "expires_at": entry.expires_at.isoformat() + "Z"} for entry in invites],
            "seat_requests": [{"id": entry.id, "role": entry.role, "quantity": entry.quantity, "status": entry.status, "created_at": entry.created_at.isoformat() + "Z"} for entry in orders]}


@router.post("/workspaces/{workspace_id}/team/invitations", status_code=201)
def invite(payload: InviteInput, workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    require_owner(db, workspace, user)
    rate_limit(db, "team-invite:" + workspace.id, 30, 3600)
    owner(db, workspace, user)
    if payload.role not in VALID_ROLES:
        fail(400, f"Невідома роль. Допустимі: {', '.join(VALID_ROLES)}")
    if db.scalar(select(Membership.id).join(User, Membership.user_id == User.id).where(Membership.workspace_id == workspace.id, User.email == payload.email)):
        fail(409, "Користувач уже є учасником простору")
    if db.scalar(select(TeamInvitation.id).where(*pending_invitations(workspace.id), TeamInvitation.email == payload.email)):
        fail(409, "Для цього email уже є активне запрошення")
    if payload.role == "worker":
        used, pending = seat_usage(db, workspace.id)
        worker_count = used["packer"] + used["worker"] + used["viewer"] + pending["packer"] + pending["worker"] + pending["viewer"]
        if workspace.plan == "LITE" and worker_count >= 3:
            fail(409, "Ліміт worker-місць тарифу LITE вичерпано")
    else:
        ensure_seat(db, workspace, payload.role)
    token = secrets.token_urlsafe(32)
    invitation = TeamInvitation(workspace_id=workspace.id, email=str(payload.email), role=payload.role, created_by=user.id,
                                token_digest=digest("team-invite:" + token), expires_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(days=7))
    db.add(invitation)
    db.flush()
    record_audit(db, workspace.id, "team", invitation.id, "invitation_created", {"email": {"after": str(payload.email)}, "role": {"after": payload.role}})
    db.commit()
    return {"id": invitation.id, "token": token, "expires_at": invitation.expires_at.isoformat() + "Z", "delivery": "manual"}


@router.delete("/workspaces/{workspace_id}/team/invitations/{invitation_id}")
def revoke(invitation_id: str, workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    owner(db, workspace, user)
    invitation = db.scalar(select(TeamInvitation).where(TeamInvitation.id == invitation_id, TeamInvitation.workspace_id == workspace.id))
    if not invitation:
        fail(404, "Запрошення не знайдено")
    if not invitation.accepted_at and not invitation.revoked_at:
        invitation.revoked_at = datetime.now(UTC).replace(tzinfo=None)
        record_audit(db, workspace.id, "team", invitation.id, "invitation_revoked", {})
    db.commit()
    return {"status": "ok"}


@router.post("/team-invitations/accept")
def accept(payload: AcceptInvitation, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    if not user.onboarded:
        fail(403, "Спочатку завершіть онбординг")
    rate_limit(db, "team-accept:" + user.id, 20, 3600)
    invitation = db.scalar(select(TeamInvitation).where(TeamInvitation.token_digest == digest("team-invite:" + payload.token)))
    if not invitation or invitation.email != (user.email or "").lower():
        fail(404, "Запрошення не знайдено для вашого email")
    workspace = db.get(Workspace, invitation.workspace_id)
    lock_workspace(db, workspace)
    db.refresh(invitation)
    member = db.scalar(select(Membership).where(Membership.workspace_id == workspace.id, Membership.user_id == user.id))
    if invitation.accepted_at and member:
        return {"workspace_id": workspace.id, "status": "accepted"}
    if invitation.revoked_at or invitation.accepted_at or invitation.expires_at <= datetime.now(UTC).replace(tzinfo=None):
        fail(410, "Запрошення відкликано або строк дії завершився")
    if member:
        fail(409, "Ви вже є учасником цього простору")
    used, pending = seat_usage(db, workspace.id)
    # Pending includes this invitation; the reserved seat converts to membership.
    normalized_role = normalize_role(invitation.role)
    if normalized_role not in VALID_ROLES: fail(409, "Роль запрошення більше не підтримується")
    if used[normalized_role] + pending[normalized_role] > seat_limits(workspace)[normalized_role]:
        fail(409, "Для ролі більше немає вільного місця")
    db.add(Membership(workspace_id=workspace.id, user_id=user.id, role=normalized_role))
    invitation.accepted_at = datetime.now(UTC).replace(tzinfo=None)
    record_audit(db, workspace.id, "team", user.id, "member_joined", {"role": {"before": None, "after": invitation.role}})
    db.commit()
    return {"workspace_id": workspace.id, "status": "accepted"}


@router.patch("/workspaces/{workspace_id}/team/members/{member_id}")
def change_role(member_id: str, payload: RoleChange, workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    owner(db, workspace, user)
    member = db.scalar(select(Membership).where(Membership.id == member_id, Membership.workspace_id == workspace.id))
    if not member:
        fail(404, "Учасника не знайдено")
    if member.user_id == workspace.owner_id:
        fail(409, "Роль єдиного Owner змінювати не можна")
    if member.role != payload.expected_role:
        fail(409, "Роль уже змінено. Оновіть список команди")
    if payload.role not in VALID_ROLES:
        fail(400, f"Невідома роль. Допустимі: {', '.join(VALID_ROLES)}")
    if member.role != payload.role:
        ensure_seat(db, workspace, payload.role)
        record_audit(db, workspace.id, "team", member.user_id, "role_changed", {"role": {"before": member.role, "after": payload.role}})
        member.role = payload.role
        # Handle worker_config for packer/viewer roles
        if payload.role in WORKER_ROLES:
            # Default worker config - admin should customize
            member.worker_config = {
                "portal_active": True,
                "warehouse_id": "",
                "allowed_statuses": ["confirmed", "packed"],
                "can_print_ttn": True,
                "can_print_labels": True,
            }
        else:
            member.worker_config = {}
    db.commit()
    return {"status": "ok"}


@router.delete("/workspaces/{workspace_id}/team/members/{member_id}")
def remove_member(member_id: str, workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    owner(db, workspace, user)
    member = db.scalar(select(Membership).where(Membership.id == member_id, Membership.workspace_id == workspace.id))
    if not member:
        fail(404, "Учасника не знайдено")
    if member.user_id == workspace.owner_id:
        fail(409, "Єдиного Owner видалити не можна")
    person = db.get(User, member.user_id)
    if person.workspace_id == workspace.id:
        person.workspace_id = db.scalar(select(Membership.workspace_id).where(Membership.user_id == person.id, Membership.workspace_id != workspace.id).limit(1))
    record_audit(db, workspace.id, "team", member.user_id, "member_removed", {"role": {"before": member.role, "after": None}})
    db.delete(member)
    db.commit()
    return {"status": "ok"}


@router.post("/workspaces/{workspace_id}/team/seat-requests", status_code=201)
def request_seats(payload: SeatRequestInput, workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    owner(db, workspace, user)
    existing = db.scalar(select(SeatRequest).where(SeatRequest.workspace_id == workspace.id, SeatRequest.request_key == payload.request_key))
    if existing:
        if (existing.role, existing.quantity) != (payload.role, payload.quantity):
            fail(409, "Ключ заявки вже використано з іншими параметрами")
        return {"id": existing.id, "status": existing.status, "payment_connected": False}
    if db.scalar(select(SeatRequest.id).where(SeatRequest.workspace_id == workspace.id, SeatRequest.status == "pending")):
        fail(409, "У просторі вже є заявка на додаткові місця")
    order = SeatRequest(workspace_id=workspace.id, user_id=user.id, role=payload.role, quantity=payload.quantity, request_key=payload.request_key)
    db.add(order)
    db.flush()
    record_audit(db, workspace.id, "seats", order.id, "seats_requested", {"role": {"after": payload.role}, "quantity": {"after": payload.quantity}})
    db.commit()
    return {"id": order.id, "status": "pending", "payment_connected": False}
