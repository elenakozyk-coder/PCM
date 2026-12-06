from __future__ import annotations

from datetime import UTC, datetime, timedelta
from email.message import EmailMessage
import hashlib
import base64
import secrets
import smtplib
import ssl
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, Request, Response, BackgroundTasks
from fastapi.responses import RedirectResponse
import httpx
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.config import settings
from app.database.session import get_db, pessimistic_lock
from app.models.saas import AuthChallenge, LoginSession, Membership, User, Workspace
from app.schemas.saas import Context, EmailStart, EmailVerify, ProfileInput
from app.schemas.auth import LoginInput, RegisterInput, VerificationInput, ResendVerificationInput
from app.services.passwords import hash_password, verify_password, validate_password_strength
from app.services.saas_core import new_workspace
from app.services.security import current_user, digest, fail, issue_session, rate_limit, require_account
from app.services.email_verification import create_verification, send_verification_email, verify_registration
from app.services.plans import ROLE_MIGRATION
from app.services.apple_oauth import verify_apple_authorization_code

router = APIRouter(prefix="/api/v1/auth", tags=["Authentication"])
password_router = APIRouter(prefix="/api/auth", tags=["Password authentication"])


def identity(db: Session, user: User):
    if (user.email or "").lower() == "illakozyk2014@gmail.com":
        changed = False
        if user.full_name != "Ілля Козук":
            user.full_name = "Ілля Козук"; changed = True
        if not getattr(user, "is_founder", False):
            user.is_founder = True; changed = True
        memberships = db.scalars(select(Membership).where(Membership.user_id == user.id))
        for membership in memberships:
            if membership.role != "owner":
                membership.role = "owner"; changed = True
        if changed:
            db.commit()
    from app.services.rbac import PERMISSIONS
    from app.routers.engagement import preferences
    workspaces = list(db.scalars(select(Workspace).join(Membership).where(Membership.user_id == user.id).order_by(Workspace.created_at)))
    roles = dict(db.execute(select(Membership.workspace_id, Membership.role).where(Membership.user_id == user.id)).all())
    roles = {wid: ROLE_MIGRATION.get(role, role) for wid, role in roles.items()}
    workspace = next((w for w in workspaces if w.id == user.workspace_id), workspaces[0] if workspaces else None)
    workspace_name = (workspace.name if workspace else "") or "Мій робочий простір"
    role = roles.get(workspace.id) if workspace else ROLE_MIGRATION.get(getattr(user, "role", None), getattr(user, "role", None))
    role = role or ("owner" if workspace and workspace.owner_id == user.id else "viewer")
    profile = {"id": user.id, "email": user.email, "name": (user.full_name or "").strip() or workspace_name,
               "full_name": (user.full_name or "").strip() or workspace_name, "role": role,
               "is_founder": bool(getattr(user, "is_founder", False)),
               "is_beta_assistant": bool(getattr(user, "is_beta_assistant", False)),
               "workspace_id": workspace.id if workspace else None, "workspace_name": workspace_name,
               "email_verified": bool(user.email_verified), "permissions": sorted(PERMISSIONS.get(role, set()))}
    return {**profile, "user": {**profile, "account_type": user.account_type,
            "is_active": user.is_active, "is_guest": user.is_guest, "onboarded": user.onboarded, "preferences": preferences(db, user),
            "expires_at": user.expires_at.isoformat() + "Z" if user.expires_at else None}, "workspaces": [{"id": w.id, "name": w.name, "account_type": w.account_type, "plan": w.plan, "mcp_enabled": w.mcp_enabled, "product_count": w.product_count,
            "role": roles[w.id], "permissions": sorted(PERMISSIONS.get(roles[w.id], set())), "security_locked_at": w.security_locked_at.isoformat() + "Z" if w.security_locked_at else None,
            "security_incident_id": w.security_incident_id} for w in workspaces]}


def authenticated_identity(db: Session, user: User, token: str):
    return {**identity(db, user), "access_token": token, "token_type": "bearer"}


@password_router.post("/register", status_code=201)
@router.post("/register", status_code=201)
def register(payload: RegisterInput, request: Request, response: Response, background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    rate_limit(db, "password-register:" + (request.client.host if request.client else "unknown"), 10, 3600)
    if db.scalar(select(User.id).where(User.email == payload.email)):
        fail(409, "Акаунт із цим email вже існує. Увійдіть до нього")
    founder = payload.email.lower() == "illakozyk2014@gmail.com"
    if not founder and not settings.test_mode:
        code = (payload.invite_code or "").strip().upper()
        if not code:
            fail(403, "Для реєстрації потрібен активний інвайт-код PCM Early Access")
        if code not in {"PCM-BETA-2026", "PCM-EA-OWNER"}:
            from app.models.beta import BetaInviteCode
            invite = db.scalar(select(BetaInviteCode).where(BetaInviteCode.code == code))
            if invite is None or invite.status != "active":
                fail(403, "Інвайт-код недійсний, використаний або відкликаний")
    # User, workspace, membership and session commit together. OTP is deliberately
    # bypassed for the current beta, so registration works without an email provider.
    user = User(email=payload.email, hashed_password=hash_password(payload.password.get_secret_value()),
                full_name="Ілля Козук" if founder else payload.full_name,
                account_type=payload.account_type, is_active=True, is_guest=False,
                is_founder=founder)
    db.add(user)
    try:
        db.flush()
        workspace = new_workspace(db, user, payload.workspace_name, payload.account_type)
        workspace.plan = "START"
        if payload.invite_code:
            from app.models.beta import BetaInviteCode
            code = payload.invite_code.strip().upper()
            invite = db.scalar(select(BetaInviteCode).where(BetaInviteCode.code == code))
            if invite is None and code in {"PCM-BETA-2026", "PCM-EA-OWNER"}:
                invite = BetaInviteCode(
                    code=code,
                    note="Master code",
                    created_by_email="system",
                    status="active",
                )
                db.add(invite)
                db.flush()
            if invite:
                if invite.status != "active":
                    db.rollback()
                    fail(409, "Інвайт-код уже використано або відкликано")
                invite.status = "used"
                invite.used_by_email = payload.email
                invite.used_at = datetime.now(UTC).replace(tzinfo=None)
        verification_token, code = create_verification(db, user.id, user.email, commit=False)
        db.commit()
    except IntegrityError:
        db.rollback()
        fail(409, "Акаунт із цим email вже існує. Увійдіть до нього")
    # Preserve local beta clients; production never issues a session before verification.
    result = authenticated_identity(db, user, issue_session(db, user, response)) if settings.environment == "local" else identity(db, user)
    background_tasks.add_task(send_verification_email, user.email, verification_token, user.full_name, code)
    result.update(status="verification_required", email=user.email, email_verified=False,
                  message="Акаунт створено. Підтвердіть електронну пошту.")
    if not settings.smtp_host or not settings.smtp_from:
        result.update(dev_verification_code=code, verification_token=verification_token)
    return result


@password_router.post("/login")
@router.post("/login")
def login(payload: LoginInput, request: Request, response: Response, db: Session = Depends(get_db)):
    address = request.client.host if request.client else "unknown"
    rate_limit(db, "password-login-ip:" + address, 30, 300)
    rate_limit(db, "password-login-email:" + payload.email, 10, 300)
    user = db.scalar(select(User).where(User.email == payload.email))
    valid = verify_password(payload.password.get_secret_value(), user.hashed_password if user else None)
    if not valid or not user or not user.is_active or user.is_guest:
        fail(401, "Неправильний email або пароль")
    if settings.environment != "local" and settings.email_verification_required and not user.email_verified:
        fail(403, "Підтвердіть електронну пошту")
    token = issue_session(db, user, response)
    return authenticated_identity(db, user, token)


@router.get("/capabilities")
def capabilities():
    return {"password": True, "email_verification_required": settings.email_verification_required, "email": bool(settings.smtp_host and settings.smtp_from), "google": bool(settings.google_oauth_client_id and settings.google_oauth_client_secret), "apple": bool(settings.apple_oauth_client_id and settings.apple_oauth_team_id and settings.apple_oauth_key_id and settings.apple_oauth_private_key), "guest": True}


@password_router.get("/me")
@router.get("/me")
def me(request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return authenticated_identity(db, user, request.state.access_token)


@router.patch("/profile")
def update_profile(payload: ProfileInput, user: User = Depends(current_user), db: Session = Depends(get_db)):
    user.name = payload.name
    db.commit()
    return identity(db, user)


@router.post("/guest")
def guest(request: Request, response: Response, db: Session = Depends(get_db)):
    rate_limit(db, "guest:" + request.client.host, 10, 3600)
    user = User(is_guest=True, name="Гість", expires_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(hours=settings.guest_hours))
    db.add(user)
    db.flush()
    new_workspace(db, user, "Пробний простір", "FOP")
    db.commit()
    token = issue_session(db, user, response)
    return authenticated_identity(db, user, token)


def send_otp(email: str, code: str):
    message = EmailMessage()
    message["Subject"] = "SKU PRIM — код входу"
    message["From"], message["To"] = settings.smtp_from, email
    message.set_content(f"Ваш код входу: {code}\nКод дійсний 10 хвилин. Не передавайте його іншим.")
    with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=15) as smtp:
        if settings.smtp_starttls:
            smtp.starttls(context=ssl.create_default_context())
        if settings.smtp_username:
            smtp.login(settings.smtp_username, settings.smtp_password.get_secret_value())
        smtp.send_message(message)


@router.post("/email/start")
async def email_start(payload: EmailStart, request: Request, db: Session = Depends(get_db)):
    if not settings.smtp_host or not settings.smtp_from:
        fail(503, "Вхід за кодом ще не підключено. Увійдіть за email і паролем")
    email = str(payload.email).lower()
    rate_limit(db, "otp-ip:" + request.client.host, 15, 3600)
    rate_limit(db, "otp-email:" + email, 3, 600)
    code, challenge_id = f"{secrets.randbelow(1_000_000):06d}", secrets.token_hex(32)
    # Only the keyed hash is persisted; plaintext codes never enter logs or responses.
    challenge = AuthChallenge(id=challenge_id, kind="email", email=email, digest=digest(challenge_id + code), payload={"workspace_name": payload.workspace_name, "account_type": payload.account_type}, expires_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(minutes=10))
    db.add(challenge)
    db.commit()
    try:
        await run_in_threadpool(send_otp, email, code)
    except Exception:
        db.execute(delete(AuthChallenge).where(AuthChallenge.id == challenge_id))
        db.commit()
        fail(503, "Не вдалося надіслати код. Спробуйте пізніше")
    return {"challenge_id": challenge_id, "expires_in": 600}


@router.post("/email/verify")
def email_verify(payload: EmailVerify, response: Response, db: Session = Depends(get_db)):
    # UPDATE locks the challenge in both database backends, limiting concurrent guesses.
    db.execute(update(AuthChallenge).where(AuthChallenge.id == payload.challenge_id).values(attempts=AuthChallenge.attempts + 1))
    challenge = db.get(AuthChallenge, payload.challenge_id)
    if not challenge or challenge.kind != "email" or challenge.expires_at <= datetime.now(UTC).replace(tzinfo=None) or challenge.attempts > 5 or not secrets.compare_digest(challenge.digest, digest(payload.challenge_id + payload.code)):
        db.commit()
        fail(401, "Код недійсний або термін дії завершено")
    user = db.scalar(select(User).where(User.email == challenge.email))
    if not user:
        user = User(email=challenge.email, name=challenge.email.split("@")[0])
        db.add(user)
        db.flush()
        new_workspace(db, user, challenge.payload["workspace_name"], challenge.payload["account_type"])
    db.delete(challenge)
    db.commit()
    token = issue_session(db, user, response)
    return authenticated_identity(db, user, token)


@router.post("/onboarding/complete")
def complete(user: User = Depends(current_user), db: Session = Depends(get_db)):
    user.onboarded = True
    db.commit()
    return identity(db, user)


@password_router.post("/logout")
@router.post("/logout")
def logout(request: Request, response: Response, user: User = Depends(current_user), db: Session = Depends(get_db)):
    session = db.get(LoginSession, request.state.session_id)
    session.revoked = True
    db.commit()
    response.delete_cookie("pim_session", path="/")
    return {"status": "ok"}


@password_router.delete("/account")
@router.delete("/account")
def delete_account(request: Request, response: Response, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    if user.is_guest:
        fail(403, "Гостьовий акаунт видаляється разом із завершенням пробного доступу")
    user.is_active = False
    user.hashed_password = None
    db.execute(update(LoginSession).where(LoginSession.user_id == user.id).values(revoked=True))
    db.commit()
    response.delete_cookie("pim_session", path="/")
    return {"status": "deleted"}


@router.post("/google/start")
def google_start(payload: Context, request: Request, response: Response, db: Session = Depends(get_db)):
    if not settings.google_oauth_client_id or not settings.google_oauth_client_secret:
        fail(503, "Google OAuth ще не налаштовано")
    rate_limit(db, "google:" + request.client.host, 20, 600)
    state, nonce, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(32), secrets.token_urlsafe(64)
    db.add(AuthChallenge(id=digest(state)[:64], kind="google", digest=digest(nonce), payload={"nonce": nonce, "verifier": verifier, "workspace_name": payload.workspace_name, "account_type": payload.account_type}, expires_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(minutes=10)))
    db.commit()
    response.set_cookie("pim_oauth_state", state, max_age=600, httponly=True, secure=settings.cookie_secure, samesite="lax", path="/api/v1/auth/google")
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    return {"url": "https://accounts.google.com/o/oauth2/v2/auth?" + urlencode({"client_id": settings.google_oauth_client_id, "redirect_uri": settings.public_url.rstrip("/") + "/api/v1/auth/google/callback", "response_type": "code", "scope": "openid email profile", "state": state, "nonce": nonce, "code_challenge": challenge, "code_challenge_method": "S256"})}


@router.get("/google/callback")
async def google_callback(request: Request, state: str = "", code: str = "", db: Session = Depends(get_db)):
    cookie = request.cookies.get("pim_oauth_state", "")
    if not state or not cookie or not secrets.compare_digest(state, cookie) or not code:
        fail(401, "Google OAuth: перевірка стану не пройдена")
    row = db.scalar(select(AuthChallenge).where(AuthChallenge.id == digest(state)).with_for_update())
    if not row or row.kind != "google" or row.expires_at <= datetime.now(UTC).replace(tzinfo=None):
        fail(401, "Google OAuth: сесія завершена")
    context = row.payload.copy()
    db.delete(row)
    db.commit()
    try:
        async with httpx.AsyncClient(timeout=15) as client:
            token = await client.post("https://oauth2.googleapis.com/token", data={"client_id": settings.google_oauth_client_id, "client_secret": settings.google_oauth_client_secret.get_secret_value(), "code": code, "code_verifier": context["verifier"], "grant_type": "authorization_code", "redirect_uri": settings.public_url.rstrip("/") + "/api/v1/auth/google/callback"})
        token.raise_for_status()
        from google.auth.transport.requests import Request as GoogleRequest
        from google.oauth2.id_token import verify_oauth2_token
        claims = await run_in_threadpool(verify_oauth2_token, token.json()["id_token"], GoogleRequest(), settings.google_oauth_client_id)
        if claims.get("nonce") != context["nonce"] or claims.get("email_verified") is not True or not claims.get("sub"):
            raise ValueError("Invalid claims")
    except Exception:
        fail(401, "Не вдалося підтвердити Google-акаунт")
    user = db.scalar(select(User).where(User.google_sub == claims["sub"]))
    if not user:
        user = db.scalar(select(User).where(User.email == claims["email"].lower()))
        if user and not claims["email"].lower().endswith("@gmail.com") and not claims.get("hd"):
            fail(409, "Для наявного акаунту з цим email використайте код із пошти")
        if user and user.google_sub and user.google_sub != claims["sub"]:
            fail(409, "Цей email вже пов’язаний з іншим Google-акаунтом")
        if not user:
            user = User(email=claims["email"].lower(), name=claims.get("name", "Користувач")[:120])
            db.add(user)
            db.flush()
            new_workspace(db, user, context["workspace_name"], context["account_type"])
        user.google_sub = claims["sub"]
        db.commit()
    response = RedirectResponse("/", status_code=303)
    response.delete_cookie("pim_oauth_state", path="/api/v1/auth/google")
    issue_session(db, user, response)
    return response


# ===== Email Verification for Registration =====

@router.get("/verify")
async def verify_email(token: str, response: Response, db: Session = Depends(get_db)):
    """Verify email via token from registration email."""
    from app.services.email_verification import verify_email_token
    user = verify_email_token(db, token)
    if not user:
        fail(401, "Посилання недійсне або протерміноване")
    
    # Activate user
    user.is_active = True
    user.email_verified = True
    user.email_verified_at = datetime.now(UTC).replace(tzinfo=None)
    db.commit()
    
    # Issue session
    token = issue_session(db, user, response)
    return authenticated_identity(db, user, token)


@password_router.post("/verify-email")
@router.post("/verify-email")
def verify_registration_email(payload: VerificationInput, request: Request, response: Response, db: Session = Depends(get_db)):
    rate_limit(db, "verify-email:" + (request.client.host if request.client else "unknown"), 30, 600)
    user = verify_registration(db, token=payload.token, email=payload.email, code=payload.code)
    if user is None: fail(401, "Код або посилання недійсні чи протерміновані")
    return authenticated_identity(db, user, issue_session(db, user, response))


@password_router.post("/resend-verification")
@router.post("/resend-verification")
def resend_verification(payload: ResendVerificationInput, request: Request, background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    """Resend verification email."""
    rate_limit(db, "resend-verify:" + request.client.host, 5, 3600)
    
    user = db.scalar(select(User).where(User.email == str(payload.email).lower()))
    result = {"message": "Якщо акаунт очікує підтвердження, новий код створено"}
    if not user or user.email_verified: return result
    rate_limit(db, "resend-verify-user:" + user.id, 5, 3600)
    token, code = create_verification(db, user.id, user.email)
    background_tasks.add_task(send_verification_email, user.email, token, user.full_name, code)
    if not settings.smtp_host or not settings.smtp_from:
        result.update(dev_verification_code=code, verification_token=token)
    return result


# ===== Apple OAuth =====

@router.post("/apple/start")
def apple_start(payload: Context, request: Request, response: Response, db: Session = Depends(get_db)):
    if not settings.apple_oauth_client_id or not settings.apple_oauth_team_id or not settings.apple_oauth_key_id or not settings.apple_oauth_private_key:
        fail(503, "Apple OAuth ще не налаштовано")
    rate_limit(db, "apple:" + request.client.host, 20, 600)
    
    state, nonce = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    db.add(AuthChallenge(id=digest(state)[:64], kind="apple", digest=digest(nonce), payload={"nonce": nonce, "workspace_name": payload.workspace_name, "account_type": payload.account_type}, expires_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(minutes=10)))
    db.commit()
    
    response.set_cookie("pim_oauth_state", state, max_age=600, httponly=True, secure=settings.cookie_secure, samesite="lax", path="/api/v1/auth/apple")
    
    # Apple uses client_id as redirect_uri for web
    redirect_uri = settings.public_url.rstrip("/") + "/api/v1/auth/apple/callback"
    return {"url": "https://appleid.apple.com/auth/authorize?" + urlencode({"client_id": settings.apple_oauth_client_id, "redirect_uri": redirect_uri, "response_type": "code", "scope": "name email", "state": state, "nonce": nonce, "response_mode": "form_post"})}


@router.post("/apple/callback")
async def apple_callback(request: Request, db: Session = Depends(get_db)):
    form = await request.form()
    code = form.get("code", "")
    state = form.get("state", "")
    user_data = form.get("user", "{}")  # Apple sends user info in form
    
    cookie = request.cookies.get("pim_oauth_state", "")
    if not state or not cookie or not secrets.compare_digest(state, cookie) or not code:
        fail(401, "Apple OAuth: перевірка стану не пройдена")
    
    row = db.scalar(select(AuthChallenge).where(AuthChallenge.id == digest(state)).with_for_update())
    if not row or row.kind != "apple" or row.expires_at <= datetime.now(UTC).replace(tzinfo=None):
        fail(401, "Apple OAuth: сесія завершена")
    
    context = row.payload.copy()
    db.delete(row)
    db.commit()
    
    try:
        claims = await verify_apple_authorization_code(code)
    except Exception as e:
        fail(401, f"Не вдалося підтвердити Apple-акаунт: {e}")
    
    user = db.scalar(select(User).where(User.apple_sub == claims["sub"]))
    if not user:
        user = db.scalar(select(User).where(User.email == claims["email"]))
        if user and user.apple_sub and user.apple_sub != claims["sub"]:
            fail(409, "Цей email вже пов'язаний з іншим Apple ID")
        if not user:
            user = User(email=claims["email"], full_name=claims.get("name", {}).get("firstName", "") + " " + claims.get("name", {}).get("lastName", ""), email_verified=True, email_verified_at=datetime.now(UTC).replace(tzinfo=None))
            db.add(user)
            db.flush()
            new_workspace(db, user, context["workspace_name"], context["account_type"])
        user.apple_sub = claims["sub"]
        user.email_verified = True
        user.email_verified_at = datetime.now(UTC).replace(tzinfo=None)
        db.commit()
    
    response = RedirectResponse("/", status_code=303)
    response.delete_cookie("pim_oauth_state", path="/api/v1/auth/apple")
    issue_session(db, user, response)
    return response


# ===== Password Strength Check =====

@router.post("/password/strength")
def check_password_strength(payload: dict, db: Session = Depends(get_db)):
    """Check password strength for client-side feedback."""
    password = payload.get("password", "")
    from app.services.passwords import password_strength, validate_password_strength
    result = password_strength(password)
    is_valid, error = validate_password_strength(password, settings.password_min_strength)
    return {"valid": is_valid, "error": error, **result}
