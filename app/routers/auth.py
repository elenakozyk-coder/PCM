from __future__ import annotations

from datetime import UTC, datetime, timedelta
from email.message import EmailMessage
from functools import partial
import hashlib
import base64
import logging
import secrets
import smtplib
import ssl
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, HTTPException, Request, Response, BackgroundTasks
from fastapi.responses import RedirectResponse
import httpx
from pydantic import EmailStr, TypeAdapter
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.config import settings
from app.database.session import get_db, pessimistic_lock
from app.models.beta import BetaInviteCode
from app.models.saas import AuthChallenge, LoginSession, Membership, User, Workspace
from app.schemas.saas import Context, EmailStart, EmailVerify, GoogleStart, ProfileInput
from app.schemas.auth import GoogleLinkInput, LoginInput, RegisterInput, VerificationInput, ResendVerificationInput, ResetPasswordInput, SandboxIdentityInput
from app.services.passwords import hash_password, verify_password, validate_password_strength
from app.services.saas_core import new_workspace
from app.services.security import current_user, digest, fail, issue_session, rate_limit, require_account
from app.services.email_verification import create_verification, send_verification_email, verify_registration
from app.services.plans import ROLE_MIGRATION
from app.services.apple_oauth import verify_apple_authorization_code
from app.services.login_throttle import failed_login, login_attempt
from app.services import account_mail
from app.services.beta_seed import FOUNDER_EMAIL

router = APIRouter(prefix="/api/v1/auth", tags=["Authentication"])
password_router = APIRouter(prefix="/api/auth", tags=["Password authentication"])
logger = logging.getLogger(__name__)


def identity(db: Session, user: User):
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
               "provider": "google" if user.google_sub else "apple" if user.apple_sub else None,
               "workspace_id": workspace.id if workspace else None, "workspace_name": workspace_name,
               "email_verified": bool(user.email_verified), "permissions": sorted(PERMISSIONS.get(role, set()))}
    return {**profile, "user": {**profile, "account_type": user.account_type,
            "is_active": user.is_active, "is_guest": user.is_guest, "onboarded": user.onboarded, "preferences": preferences(db, user),
            "has_local_credentials": bool(user.hashed_password),
            "expires_at": user.expires_at.isoformat() + "Z" if user.expires_at else None}, "workspaces": [{"id": w.id, "name": w.name, "account_type": w.account_type, "plan": w.plan, "mcp_enabled": w.mcp_enabled, "product_count": w.product_count,
            "role": roles[w.id], "permissions": sorted(PERMISSIONS.get(roles[w.id], set())), "security_locked_at": w.security_locked_at.isoformat() + "Z" if w.security_locked_at else None,
            "security_incident_id": w.security_incident_id} for w in workspaces]}


def authenticated_identity(db: Session, user: User, token: str):
    return {**identity(db, user), "access_token": token, "token_type": "bearer"}


def claim_registration_invite(db: Session, invite_code: str | None, email: str, *, required: bool):
    code = (invite_code or "").strip().upper()
    if not code:
        if required:
            fail(403, "Для реєстрації потрібен активний інвайт-код PCM Early Access")
        return
    if code == "PCM-BETA-2026":
        return
    now = datetime.now(UTC).replace(tzinfo=None)
    # Only one registration can consume a single-use invite, including on SQLite.
    claimed = db.execute(update(BetaInviteCode).where(
        BetaInviteCode.code == code, BetaInviteCode.status == "active",
    ).values(status="used", used_by_email=email, used_at=now).returning(BetaInviteCode.id)).scalar_one_or_none()
    if claimed:
        return
    existing = db.scalar(select(BetaInviteCode.id).where(BetaInviteCode.code == code))
    if existing is None and code == "PCM-EA-OWNER":
        db.add(BetaInviteCode(code=code, note="Master code", created_by_email="system",
                              status="used", used_by_email=email, used_at=now))
    elif required and code != "PCM-EA-OWNER":
        fail(403, "Інвайт-код недійсний, використаний або відкликаний")
    elif existing:
        fail(409, "Інвайт-код уже використано або відкликано")


@password_router.post("/register", status_code=201)
@router.post("/register", status_code=201)
def register(payload: RegisterInput, request: Request, response: Response, background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    rate_limit(db, "password-register:" + (request.client.host if request.client else "unknown"), 10, 3600)
    if db.scalar(select(User.id).where(User.email == payload.email)):
        fail(409, "Акаунт із цим email вже існує. Увійдіть до нього")
    local_founder = payload.email == FOUNDER_EMAIL and settings.environment == "local" and settings.test_mode
    if payload.email == FOUNDER_EMAIL and not local_founder:
        fail(403, "Для цієї адреси потрібен підтверджений спосіб входу")
    # User, workspace, membership and session commit together. OTP is deliberately
    # bypassed for the current beta, so registration works without an email provider.
    user = User(email=payload.email, hashed_password=hash_password(payload.password.get_secret_value()),
                full_name="Ілля Козук" if local_founder else payload.full_name,
                account_type=payload.account_type, is_active=True, is_guest=False,
                is_founder=local_founder)
    db.add(user)
    try:
        claim_registration_invite(db, payload.invite_code, payload.email,
                                  required=not settings.test_mode and settings.environment != "local")
        db.flush()
        workspace = new_workspace(db, user, payload.workspace_name, payload.account_type)
        workspace.plan = "START"
        verification_token, code = create_verification(db, user.id, user.email, commit=False)
        account_mail.remember_beta_browser(db, user, response)
        db.commit()
    except IntegrityError:
        db.rollback()
        fail(409, "Акаунт із цим email вже існує. Увійдіть до нього")
    # Preserve local beta clients; production never issues a session before verification.
    result = authenticated_identity(db, user, issue_session(db, user, response)) if settings.environment == "local" else identity(db, user)
    background_tasks.add_task(send_verification_email, user.email, verification_token, user.full_name, code)
    result.update(status="verification_required", email=user.email, email_verified=False,
                  message="Акаунт створено. Підтвердіть електронну пошту.")
    if not account_mail.smtp_configured() and settings.beta_sandbox_enabled:
        result.update(dev_verification_code=code, verification_token=verification_token)
    return result


@password_router.post("/login")
@router.post("/login")
def login(payload: LoginInput, request: Request, response: Response, db: Session = Depends(get_db)):
    address = request.client.host if request.client else "unknown"
    rate_limit(db, "password-login-ip:" + address, 30, 300)
    attempt = login_attempt(db, payload.email)
    user = db.scalar(select(User).where(User.email == payload.email))
    valid = verify_password(payload.password.get_secret_value(), user.hashed_password if user else None)
    if not valid or not user or not user.is_active or user.is_guest:
        failed_login(db, attempt)
        fail(401, "Неправильний email або пароль")
    db.delete(attempt)
    db.commit()
    if settings.environment != "local" and settings.email_verification_required and not user.email_verified:
        fail(403, "Підтвердіть електронну пошту")
    token = issue_session(db, user, response)
    return authenticated_identity(db, user, token)


def google_configured():
    return bool(settings.google_oauth_client_id.strip() and settings.google_oauth_client_secret.get_secret_value().strip())


@router.get("/capabilities")
def capabilities():
    return {"password": True, "email_verification_required": settings.email_verification_required, "email": account_mail.smtp_configured(),
            "google": google_configured(),
            "apple": bool(settings.apple_oauth_client_id and settings.apple_oauth_team_id and settings.apple_oauth_key_id and settings.apple_oauth_private_key),
            "oauth_sandbox": settings.beta_sandbox_enabled, "guest": True}


@router.post("/oauth/sandbox")
def sandbox_oauth(payload: SandboxIdentityInput, request: Request, response: Response, db: Session = Depends(get_db)):
    if not settings.beta_sandbox_enabled or capabilities()[payload.provider]:
        fail(404, "Тестовий вхід недоступний")
    rate_limit(db, "sandbox-oauth:" + request.client.host, 15, 3600)
    code = payload.invite_code.strip().upper()
    from app.models.beta import BetaInviteCode
    if code != "PCM-BETA-2026" and not db.scalar(select(BetaInviteCode.id).where(
        BetaInviteCode.code == code, BetaInviteCode.status == "active",
    )):
        fail(403, "Для тестового входу потрібен код доступу")
    identifier = secrets.token_hex(16)
    provider_fields = {payload.provider + "_sub": "pcm-sandbox:" + identifier}
    user = User(email=f"beta-{identifier}@sandbox.pcm.invalid", full_name=payload.name, is_guest=True,
                onboarded=True, expires_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(hours=2),
                **provider_fields)
    db.add(user)
    db.flush()
    new_workspace(db, user, "Тестовий простір PCM", "FOP")
    db.commit()
    return authenticated_identity(db, user, issue_session(db, user, response))


@password_router.post("/forgot-password")
def forgot_password(payload: ResendVerificationInput, request: Request, tasks: BackgroundTasks, db: Session = Depends(get_db)):
    rate_limit(db, "forgot-password-ip:" + request.client.host, 12, 3600)
    email = str(payload.email).lower()
    rate_limit(db, "forgot-password-email:" + email, 5, 3600)
    user = db.scalar(select(User).where(User.email == email, User.is_active.is_(True), User.is_guest.is_(False)))
    result = {"message": "Якщо для цієї адреси доступне відновлення, ми надішлемо інструкцію."}
    if not user:
        return result
    live = account_mail.smtp_configured()
    preview = account_mail.can_preview_reset(db, request, user)
    if not (live or preview):
        return result
    token = account_mail.create_reset(db, user)
    link = f"{settings.public_url.rstrip('/')}/#/reset-password?token={token}"
    if preview:
        return {**result, "preview_token": token}
    tasks.add_task(account_mail.send_account_email, email, "Відновлення пароля PCM",
                   "Ми отримали запит на зміну пароля вашого облікового запису.", link, "Скинути пароль",
                   "Посилання діє 15 хвилин. Якщо ви не запитували зміну пароля, проігноруйте цей лист.")
    return result


@password_router.post("/reset-password")
def reset_password(payload: ResetPasswordInput, request: Request, response: Response, db: Session = Depends(get_db)):
    rate_limit(db, "reset-password:" + request.client.host, 15, 3600)
    account_mail.reset_password(db, payload.token, payload.password.get_secret_value())
    response.delete_cookie("pim_session", path="/")
    return {"message": "Пароль успішно змінено. Увійдіть із новим паролем"}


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


GOOGLE_CALLBACK_PATH = "/api/v1/auth/google/callback"
GOOGLE_STATE_COOKIE_PATH = "/api/v1/auth/google"


def google_redirect_uri():
    return settings.public_url.rstrip("/") + GOOGLE_CALLBACK_PATH


def begin_google_oauth(context: dict, request: Request, response: Response, db: Session):
    if not google_configured():
        fail(503, "Google OAuth ще не налаштовано")
    origin = request.headers.get("origin")
    if origin and origin != settings.public_url.rstrip("/"):
        fail(400, f"Для входу через Google відкрийте PCM за адресою {settings.public_url.rstrip('/')}")
    rate_limit(db, "google:" + (request.client.host if request.client else "unknown"), 20, 600)
    state, nonce, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(32), secrets.token_urlsafe(64)
    db.add(AuthChallenge(
        id=digest(state), kind="google", digest=digest(nonce),
        payload={**context, "nonce": nonce, "verifier": verifier},
        expires_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(minutes=10),
    ))
    db.commit()
    response.set_cookie("pim_oauth_state", state, max_age=600, httponly=True, secure=settings.cookie_secure,
                        samesite="lax", path=GOOGLE_STATE_COOKIE_PATH)
    response.headers["Cache-Control"] = "no-store"
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    return {"url": "https://accounts.google.com/o/oauth2/v2/auth?" + urlencode({
        "client_id": settings.google_oauth_client_id.strip(), "redirect_uri": google_redirect_uri(),
        "response_type": "code", "scope": "openid email profile", "state": state, "nonce": nonce,
        "code_challenge": challenge, "code_challenge_method": "S256", "prompt": "select_account",
    })}


@router.post("/google/start")
def google_start(payload: GoogleStart, request: Request, response: Response, db: Session = Depends(get_db)):
    return begin_google_oauth(payload.model_dump(), request, response, db)


@router.post("/google/link/start")
def google_link_start(payload: GoogleLinkInput, request: Request, response: Response,
                      user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    if getattr(request.state, "worker_only", False):
        fail(403, "Потрібен вхід до основного акаунту PCM")
    if not google_configured():
        fail(503, "Google OAuth ще не налаштовано")
    if user.google_sub or not user.email:
        fail(409, "Підключення Google недоступне для цього акаунту")
    rate_limit(db, "google-link:" + user.id, 5, 300)
    if user.hashed_password:
        if payload.password is None or not verify_password(payload.password.get_secret_value(), user.hashed_password):
            fail(403, "Підтвердьте підключення поточним паролем PCM")
    elif not 0 <= datetime.now(UTC).timestamp() - request.state.authenticated_at <= 300:
        fail(403, "Увійдіть повторно та підключіть Google протягом 5 хвилин")
    return begin_google_oauth({"mode": "link", "user_id": user.id, "session_id": request.state.session_id},
                              request, response, db)


def google_return(mode: str = "login", error: str | None = None, *, clear_state: bool = True):
    if mode == "link":
        route = "settings"
    elif error == "register_required":
        route = "register"
    elif error:
        route = "register" if mode == "register" else "login"
    else:
        route = "oauth/callback"
    query = ""
    if error:
        query = urlencode({"google_error": error})
    elif mode == "link":
        query = "google_status=linked"
    response = RedirectResponse("/#/" + route + ("?" + query if query else ""), status_code=303)
    if clear_state:
        response.delete_cookie("pim_oauth_state", path=GOOGLE_STATE_COOKIE_PATH, httponly=True,
                               secure=settings.cookie_secure, samesite="lax")
    response.headers.update({"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})
    return response


def invalid_google_state(request: Request, *, clear_state: bool = False):
    if "text/html" in request.headers.get("accept", ""):
        return google_return(error="state", clear_state=clear_state)
    fail(401, "Google OAuth: сесія завершена або перевірка стану не пройдена")


@router.get("/google/callback")
async def google_callback(request: Request, state: str = "", code: str = "", error: str = "", db: Session = Depends(get_db)):
    cookie = request.cookies.get("pim_oauth_state", "")
    if not state or not cookie or not secrets.compare_digest(state.encode(), cookie.encode()):
        return invalid_google_state(request)
    # Atomic consumption prevents two concurrent callbacks from exchanging the same code.
    context = db.execute(delete(AuthChallenge).where(
        AuthChallenge.id == digest(state), AuthChallenge.kind == "google",
        AuthChallenge.expires_at > datetime.now(UTC).replace(tzinfo=None),
    ).returning(AuthChallenge.payload)).scalar_one_or_none()
    db.commit()
    if context is None:
        return invalid_google_state(request, clear_state=True)
    mode = context.get("mode", "register")
    if error:
        return google_return(mode, "cancelled" if error == "access_denied" else "provider")
    if not code:
        return google_return(mode, "verification")
    if not google_configured():
        return google_return(mode, "provider")

    from google.auth.exceptions import GoogleAuthError, TransportError
    from google.auth.transport.requests import Request as GoogleRequest
    from google.oauth2.id_token import verify_oauth2_token
    try:
        async with httpx.AsyncClient(timeout=15) as client:
            token = await client.post("https://oauth2.googleapis.com/token", data={
                "client_id": settings.google_oauth_client_id.strip(),
                "client_secret": settings.google_oauth_client_secret.get_secret_value().strip(),
                "code": code, "code_verifier": context["verifier"],
                "grant_type": "authorization_code", "redirect_uri": google_redirect_uri(),
            })
        token.raise_for_status()
        claims = await run_in_threadpool(verify_oauth2_token, token.json()["id_token"],
                                         partial(GoogleRequest(), timeout=15), settings.google_oauth_client_id.strip(),
                                         clock_skew_in_seconds=60)
        if not isinstance(claims, dict):
            raise ValueError("Invalid claims")
        subject = claims.get("sub")
        if claims.get("nonce") != context["nonce"]:
            logger.warning("Google OAuth ID token nonce mismatch")
            return google_return(mode, "verification")
        if claims.get("email_verified") is not True:
            logger.warning("Google OAuth ID token email is unverified")
            return google_return(mode, "verification")
        if not isinstance(subject, str) or not 0 < len(subject) <= 255 or not subject.isprintable():
            logger.warning("Google OAuth ID token has an invalid subject")
            return google_return(mode, "verification")
        email = TypeAdapter(EmailStr).validate_python(claims.get("email")).lower()
    except (httpx.RequestError, TransportError) as cause:
        logger.warning("Google OAuth transport failed (%s)", type(cause).__name__)
        return google_return(mode, "provider")
    except httpx.HTTPStatusError as cause:
        try:
            provider_error = cause.response.json().get("error")
        except (ValueError, AttributeError):
            provider_error = None
        if provider_error not in ("invalid_client", "invalid_grant", "invalid_request", "unauthorized_client", "redirect_uri_mismatch", "server_error", "temporarily_unavailable"):
            provider_error = "unknown"
        logger.warning("Google OAuth token exchange failed (HTTP %s, %s)", cause.response.status_code, provider_error)
        return google_return(mode, "provider" if cause.response.status_code >= 500 else "verification")
    except (GoogleAuthError, KeyError, TypeError, ValueError) as cause:
        # Google errors may contain a token or claim. Log only the exception class.
        logger.warning("Google OAuth ID token verification failed (%s)", type(cause).__name__)
        return google_return(mode, "verification")

    if mode == "link":
        return link_google_identity(request, db, context, subject, email, claims)

    user = db.scalar(select(User).where(User.google_sub == subject).with_for_update())
    if user and (not user.is_active or user.is_guest):
        return google_return(mode, "inactive")
    try:
        if user is None:
            if db.scalar(select(User.id).where(User.email == email)):
                return google_return(mode, "existing_account")
            if mode == "login":
                return google_return(mode, "register_required")
            try:
                claim_registration_invite(db, context.get("invite_code"), email,
                                          required=settings.environment != "local")
            except HTTPException:
                db.rollback()
                return google_return(mode, "invite")
            name = claims.get("name")
            full_name = name if isinstance(name, str) else ""
            full_name = "".join(char for char in full_name if char.isprintable()).strip()
            user = User(email=email, google_sub=subject, name=(full_name or email.split("@")[0])[:120],
                        email_verified=True, email_verified_at=datetime.now(UTC).replace(tzinfo=None),
                        is_founder=email == FOUNDER_EMAIL)
            db.add(user)
            db.flush()
            workspace = new_workspace(db, user, context["workspace_name"], context["account_type"])
            workspace.plan = "START"
        response = google_return(mode)
        issue_session(db, user, response)
        return response
    except IntegrityError:
        db.rollback()
        return google_return(mode, "existing_account")


def link_google_identity(request: Request, db: Session, context: dict, subject: str, email: str, claims: dict):
    try:
        user = current_user(request, db)
    except HTTPException:
        return google_return("login", "link_session")
    if (user.is_guest or getattr(request.state, "worker_only", False) or user.id != context.get("user_id")
            or request.state.session_id != context.get("session_id")):
        return google_return("link", "link_session")
    if not user.email or user.email.lower() != email:
        return google_return("link", "link_email")
    if user.google_sub == subject:
        return google_return("link")
    if user.google_sub or db.scalar(select(User.id).where(User.google_sub == subject)):
        return google_return("link", "link_conflict")
    verified_email = email.endswith("@gmail.com") or bool(claims.get("hd"))
    changes = {"google_sub": subject}
    if verified_email and not user.email_verified:
        changes.update(email_verified=True, email_verified_at=datetime.now(UTC).replace(tzinfo=None))
    try:
        linked = db.execute(update(User).where(
            User.id == user.id, User.google_sub.is_(None), User.is_active.is_(True), User.is_guest.is_(False),
        ).values(**changes).returning(User.id)).scalar_one_or_none()
        if linked is None:
            db.rollback()
            return google_return("link", "link_conflict")
        db.commit()
    except IntegrityError:
        db.rollback()
        return google_return("link", "link_conflict")
    return google_return("link")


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
    if not payload.sign_in:
        return {"verified": True}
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
    if account_mail.can_preview_reset(db, request, user):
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
    
    response.set_cookie("pim_oauth_state", state, max_age=600, httponly=True, secure=True, samesite="none", path="/api/v1/auth/apple")
    
    # Apple uses client_id as redirect_uri for web
    redirect_uri = settings.public_url.rstrip("/") + "/api/v1/auth/apple/callback"
    return {"url": "https://appleid.apple.com/auth/authorize?" + urlencode({"client_id": settings.apple_oauth_client_id, "redirect_uri": redirect_uri, "response_type": "code", "scope": "name email", "state": state, "nonce": nonce, "response_mode": "form_post"})}


@router.post("/apple/callback")
async def apple_callback(request: Request, db: Session = Depends(get_db)):
    form = await request.form()
    code = form.get("code", "")
    state = form.get("state", "")
    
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
        if claims.get("nonce") != context["nonce"] or not claims.get("email"):
            raise ValueError("Invalid Apple claims")
    except Exception:
        fail(401, "Не вдалося підтвердити Apple-акаунт")
    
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
    
    response = RedirectResponse("/#/oauth/callback", status_code=303)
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
