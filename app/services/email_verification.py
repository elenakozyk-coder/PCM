"""Email verification with tokens and rate limiting."""
import secrets
from datetime import UTC, datetime, timedelta
from sqlalchemy.orm import Session
from sqlalchemy import delete, select, update

from app.models.saas import AuthChallenge, User
from app.services.security import digest, fail
from app.config import settings


VERIFICATION_TOKEN_BYTES = 32
VERIFICATION_TTL_HOURS = 24


def create_verification(db: Session, user_id: str, email: str, *, commit=True) -> tuple[str, str]:
    """Store only keyed token/code digests; a resend invalidates the old challenge."""
    email = email.strip().lower()
    db.execute(update(User).where(User.id == user_id).values(email_verified=User.email_verified))
    db.execute(delete(AuthChallenge).where(AuthChallenge.kind == "email_verify", AuthChallenge.email == email))
    token = secrets.token_urlsafe(VERIFICATION_TOKEN_BYTES)
    code = f"{secrets.randbelow(1_000_000):06d}"
    challenge = AuthChallenge(
        id=digest(f"verify:{token}"),
        kind="email_verify",
        email=email,
        digest=digest(token),
        payload={"user_id": user_id, "code_digest": digest(f"verify-code:{email}:{code}")},
        expires_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(hours=VERIFICATION_TTL_HOURS),
    )
    db.add(challenge)
    if commit: db.commit()
    else: db.flush()
    return token, code


def create_verification_token(db: Session, user_id: str, email: str) -> str:
    return create_verification(db, user_id, email)[0]


def verify_email_token(db: Session, token: str) -> User | None:
    return verify_registration(db, token=token)


def verify_registration(db: Session, *, token=None, email=None, code=None) -> User | None:
    query = select(AuthChallenge).where(AuthChallenge.kind == "email_verify")
    query = query.where(AuthChallenge.id == digest(f"verify:{token}")) if token else query.where(AuthChallenge.email == str(email).strip().lower())
    identifier = db.scalar(query.with_only_columns(AuthChallenge.id).order_by(AuthChallenge.created_at.desc()).limit(1))
    if identifier is None: return None
    db.execute(update(AuthChallenge).where(AuthChallenge.id == identifier).values(attempts=AuthChallenge.attempts + 1))
    challenge = db.get(AuthChallenge, identifier, populate_existing=True)
    now = datetime.now(UTC).replace(tzinfo=None)
    if not challenge or challenge.expires_at <= now or challenge.attempts > 5:
        db.commit()
        return None
    expected = challenge.digest if token else challenge.payload.get("code_digest", "")
    supplied = digest(token) if token else digest(f"verify-code:{challenge.email}:{code}")
    if not secrets.compare_digest(expected, supplied):
        db.commit()
        return None
    user = db.get(User, challenge.payload.get("user_id"))
    if user and user.email == challenge.email:
        user.email_verified = True
        user.email_verified_at = now
        user.is_active = True
    else:
        user = None
    db.delete(challenge)
    db.commit()
    return user


async def send_verification_email(email: str, token: str, name: str, code: str = ""):
    """Send verification email using existing SMTP infrastructure."""
    if not settings.smtp_host or not settings.smtp_from:
        return
    
    from email.message import EmailMessage
    import smtplib
    import ssl
    
    verify_url = f"{settings.public_url.rstrip('/')}/#/verify-email?token={token}"
    
    message = EmailMessage()
    message["Subject"] = "SKU PRIM — підтвердження email"
    message["From"], message["To"] = settings.smtp_from, email
    message.set_content(
        f"Вітаємо, {name}!\n\n"
        f"Код підтвердження: {code}\nПерейдіть за посиланням, щоб підтвердити свій email:\n{verify_url}\n\n"
        f"Посилання дійсне 24 години. Якщо ви не реєструвалися, проігноруйте це повідомлення.\n\n"
        f"— Команда SKU PRIM"
    )
    
    try:
        with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=15) as smtp:
            if settings.smtp_starttls:
                smtp.starttls(context=ssl.create_default_context())
            if settings.smtp_username:
                smtp.login(settings.smtp_username, settings.smtp_password.get_secret_value())
            smtp.send_message(message)
    except Exception:
        # Log error but don't fail - token is already created
        pass


def create_password_reset_token(db: Session, user_id: str, email: str) -> str:
    """Create a password reset token."""
    token = secrets.token_urlsafe(VERIFICATION_TOKEN_BYTES)
    challenge = AuthChallenge(
        id=digest(f"reset:{token}"),
        kind="password_reset",
        email=email,
        digest=digest(token),
        payload={"user_id": user_id},
        expires_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(minutes=15),
    )
    db.add(challenge)
    db.commit()
    return token


def verify_password_reset_token(db: Session, token: str) -> User | None:
    """Verify password reset token."""
    challenge = db.get(AuthChallenge, digest(f"reset:{token}"))
    if not challenge or challenge.kind != "password_reset" or challenge.expires_at <= datetime.now(UTC).replace(tzinfo=None):
        return None
    if not secrets.compare_digest(challenge.digest, digest(token)):
        return None
    user = db.get(User, challenge.payload["user_id"])
    return user
