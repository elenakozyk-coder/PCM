"""One durable Prom GET page at a time; local products and cursor commit together."""
import asyncio
from datetime import UTC, datetime, timedelta
import hashlib
import logging
import secrets

from sqlalchemy import or_, select

from app.database.session import SessionLocal
from app.models.omnichannel import PromImport
from app.models.saas import Card, Membership, SyncLog, User, Workspace
from app.services import prom_credentials
from app.services.plans import PLANS
from app.services.product_lifecycle import audit_context
from app.services.prom_import_mapping import map_product
from app.services.prom_integration import PromError, PromIntegration, safe_message
from app.services.integration_policy import read_retry_delay, TRANSIENT_HTTP
from app.services.rbac import PERMISSIONS
from app.services.saas_core import card_data, lock_workspace

ACTIVE = {"queued", "fetching", "waiting"}


def serialize(job):
    return {name: getattr(job, name) for name in ("id", "request_key", "status", "scanned", "created", "skipped", "errors", "pages", "message")} | {
        "next_attempt": job.next_attempt.isoformat() + "Z", "finished_at": job.finished_at.isoformat() + "Z" if job.finished_at else None}


def finish(db, job, message, status="failed"):
    job.status, job.message, job.finished_at, job.claim_id, job.pending_page = status, message[:2000], datetime.now(UTC).replace(tzinfo=None), None, None
    db.add(SyncLog(workspace_id=job.workspace_id, destination="prom_import", status="error" if status == "failed" else "success" if status == "completed" else status,
        severity="warning" if status in {"failed", "cancelled"} else "info", message=job.message, snapshot={"import_id": job.id, "created": job.created, "skipped": job.skipped, "errors": job.errors}))


def author_allowed(db, job):
    user = db.get(User, job.user_id)
    member = db.scalar(select(Membership).where(Membership.workspace_id == job.workspace_id, Membership.user_id == job.user_id))
    permissions = PERMISSIONS.get(member.role, set()) if member else set()
    can_import = any(permission == "products:import" or (permission.endswith("*") and "products:import".startswith(permission[:-1])) for permission in permissions)
    return user if user and user.is_active and not user.is_guest and user.onboarded and member and can_import and (not user.expires_at or user.expires_at > datetime.now(UTC).replace(tzinfo=None)) else None


async def process_one():
    now = datetime.now(UTC).replace(tzinfo=None)
    with SessionLocal() as db:
        candidate = db.scalar(select(PromImport).join(Workspace).where(Workspace.security_locked_at.is_(None), PromImport.status.in_(ACTIVE), PromImport.next_attempt <= now,
            or_(PromImport.status != "fetching", PromImport.claimed_at < now - timedelta(minutes=5))).order_by(PromImport.next_attempt, PromImport.id).limit(1))
        if not candidate:
            return False
        workspace = db.get(Workspace, candidate.workspace_id)
        lock_workspace(db, workspace, allow_locked=True); db.refresh(candidate)
        if workspace.security_locked_at or candidate.status not in ACTIVE or (candidate.status == "fetching" and candidate.claimed_at >= now - timedelta(minutes=5)):
            return True
        if not author_allowed(db, candidate):
            finish(db, candidate, "Доступ автора імпорту змінено; отримання товарів зупинено"); db.commit(); return True
        try:
            token = prom_credentials.read_token(db, workspace)
            if hashlib.sha256(token.encode()).hexdigest() != candidate.credential_hash:
                raise ValueError("Токен Prom змінено. Створіть новий імпорт, щоб не змішати каталоги різних магазинів")
        except Exception:
            finish(db, candidate, "Підключення Prom змінено або недоступне. Створіть новий імпорт із чинним токеном"); db.commit(); return True
        claim = secrets.token_hex(16)
        candidate.status, candidate.claim_id, candidate.claimed_at = "fetching", claim, now
        identifier, cursor, staged = candidate.id, candidate.last_id, candidate.pending_page
        db.commit()
    try:
        page = staged or await PromIntegration(token).product_page(cursor)
        with SessionLocal() as db:
            job = db.get(PromImport, identifier); workspace = db.get(Workspace, job.workspace_id)
            lock_workspace(db, workspace, allow_locked=True); db.refresh(job)
            if job.status != "fetching" or job.claim_id != claim:
                return True
            if workspace.security_locked_at:
                job.pending_page, job.status, job.claim_id = page, "queued", None; db.commit(); return True
            user = author_allowed(db, job)
            if not user:
                finish(db, job, "Автор імпорту більше не має доступу"); db.commit(); return True
            if hashlib.sha256(prom_credentials.read_token(db, workspace).encode()).hexdigest() != job.credential_hash:
                finish(db, job, "Токен Prom змінено під час отримання сторінки. Дані не записано"); db.commit(); return True
            audit_context(db, user, source="prom_import")
            rows = page["products"]
            if cursor and any(item["id"] > int(cursor) for item in rows):
                raise PromError("Prom не дотримався курсора сторінки. Імпорт зупинено без повторного запису")
            # last_id may be inclusive. Ignore only the already committed boundary.
            rows = sorted([row for row in rows if not cursor or row["id"] < int(cursor)], key=lambda item: item["id"], reverse=True)
            if not rows:
                finish(db, job, "Усі доступні товари Prom прочитано; нові картки очікують перевірки", "completed")
                db.commit(); return True
            for remote in rows:
                if job.scanned >= 100000:
                    finish(db, job, "Досягнуто межі 100 000 записів одного імпорту"); break
                remote_id = str(remote["id"])
                try:
                    data, warnings = map_product(remote)
                    existing = db.scalar(select(Card.id).where(Card.workspace_id == workspace.id, or_(Card.prom_product_id == remote_id, Card.sku == data["sku"])).execution_options(include_deleted=True))
                    if existing or remote.get("status") in {"deleted", "deleted_by_moderator"}:
                        job.skipped += 1
                    elif workspace.product_count >= PLANS[workspace.plan]["sku_limit"]:
                        finish(db, job, "Ліміт SKU вичерпано. Збільште тариф і продовжте імпорт; уже створені товари збережено")
                        break
                    else:
                        card = Card(workspace_id=workspace.id, prom_product_id=remote_id, **data)
                        db.add(card); db.flush(); workspace.product_count += 1; job.created += 1
                        db.add(SyncLog(workspace_id=workspace.id, card_id=card.id, destination="prom_import", status="missing" if warnings else "success", severity="warning" if warnings else "info",
                            message="Товар отримано з Prom; потрібна перевірка" + (". " + "; ".join(warnings) if warnings else ""), snapshot=card_data(card)))
                except (ValueError, TypeError) as cause:
                    job.errors += 1
                    # Validation exceptions include original input: log field names
                    # rather than arbitrary upstream text or secret-bearing values.
                    message = "Prom: дані товару не відповідають формату PCM; перевірте назву, SKU, ціну та переклади"
                    db.add(SyncLog(workspace_id=workspace.id, destination="prom_import", status="error", severity="warning", message=message,
                        snapshot={"sku": str(remote.get("sku") or "PROM-" + remote_id)[:100], "prom_product_id": remote_id}))
                job.scanned += 1; job.last_id = remote_id
                db.flush()  # Next SKU lookup must see this page's writes.
            job.pages += 1; job.pending_page = None; job.claim_id = None; job.failures = 0
            if job.status == "fetching":
                job.status, job.message, job.next_attempt = "queued", "Отримуємо наступну сторінку Prom…", datetime.now(UTC).replace(tzinfo=None) + timedelta(seconds=1)
            db.commit()
    except asyncio.CancelledError:
        raise
    except Exception as cause:
        with SessionLocal() as db:
            job = db.get(PromImport, identifier)
            if not job:
                return True
            lock_workspace(db, db.get(Workspace, job.workspace_id), allow_locked=True); db.refresh(job)
            if job.status != "fetching" or job.claim_id != claim:
                return True
            job.failures += 1; job.claim_id = None
            transient = isinstance(cause, PromError) and (cause.retryable or cause.http_status in TRANSIENT_HTTP)
            delay = read_retry_delay(job.failures, cause.retry_after) if transient else None
            if delay is not None:
                job.status, job.next_attempt, job.message = "waiting", datetime.now(UTC).replace(tzinfo=None) + timedelta(seconds=delay), cause.message
            else:
                finish(db, job, cause.message if isinstance(cause, PromError) else "Не вдалося завершити сторінку Prom; її зміни скасовано. Можна продовжити імпорт")
            db.commit()
    return True


async def worker():
    while True:
        try:
            found = await process_one()
            await asyncio.sleep(0.2 if found else 2)
        except asyncio.CancelledError:
            raise
        except Exception:
            logging.getLogger(__name__).warning("Prom import worker unavailable; durable jobs retained")
            await asyncio.sleep(3)
