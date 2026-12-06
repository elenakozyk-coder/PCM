"""Each local chunk and its receipts commit atomically; restart resumes pending rows."""
import asyncio
from datetime import UTC, datetime
import logging

from sqlalchemy import select, update
from sqlalchemy.exc import OperationalError

from app.database.session import SessionLocal
from app.models.saas import Card, Membership, User, Workspace
from app.models.supplier_import import SupplierImport, SupplierImportRow
from app.services.plans import PLANS
from app.services.saas_core import card_data
from app.services.product_lifecycle import audit_context
from app.services.rbac import PERMISSIONS
from app.services.supplier_imports import ACTIVE, count_pending, import_log, lock_workspace
from app.services.plans import normalize_role

logger = logging.getLogger(__name__)
CHUNK_SIZE = 100


def process_one() -> bool:
    identifier = None
    try:
        with SessionLocal() as db:
            candidate = db.execute(select(SupplierImport.id, SupplierImport.workspace_id).join(Workspace, Workspace.id == SupplierImport.workspace_id).where(SupplierImport.status.in_(ACTIVE), Workspace.security_locked_at.is_(None))
                                   .order_by(SupplierImport.updated_at, SupplierImport.id).limit(1)).first()
            if not candidate:
                return False
            identifier = candidate.id
            workspace = db.get(Workspace, candidate.workspace_id)
            if not workspace:
                return False
            lock_workspace(db, workspace, allow_locked=True)
            if workspace.security_locked_at:
                return False
            job = db.get(SupplierImport, identifier, populate_existing=True)
            if not job or job.status not in ACTIVE:
                return True
            user = db.get(User, job.user_id)
            membership = db.scalar(select(Membership).where(Membership.workspace_id == workspace.id, Membership.user_id == job.user_id))
            role = normalize_role(membership.role) if membership else None
            permissions = PERMISSIONS.get(role, set())
            can_import = any(permission == "products:import" or (permission.endswith("*") and "products:import".startswith(permission[:-1])) for permission in permissions)
            if not user or not user.is_active or user.is_guest or not user.onboarded or not membership or not can_import or (user.expires_at and user.expires_at <= datetime.now(UTC).replace(tzinfo=None)):
                raise ValueError("Доступ автора імпорту до простору змінено; обробку зупинено")
            audit_context(db, user, source="supplier_import")
            rows = list(db.scalars(select(SupplierImportRow).where(SupplierImportRow.import_id == identifier, SupplierImportRow.status == "pending")
                                   .order_by(SupplierImportRow.row_number).limit(CHUNK_SIZE)))
            job.status = "processing"
            for row in rows:
                message, card = "", None
                if row.action == "create":
                    existing = db.scalar(select(Card.id).where(Card.workspace_id == workspace.id, Card.sku == row.sku).execution_options(include_deleted=True))
                    if existing:
                        message = "SKU з’явився в каталозі після перегляду; товар не змінено"
                    elif workspace.product_count >= PLANS[workspace.plan]["sku_limit"]:
                        message = "Досягнуто ліміту SKU тарифу; товар не створено"
                    else:
                        card = Card(workspace_id=workspace.id, **row.data)
                        db.add(card)
                        db.flush()
                        workspace.product_count += 1
                        row.card_id, row.status = card.id, "created"
                        job.created += 1
                elif row.action == "update":
                    card = db.scalar(select(Card).where(Card.id == row.card_id, Card.workspace_id == workspace.id, Card.sku == row.sku))
                    if not card or card.version != row.expected_version:
                        message = "Товар змінено або видалено після перегляду; повторіть імпорт з новою перевіркою"
                    else:
                        for key, value in row.data.items():
                            setattr(card, key, value)
                        card.status, card.version = "draft", card.version + 1
                        row.status = "updated"
                        job.updated += 1
                else:
                    message = "Невідомий план рядка; виконайте перевірку файлу повторно"
                if message:
                    row.status, row.message = "error", message
                    job.errors += 1
                    import_log(db, job, row, "error", message)
                else:
                    row.message = "Товар додано; потрібна перевірка перед експортом" if row.status == "created" else "Товар оновлено; потрібна повторна перевірка перед експортом"
                    import_log(db, job, row, "success", row.message, card_data(card))
                job.done += 1
            job.updated_at = datetime.now(UTC).replace(tzinfo=None)
            # ORM autoflush is intentionally off in production.
            db.flush()
            if not count_pending(db, job):
                job.status, job.finished_at = "completed", datetime.now(UTC).replace(tzinfo=None)
                job.message = "Імпорт завершено з помилками" if job.errors else "Імпорт завершено"
            db.commit()
            return True
    except OperationalError:
        # A rolled-back lock timeout is safe to retry; no chunk was committed.
        logger.warning("Supplier import database busy; pending rows will resume")
        return False
    except Exception as exc:
        logger.error("Supplier import chunk rolled back (%s)", type(exc).__name__)
        if identifier:
            fail_job(identifier, str(exc) if isinstance(exc, ValueError) else "Імпорт перервано. Зміни останнього пакета не збережено; перевірте звіт")
        return False


def fail_job(identifier: str, message: str):
    with SessionLocal() as db:
        job = db.get(SupplierImport, identifier)
        if not job:
            return
        workspace = db.get(Workspace, job.workspace_id)
        if not workspace:
            return
        lock_workspace(db, workspace)
        db.refresh(job)
        if job.status not in ACTIVE:
            return
        pending = count_pending(db, job)
        for row in db.scalars(select(SupplierImportRow).where(SupplierImportRow.import_id == identifier, SupplierImportRow.status == "pending")):
            import_log(db, job, row, "error", message)
        db.execute(update(SupplierImportRow).where(SupplierImportRow.import_id == identifier, SupplierImportRow.status == "pending")
                   .values(status="error", message=message))
        job.errors += pending
        job.done += pending
        job.status, job.message, job.finished_at, job.updated_at = "failed", message, datetime.now(UTC).replace(tzinfo=None), datetime.now(UTC).replace(tzinfo=None)
        db.commit()


async def worker():
    while True:
        try:
            found = await asyncio.to_thread(process_one)
            await asyncio.sleep(0.05 if found else 1)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.error("Supplier import worker unavailable; retrying")
            await asyncio.sleep(3)
