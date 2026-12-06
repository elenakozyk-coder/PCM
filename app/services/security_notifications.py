"""Transactional notification outbox: attempt promptly, retry with a durable lease."""
import asyncio
from datetime import UTC, datetime, timedelta
from email.message import EmailMessage
import json
import logging
import secrets
import smtplib
import ssl

import httpx
from sqlalchemy import or_, select, update

from app.config import settings
from app.database.session import SessionLocal
from app.models.engagement import SecurityIncident, SecurityNotification
from app.services.error_levels import LOCK_MESSAGE
from app.services.security import cipher, digest

logger = logging.getLogger(__name__)


class RedactTelegramToken(logging.Filter):
    def filter(self, record):
        token = settings.telegram_bot_token.get_secret_value()
        if token:
            record.msg = record.getMessage().replace(token, "[REDACTED]")
            record.args = ()
        return True


logging.getLogger("httpx").addFilter(RedactTelegramToken())


def send_email(recipient, content):
    message = EmailMessage()
    message["From"], message["To"], message["Subject"] = settings.smtp_from, recipient, "PCM: workspace security confirmation required"
    message.set_content(content)
    with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=10) as smtp:
        if settings.smtp_starttls:
            smtp.starttls(context=ssl.create_default_context())
        if settings.smtp_username:
            smtp.login(settings.smtp_username, settings.smtp_password.get_secret_value())
        smtp.send_message(message)


async def deliver(channel, recipient, payload):
    # Secrets stay in a URL fragment, never a request query or server access log.
    url = settings.public_url.rstrip("/") + f"/#security-recovery/{payload['workspace_id']}/{payload['incident_id']}/{payload['token']}"
    text = f"{LOCK_MESSAGE}\nWorkspace: {payload['workspace_name']}\n\nConfirm as Boss: {url}\nThis link expires in 30 minutes. A configured authenticator is still required."
    if channel == "email":
        await asyncio.to_thread(send_email, recipient, text)
    else:
        token = settings.telegram_bot_token.get_secret_value()
        async with httpx.AsyncClient(timeout=10, follow_redirects=False) as client:
            result = await client.post(f"https://api.telegram.org/bot{token}/sendMessage", json={"chat_id": recipient, "text": text,
                                       "link_preview_options": {"is_disabled": True}, "protect_content": True})
            if not result.is_success or result.json().get("ok") is not True:
                raise RuntimeError("Telegram rejected the notification")


async def process_one():
    now, claim_id = datetime.now(UTC).replace(tzinfo=None), secrets.token_hex(16)
    with SessionLocal() as db:
        eligible = or_(SecurityNotification.status.in_(["pending", "unconfigured", "failed"]),
                       (SecurityNotification.status == "sending") & (SecurityNotification.claimed_at < now - timedelta(minutes=2)))
        row = db.scalar(select(SecurityNotification).where(eligible, SecurityNotification.next_attempt_at <= now).order_by(SecurityNotification.created_at).limit(1))
        if not row:
            return False
        incident = db.get(SecurityIncident, row.incident_id)
        if not incident or incident.unlocked_at or not row.payload_encrypted or incident.token_expires_at <= now:
            row.status, row.payload_encrypted = "cancelled", None
            db.commit()
            return True
        if row.attempts >= 3:
            row.status, row.message = "exhausted", "Доставку не підтверджено після трьох спроб. Запросіть нове сповіщення"
            db.commit()
            return True
        configured = settings.security_notifications_enabled and (bool(settings.smtp_host and settings.smtp_from) if row.channel == "email" else bool(settings.telegram_bot_token.get_secret_value()))
        if not configured:
            row.status, row.message, row.next_attempt_at = "unconfigured", "Канал сповіщення ще не налаштовано", now + timedelta(minutes=5)
            db.commit()
            return True
        changed = db.execute(update(SecurityNotification).where(SecurityNotification.id == row.id, eligible, SecurityNotification.next_attempt_at <= now)
                             .values(status="sending", claimed_at=now, claim_id=claim_id, attempts=SecurityNotification.attempts + 1))
        if changed.rowcount != 1:
            db.rollback()
            return True
        identifier, channel, recipient = row.id, row.channel, row.recipient
        try:
            payload = json.loads(cipher().decrypt(row.payload_encrypted.encode()).decode())
            valid = isinstance(payload, dict) and isinstance(payload.get("token"), str) and digest("unlock:" + payload["token"]) == incident.token_digest
        except Exception:
            valid = False
        if not valid:
            row.status, row.payload_encrypted = "cancelled", None
            row.message = "Посилання недійсне. Запросіть нове сповіщення"
            db.commit()
            return True
        db.commit()
    success = False
    try:
        await deliver(channel, recipient, payload)
        success = True
    except Exception:
        logger.warning("Security notification delivery failed (%s)", channel)
    with SessionLocal() as db:
        row = db.get(SecurityNotification, identifier)
        if row and row.claim_id == claim_id and row.status == "sending":
            if success:
                row.status, row.sent_at, row.message, row.payload_encrypted = "sent", datetime.now(UTC).replace(tzinfo=None), "Сповіщення прийнято каналом доставки", None
            else:
                row.status, row.message = "failed" if row.attempts < 3 else "exhausted", "Доставку не підтверджено. Перевірте налаштування каналу"
                row.next_attempt_at = datetime.now(UTC).replace(tzinfo=None) + timedelta(minutes=2 ** row.attempts)
            db.commit()
    return True


async def worker():
    while True:
        try:
            found = await process_one()
            await asyncio.sleep(0.1 if found else 1)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.warning("Security notification worker unavailable; retrying")
            await asyncio.sleep(3)
