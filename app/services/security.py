from __future__ import annotations

import base64
from datetime import UTC, datetime, timedelta
import hashlib
import hmac
from functools import lru_cache
import secrets
import time

from app.services.secret_cipher import SecretCipher, encryption_key
from fastapi import Depends, HTTPException, Request
import jwt
from sqlalchemy import case, select
from sqlalchemy.orm import Session

from app.config import PROJECT_ROOT, settings
from app.database.session import get_db
from app.models.saas import LoginSession, Membership, RateBucket, User, Workspace


def fail(status: int, message: str):
    raise HTTPException(status, detail=message)


@lru_cache
def signing_key() -> str:
    configured = settings.jwt_secret.get_secret_value()
    if configured:
        if len(configured) < 32:
            raise RuntimeError("JWT_SECRET must contain at least 32 characters")
        return configured
    if settings.environment != "local":
        raise RuntimeError("JWT_SECRET is required outside local mode")
    path = PROJECT_ROOT / ".runtime" / "jwt.secret"
    path.parent.mkdir(exist_ok=True)
    try:
        with path.open("x", encoding="utf-8") as stream:
            stream.write(secrets.token_urlsafe(64))
        path.chmod(0o600)
    except FileExistsError:
        pass
    return path.read_text(encoding="utf-8").strip()


def digest(value: str) -> str:
    return hmac.new(signing_key().encode(), value.encode(), hashlib.sha256).hexdigest()


def cipher() -> SecretCipher:
    legacy_key = base64.urlsafe_b64encode(hashlib.sha256(signing_key().encode()).digest())
    return SecretCipher(encryption_key(), legacy_key)


def rate_limit(db: Session, key: str, limit: int, seconds: int):
    # Atomic fixed-window counters work across workers on PostgreSQL and SQLite.
    from sqlalchemy.dialects.postgresql import insert as pg_insert
    from sqlalchemy.dialects.sqlite import insert as sqlite_insert
    window = int(time.time()) // seconds
    identifier = digest(f"{key}:{window}")
    insert = sqlite_insert if db.bind.dialect.name == "sqlite" else pg_insert
    statement = insert(RateBucket).values(id=identifier, count=1, reset_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(seconds=seconds))
    statement = statement.on_conflict_do_update(index_elements=[RateBucket.id], set_={"count": RateBucket.count + 1}).returning(RateBucket.count)
    count = db.execute(statement).scalar_one()
    db.commit()
    if count > limit:
        fail(429, "Забагато запитів. Спробуйте пізніше")


def issue_session(db: Session, user: User, response) -> str:
    if not user.is_active:
        fail(401, "Обліковий запис недоступний")
    expiry = min(datetime.now(UTC).replace(tzinfo=None) + timedelta(hours=12), user.expires_at) if user.expires_at else datetime.now(UTC).replace(tzinfo=None) + timedelta(hours=12)
    session_id = secrets.token_hex(32)
    db.add(LoginSession(id=session_id, user_id=user.id, expires_at=expiry))
    db.commit()
    token = jwt.encode({"sub": user.id, "sid": session_id, "exp": expiry, "iat": datetime.now(UTC).replace(tzinfo=None), "iss": "sku-prim", "aud": "sku-prim-api"}, signing_key(), algorithm="HS256")
    response.set_cookie("pim_session", token, httponly=True, secure=settings.cookie_secure, samesite="lax", max_age=max(1, int((expiry - datetime.now(UTC).replace(tzinfo=None)).total_seconds())), path="/")
    response.headers["Cache-Control"] = "no-store"
    return token


def current_user(request: Request, db: Session = Depends(get_db)) -> User:
    authorization = request.headers.get("authorization", "")
    token = authorization[7:] if authorization.lower().startswith("bearer ") else request.cookies.get("pim_session")
    if not token:
        fail(401, "Увійдіть до облікового запису")
    if "." not in token and len(token) <= 200:
        from app.models.worker_portal import WorkerSession
        if db.get(WorkerSession, digest(token)) is not None:
            from app.services.worker_portal import verify_worker_session
            user, workspace, role = verify_worker_session(db, token)
            allowed = (f"/api/v1/workspaces/{workspace.id}/products", f"/api/v1/workspaces/{workspace.id}/orders", "/api/v1/products")
            if request.method not in {"GET", "HEAD"} or not any(request.url.path == p or request.url.path.startswith(p + "/") for p in allowed):
                fail(403, "Складський токен не надає доступу до цієї операції")
            request.state.worker_only = True
            request.state.worker_workspace_id = workspace.id
            request.state.restrict_financial = True
            request.state.access_token = token
            return user
    try:
        payload = jwt.decode(token, signing_key(), algorithms=["HS256"], issuer="sku-prim", audience="sku-prim-api", options={"require": ["sub", "sid", "exp", "iat"]})
    except jwt.InvalidTokenError:
        fail(401, "Сесія завершена. Увійдіть знову")
    if not isinstance(payload["sid"], str) or not isinstance(payload["sub"], str):
        fail(401, "Сесія завершена. Увійдіть знову")
    session = db.get(LoginSession, payload["sid"])
    user = db.get(User, payload["sub"])
    now = datetime.now(UTC).replace(tzinfo=None)
    if not session or session.revoked or session.expires_at <= now or session.user_id != payload["sub"] or not user or not user.is_active or (user.expires_at and user.expires_at <= now):
        fail(401, "Сесія завершена. Увійдіть знову")
    request.state.session_id = session.id
    request.state.authenticated_at = payload["iat"]
    request.state.access_token = token
    if payload.get("scope") == "worker_only":
        request.state.worker_only = True
        request.state.worker_workspace_id = payload.get("workspace_id") or user.workspace_id
    from app.services.product_lifecycle import audit_context
    audit_context(db, user, source="api")
    return user


# Public dependency name for new integrations; existing routers keep their alias.
get_current_user = current_user


def workspace_access(workspace_id: str, request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)) -> Workspace:
    workspace = db.get(Workspace, workspace_id)
    member = db.scalar(select(Membership).where(Membership.workspace_id == workspace_id, Membership.user_id == user.id))
    if not workspace or not member:
        fail(404, "Робочий простір не знайдено")
    from app.services.plans import normalize_role
    worker_only = getattr(request.state, "worker_only", False)
    if worker_only and getattr(request.state, "worker_workspace_id", None) != workspace.id:
        fail(403, "Складська сесія належить іншому простору")
    if worker_only or normalize_role(member.role) == "packer":
        request.state.restrict_financial = True
        parts = request.url.path.strip("/").split("/")
        if any(part in {"billing", "team", "addons", "subscription"} for part in parts):
            fail(403, "Складський доступ не дозволяє керування оплатою та командою")
        if request.method not in {"GET", "HEAD", "OPTIONS"} and (worker_only or "products" in parts):
            fail(403, "Пакувальник не може змінювати каталог товарів")
    request.state.security_workspace_id, request.state.security_user_id, request.state.security_bind = workspace.id, user.id, db.get_bind()
    from app.services.lockdown import admit
    admit(db, workspace, user, request)
    if settings.billing_enabled and not user.is_guest:
        from app.services.billing import has_paid_access, reconcile
        from app.services.saas_core import lock_workspace
        lock_workspace(db, workspace)
        reconcile(db, workspace)
        db.commit()
        # Billing and data reads remain available when a subscription expires.
        suffix = request.url.path.split(workspace_id, 1)[-1]
        billing_management = suffix.startswith(("/billing", "/addons", "/security")) or request.url.path.startswith(("/api/v1/billing/", "/api/v1/addons/"))
        if request.method not in {"GET", "HEAD", "OPTIONS"} and not billing_management and not has_paid_access(db, workspace.id):
            fail(402, "Оплачений період завершено. Дані збережені; Boss може поновити тариф у розділі підписки")
    return workspace


def ready_workspace(workspace: Workspace = Depends(workspace_access), user: User = Depends(current_user), db: Session = Depends(get_db)) -> Workspace:
    if not user.onboarded:
        from app.services.rbac import role_for
        if role_for(db, workspace, user) not in {"packer", "worker", "viewer"}:
            fail(403, "Спочатку ознайомтеся з бібліотекою знань")
    return workspace


def require_owner(db: Session, workspace: Workspace, user: User):
    from app.services.rbac import role_for
    if workspace.owner_id != user.id or role_for(db, workspace, user) != "owner":
        fail(403, "Потрібні права власника")


def require_account(user: User):
    if user.is_guest:
        fail(403, "Ця дія доступна після реєстрації. Пробний простір ізольований від зовнішніх сервісів")
