"""Worker Portal services: auth, orders, TTN, labels, audit."""
import secrets
from datetime import UTC, datetime, timedelta
from sqlalchemy.orm import Session
from sqlalchemy import select, func
from typing import Optional

from app.models.worker_portal import WorkerSession, WorkerActionLog
from app.models.saas import User, Workspace, Membership, Card
from app.models.billing import BillingContract
from app.services.plans import PLANS, normalize_role
from app.services.security import fail, digest
from app.config import settings


WORKER_SESSION_TTL_HOURS = 8


def create_worker_session(db: Session, user: User, workspace: Workspace, role: str, device_info: dict) -> str:
    """Create a short-lived worker session token."""
    token = secrets.token_urlsafe(48)
    session = WorkerSession(
        id=digest(token),
        user_id=user.id,
        workspace_id=workspace.id,
        role=role,
        expires_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(hours=WORKER_SESSION_TTL_HOURS),
        device_info={**device_info, "scope": "worker_only"},
    )
    db.add(session)
    db.commit()
    return token


def verify_worker_session(db: Session, token: str) -> tuple[User, Workspace, str]:
    """Verify worker session token and return user, workspace, role."""
    session = db.get(WorkerSession, digest(token))
    if not session or session.expires_at <= datetime.now(UTC).replace(tzinfo=None):
        fail(401, "Worker session expired or invalid")
    user = db.get(User, session.user_id)
    workspace = db.get(Workspace, session.workspace_id)
    if not user or not workspace or not user.is_active:
        fail(401, "Worker session invalid")
    if workspace.security_locked_at:
        fail(423, "Робочий простір тимчасово заблоковано")
    membership = db.scalar(select(Membership).where(
        Membership.workspace_id == workspace.id,
        Membership.user_id == user.id,
    ))
    if not membership or normalize_role(membership.role) != normalize_role(session.role) or not (membership.worker_config or {}).get("portal_active"):
        fail(401, "Доступ до порталу пакера завершено")
    if normalize_role(session.role) not in {"packer", "viewer"}:
        fail(403, "Токен не належить складському порталу")
    if user.expires_at and user.expires_at <= datetime.now(UTC).replace(tzinfo=None):
        fail(401, "Строк дії акаунту завершено")
    return user, workspace, normalize_role(session.role)


def revoke_worker_session(db: Session, token: str) -> bool:
    """Revoke a worker session."""
    session = db.get(WorkerSession, digest(token))
    if session:
        db.delete(session)
        db.commit()
        return True
    return False


def log_worker_action(
    db: Session,
    workspace_id: str,
    user_id: str,
    role: str,
    action: str,
    entity_type: str,
    entity_id: str,
    metadata: dict | None = None
):
    """Log worker action for audit."""
    log = WorkerActionLog(
        workspace_id=workspace_id,
        user_id=user_id,
        role=role,
        action=action,
        entity_type=entity_type,
        entity_id=entity_id,
        details=metadata or {},
    )
    db.add(log)
    db.commit()


def get_packer_orders(
    db: Session,
    workspace_id: str,
    warehouse_id: str | None = None,
    status_filter: list[str] | None = None,
    limit: int = 50,
    offset: int = 0
):
    """Get orders for packer (without prices/margins)."""
    # This would query the orders table - placeholder for now
    # In real implementation, would join with order items, products
    # but exclude price, cost, margin, supplier fields
    pass


def generate_ttn(
    db: Session,
    order_id: str,
    carrier: str,
    warehouse_id: str
) -> dict:
    """Generate TTN for carrier (Nova Poshta / Ukrposhta / Meest)."""
    # Placeholder - would integrate with carrier APIs
    # Return tracking number and PDF/HTML for printing
    return {
        "tracking_number": f"TN{secrets.token_hex(8).upper()}",
        "carrier": carrier,
        "pdf_url": f"/api/v1/worker/orders/{order_id}/ttn/pdf",
        "label_data": {},
    }


def print_labels(
    db: Session,
    order_id: str,
    format: str = "thermal_4x6"
) -> dict:
    """Generate labels for thermal printer."""
    # Placeholder - would generate ZPL/EPL/PDF for thermal printer
    return {
        "pdf_url": f"/api/v1/worker/orders/{order_id}/labels/pdf",
        "format": format,
        "count": 1,
    }


def get_worker_products(
    db: Session,
    workspace_id: str,
    query: str,
    limit: int = 20
):
    """Search products for worker (basic info only)."""
    query_set = select(Card).where(Card.workspace_id == workspace_id)
    if query:
        escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        query_set = query_set.where(Card.sku.ilike(f"%{escaped}%", escape="\\") | Card.title.ilike(f"%{escaped}%", escape="\\"))
    fields = ("id", "sku", "title", "barcode", "image_urls", "height_cm", "width_cm", "length_cm", "weight_kg")
    return [{**{key: getattr(card, key) for key in fields}, "cost_price": None, "margin": None, "profit": None}
            for card in db.scalars(query_set.order_by(Card.id).limit(max(1, min(limit, 100))))]


def worker_token(request):
    authorization = request.headers.get("authorization", "")
    return authorization[7:] if authorization.lower().startswith("bearer ") else request.cookies.get("worker_session", "")
