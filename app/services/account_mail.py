from datetime import UTC, datetime, timedelta
from email.message import EmailMessage
from html import escape
import logging
import secrets
import smtplib
import ssl

from sqlalchemy import delete, update

from app.config import settings
from app.models.saas import AuthChallenge, LoginSession, User
from app.services.security import digest, fail
from app.services.passwords import hash_password

logger = logging.getLogger(__name__)
PREVIEW_COOKIE = "pcm_beta_mailbox"
RESET_MINUTES = 15


def smtp_configured():
    return bool(settings.smtp_host and settings.smtp_from)


def send_account_email(recipient, subject, introduction, link, action, footer):
    message = EmailMessage()
    message["From"], message["To"], message["Subject"] = settings.smtp_from, recipient, subject
    message.set_content(f"{introduction}\n\n{action}: {link}\n\n{footer}")
    message.add_alternative(
        f'<html lang="uk"><body style="font-family:Arial;color:#172b26;background:#f1f7f4;padding:24px">'
        f'<section style="max-width:560px;margin:auto;background:white;padding:24px;border-radius:16px">'
        f'<strong>PCM</strong><h1>{escape(subject)}</h1><p>{escape(introduction)}</p>'
        f'<a href="{escape(link, quote=True)}" style="background:#076650;color:white;padding:12px 18px;border-radius:8px;display:inline-block">{escape(action)}</a>'
        f"<p>{escape(footer)}</p></section></body></html>",
        subtype="html",
    )
    try:
        with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=15) as smtp:
            if settings.smtp_starttls:
                smtp.starttls(context=ssl.create_default_context())
            if settings.smtp_username:
                smtp.login(settings.smtp_username, settings.smtp_password.get_secret_value())
            smtp.send_message(message)
    except (OSError, smtplib.SMTPException):
        logger.warning("PCM account mail delivery failed")


def remember_beta_browser(db, user, response):
    if not settings.beta_sandbox_enabled or smtp_configured():
        return
    token = secrets.token_urlsafe(32)
    identifier = digest("beta-mail:" + token)
    db.add(AuthChallenge(
        id=identifier, digest=identifier, kind="beta_mailbox", email=user.email,
        payload={"user_id": user.id}, expires_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(days=1),
    ))
    response.set_cookie(PREVIEW_COOKIE, token, max_age=86400, httponly=True,
                        secure=settings.cookie_secure, samesite="strict", path="/api/auth")


def can_preview_reset(db, request, user):
    token = request.cookies.get(PREVIEW_COOKIE)
    if not token or not settings.beta_sandbox_enabled or smtp_configured():
        return False
    row = db.get(AuthChallenge, digest("beta-mail:" + token))
    return bool(row and row.kind == "beta_mailbox" and row.payload.get("user_id") == user.id
                and row.expires_at > datetime.now(UTC).replace(tzinfo=None))


def create_reset(db, user):
    from app.services.email_verification import create_password_reset_token
    db.execute(update(User).where(User.id == user.id).values(email_verified=User.email_verified))
    db.execute(delete(AuthChallenge).where(AuthChallenge.kind == "password_reset", AuthChallenge.email == user.email))
    return create_password_reset_token(db, user.id, user.email)


def reset_password(db, token, new_password):
    now = datetime.now(UTC).replace(tzinfo=None)
    challenge = db.execute(delete(AuthChallenge).where(
        AuthChallenge.id == digest("reset:" + token), AuthChallenge.kind == "password_reset",
        AuthChallenge.expires_at > now,
    ).returning(AuthChallenge.payload, AuthChallenge.email)).one_or_none()
    if not challenge:
        fail(410, "Посилання недійсне або термін його дії вичерпано")
    user = db.get(User, challenge.payload["user_id"])
    if not user or user.is_guest or not user.is_active or user.email != challenge.email:
        fail(410, "Посилання недійсне або термін його дії вичерпано")
    user.hashed_password = hash_password(new_password)
    user.last_password_change = now
    db.execute(update(LoginSession).where(LoginSession.user_id == user.id).values(revoked=True))
    db.commit()
