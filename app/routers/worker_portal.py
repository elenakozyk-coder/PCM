"""Worker Portal API: separate endpoints for packer/viewer roles."""
from datetime import UTC, datetime
from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy.orm import Session
from sqlalchemy import select, or_

from app.database.session import get_db
from app.config import settings
from app.models.saas import User, Workspace, Membership
from app.models.worker_portal import WorkerSession, WorkerActionLog
from app.schemas.worker import WorkerLoginInput, WorkerOrderPack, WorkerTTNRequest, WorkerLabelsRequest
from app.services.worker_portal import (
    create_worker_session,
    verify_worker_session,
    revoke_worker_session,
    log_worker_action,
    generate_ttn,
    print_labels,
    get_worker_products,
    worker_token,
)
from app.services.security import digest, fail, rate_limit
from app.services.rbac import require_permission
from app.services.plans import normalize_role

router = APIRouter(prefix="/api/v1/worker", tags=["Worker Portal"])


# ===== Authentication =====

@router.post("/login")
def worker_login(
    payload: WorkerLoginInput,
    request: Request,
    response: Response,
    db: Session = Depends(get_db)
):
    """Worker login with email/password - returns worker session cookie."""
    rate_limit(db, f"worker-login:{request.client.host}", 20, 300)
    
    login = payload.login.strip().lower()
    query = select(Membership, User).join(User, User.id == Membership.user_id).where(
        or_(Membership.worker_login == login, User.email == login), Membership.role.in_(("packer", "worker", "viewer")))
    if payload.workspace_id: query = query.where(Membership.workspace_id == payload.workspace_id)
    candidates = list(db.execute(query.limit(2)))
    from app.services.passwords import verify_password
    if len(candidates) != 1:
        verify_password(payload.password.get_secret_value(), None)
        fail(401, "Неправильний логін, пароль або не вказано робочий простір")
    membership, user = candidates[0]
    hashed = membership.worker_password_hash or user.hashed_password
    if not verify_password(payload.password.get_secret_value(), hashed):
        fail(401, "Неправильний логін або пароль")
    if not user.is_active:
        fail(403, "Акаунт деактивовано")
    if normalize_role(membership.role) not in ("packer", "viewer"):
        fail(403, "У вас немає доступу до Worker Portal для цього простору")
    
    # Check worker portal is active for this membership
    if not (membership.worker_config or {}).get("portal_active"):
        fail(403, "Worker Portal не активований для вашої ролі. Зверніться до адміністратора")
    
    # Create worker session
    device_info = {
        "user_agent": request.headers.get("user-agent", ""),
        "ip": request.client.host if request.client else "unknown",
    }
    workspace = db.get(Workspace, membership.workspace_id)
    if not workspace or workspace.security_locked_at: fail(423, "Робочий простір тимчасово заблоковано")
    role = normalize_role(membership.role)
    token = create_worker_session(db, user, workspace, role, device_info)
    
    # Set cookie (HTTP only, secure in production)
    response.set_cookie(
        "worker_session",
        token,
        max_age=8 * 3600,  # 8 hours
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/api/v1/worker",
    )
    
    log_worker_action(db, workspace.id, user.id, role, "login", "session", digest(token))
    
    return {
        "worker_token": token, "scope": "worker_only",
        "user": {"id": user.id, "email": user.email, "name": user.full_name, "full_name": user.full_name,
                 "role": role, "workspace_id": workspace.id},
        "workspace_id": workspace.id,
        "role": role,
        "permissions": _get_role_permissions(role),
    }


@router.post("/logout")
def worker_logout(
    request: Request,
    response: Response,
    db: Session = Depends(get_db)
):
    """Logout worker session."""
    token = worker_token(request)
    if token:
        revoke_worker_session(db, token)
    response.delete_cookie("worker_session", path="/api/v1/worker")
    return {"status": "ok"}


@router.get("/me")
def worker_me(
    request: Request,
    db: Session = Depends(get_db)
):
    """Get current worker session info."""
    token = worker_token(request)
    if not token:
        fail(401, "Не авторизовано")
    
    user, workspace, role = verify_worker_session(db, token)
    
    return {
        "user": {"id": user.id, "email": user.email, "name": user.full_name},
        "workspace": {"id": workspace.id, "name": workspace.name},
        "role": role,
        "permissions": _get_role_permissions(role),
    }


# ===== Orders (Packer) =====

@router.get("/orders")
def worker_orders(
    request: Request,
    status: str = "",
    warehouse_id: str = "",
    limit: int = 50,
    offset: int = 0,
    db: Session = Depends(get_db)
):
    """List orders for packer (without prices/margins)."""
    token = worker_token(request)
    user, workspace, role = verify_worker_session(db, token)
    
    if role not in ("packer", "viewer"):
        fail(403, "Тільки для пакерів та переглядачів")
    
    log_worker_action(db, workspace.id, user.id, role, "orders_list", "order", "list", {"status": status, "warehouse_id": warehouse_id})
    
    # Placeholder - would query actual orders table
    return {"items": [], "total": 0, "limit": limit, "offset": offset}


@router.get("/orders/{order_id}")
def worker_order_detail(
    order_id: str,
    request: Request,
    db: Session = Depends(get_db)
):
    """Get order details for packer (basic info only)."""
    token = worker_token(request)
    user, workspace, role = verify_worker_session(db, token)
    
    log_worker_action(db, workspace.id, user.id, role, "order_view", "order", order_id)
    
    # Placeholder - would return order with items but NO prices/margins/supplier
    return {"id": order_id, "items": [], "status": "confirmed"}


@router.post("/orders/{order_id}/pack")
def worker_pack_order(
    order_id: str,
    request: Request,
    db: Session = Depends(get_db)
):
    """Mark order as packed."""
    token = worker_token(request)
    user, workspace, role = verify_worker_session(db, token)
    
    if role != "packer":
        fail(403, "Тільки пакери можуть пакувати замовлення")
    
    # Check membership allows this warehouse
    membership = db.scalar(select(Membership).where(
        Membership.workspace_id == workspace.id,
        Membership.user_id == user.id
    ))
    allowed_statuses = membership.worker_config.get("allowed_statuses", ["confirmed"])
    
    log_worker_action(db, workspace.id, user.id, role, "order_pack", "order", order_id)
    
    # Placeholder - would update order status
    return {"status": "packed", "order_id": order_id}


@router.post("/orders/{order_id}/ttn")
def worker_generate_ttn(
    order_id: str,
    payload: WorkerTTNRequest,
    request: Request,
    db: Session = Depends(get_db)
):
    """Generate TTN for carrier."""
    token = worker_token(request)
    user, workspace, role = verify_worker_session(db, token)
    
    if role != "packer":
        fail(403, "Тільки пакери можуть генерувати ТТН")
    
    membership = db.scalar(select(Membership).where(
        Membership.workspace_id == workspace.id,
        Membership.user_id == user.id
    ))
    if not membership.worker_config.get("can_print_ttn"):
        fail(403, "У вас немає права друкувати ТТН")
    
    log_worker_action(db, workspace.id, user.id, role, "ttn_generate", "order", order_id, {"carrier": payload.carrier})
    
    result = generate_ttn(db, order_id, payload.carrier, payload.warehouse_id or "")
    return result


@router.post("/orders/{order_id}/labels")
def worker_print_labels(
    order_id: str,
    payload: WorkerLabelsRequest,
    request: Request,
    db: Session = Depends(get_db)
):
    """Generate labels for thermal printer."""
    token = worker_token(request)
    user, workspace, role = verify_worker_session(db, token)
    
    if role != "packer":
        fail(403, "Тільки пакери можуть друкувати етикетки")
    
    membership = db.scalar(select(Membership).where(
        Membership.workspace_id == workspace.id,
        Membership.user_id == user.id
    ))
    if not membership.worker_config.get("can_print_labels"):
        fail(403, "У вас немає права друкувати етикетки")
    
    log_worker_action(db, workspace.id, user.id, role, "labels_print", "order", order_id, {"format": payload.format})
    
    result = print_labels(db, order_id, payload.format)
    return result


# ===== Products (Viewer/Packer - basic info) =====

@router.get("/products")
def worker_products(
    q: str = "",
    limit: int = 20,
    request: Request = None,
    db: Session = Depends(get_db)
):
    """Search products (basic info only: sku, title, image, barcode, dimensions)."""
    token = worker_token(request)
    user, workspace, role = verify_worker_session(db, token)
    
    log_worker_action(db, workspace.id, user.id, role, "products_search", "product", "search", {"query": q})
    
    results = get_worker_products(db, workspace.id, q, limit)
    return {"items": results or []}


@router.get("/products/{product_id}")
def worker_product_detail(
    product_id: str,
    request: Request,
    db: Session = Depends(get_db)
):
    """Get product basic info."""
    token = worker_token(request)
    user, workspace, role = verify_worker_session(db, token)
    
    log_worker_action(db, workspace.id, user.id, role, "product_view", "product", product_id)
    
    # Placeholder - would return basic product info
    return {"id": product_id, "sku": "", "title": "", "image_url": "", "barcode": ""}


# ===== Warehouse/Scanner =====

@router.post("/warehouse/scan")
def worker_scan_barcode(
    payload: dict,  # {"barcode": "..."}
    request: Request,
    db: Session = Depends(get_db)
):
    """Scan barcode to find product/order."""
    token = worker_token(request)
    user, workspace, role = verify_worker_session(db, token)
    
    barcode = payload.get("barcode", "")
    log_worker_action(db, workspace.id, user.id, role, "barcode_scan", "scan", barcode)
    
    # Placeholder - would lookup product/order by barcode
    return {"found": False, "type": "none", "data": None}


@router.get("/warehouse/stock")
def worker_warehouse_stock(
    request: Request,
    db: Session = Depends(get_db)
):
    """Get stock levels for packer's warehouse."""
    token = worker_token(request)
    user, workspace, role = verify_worker_session(db, token)
    
    # Placeholder
    return {"items": []}


# ===== Audit (Admin) =====

@router.get("/actions")
def worker_action_log(
    request: Request,
    user_id: str = "",
    action: str = "",
    limit: int = 100,
    offset: int = 0,
    db: Session = Depends(get_db)
):
    """Get worker action audit log (admin only)."""
    token = worker_token(request)
    user, workspace, role = verify_worker_session(db, token)
    
    # Only admin/owner can view audit
    membership = db.scalar(select(Membership).where(
        Membership.workspace_id == workspace.id,
        Membership.user_id == user.id
    ))
    if membership.role not in ("owner", "admin"):
        fail(403, "Тільки для адміністраторів")
    
    query = select(WorkerActionLog).where(WorkerActionLog.workspace_id == workspace.id)
    if user_id:
        query = query.where(WorkerActionLog.user_id == user_id)
    if action:
        query = query.where(WorkerActionLog.action == action)
    
    query = query.order_by(WorkerActionLog.created_at.desc()).limit(limit).offset(offset)
    actions = db.scalars(query).all()
    
    return {
        "items": [
            {
                "id": a.id,
                "user_id": a.user_id,
                "role": a.role,
                "action": a.action,
                "entity_type": a.entity_type,
                "entity_id": a.entity_id,
                "metadata": a.details,
                "created_at": a.created_at.isoformat() + "Z",
            }
            for a in actions
        ]
    }


def _get_role_permissions(role: str) -> dict:
    """Get permissions for worker role."""
    perms = {
        "packer": {
            "orders_read": True,
            "orders_pack": True,
            "ttn_print": True,
            "labels_print": True,
            "products_read_basic": True,
            "warehouse_stock": True,
        },
        "viewer": {
            "orders_read": True,
            "products_read_basic": True,
            "reports_read": True,
        },
    }
    return perms.get(role, {})
