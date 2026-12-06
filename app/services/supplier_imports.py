from datetime import UTC, datetime

from sqlalchemy import func, select, update

from app.models.saas import SyncLog, Workspace
from app.models.supplier_import import SupplierImport, SupplierImportRow
from app.services.plans import PLANS
from app.services.saas_core import lock_workspace
from app.services.security import fail
from app.services.supplier_mapping import FIELDS

ACTIVE = {"queued", "processing"}
EDITABLE = {"uploaded", "ready"}


def get_import(db, workspace_id: str, import_id: str):
    job = db.scalar(select(SupplierImport).where(SupplierImport.id == import_id, SupplierImport.workspace_id == workspace_id))
    if not job:
        fail(404, "Імпорт не знайдено")
    return job


def manage_import(job, workspace, user):
    if job.user_id != user.id and workspace.owner_id != user.id:
        fail(403, "Налаштовувати цей імпорт може його автор або власник простору")


def lock_import(db, job):
    db.execute(update(SupplierImport).where(SupplierImport.id == job.id).values(revision=SupplierImport.revision))
    db.refresh(job)


def overview(job, workspace, user) -> dict:
    remaining = max(0, PLANS[workspace.plan]["sku_limit"] - workspace.product_count)
    return {"id": job.id, "supplier_name": job.supplier_name, "filename": job.filename, "source_note": job.source_note,
            "status": job.status, "total": job.total, "done": job.done, "created": job.created, "updated": job.updated,
            "skipped": job.skipped, "errors": job.errors, "message": job.message, "revision": job.revision,
            "summary": job.summary, "sku_remaining": remaining, "can_manage": job.user_id == user.id or workspace.owner_id == user.id,
            "created_at": job.created_at.isoformat() + "Z", "finished_at": job.finished_at.isoformat() + "Z" if job.finished_at else None}


def detail(job, workspace, user) -> dict:
    dynamic = [{"key": key, "label": "Характеристика · " + key[10:]} for key in job.mapping if key.startswith("attribute:")]
    return {**overview(job, workspace, user), "columns": job.columns, "mapping": job.mapping, "mode": job.mode, "currency": job.currency,
            "fields": [{"key": key, "label": label} for key, (label, _) in FIELDS.items()] + dynamic}


def row_data(row) -> dict:
    return {"row_number": row.row_number, "sku": row.sku, "title": str(row.data.get("title", ""))[:200], "price": row.data.get("price"),
            "currency": row.data.get("currency"),
            "action": row.action, "status": row.status, "message": row.message, "card_id": row.card_id}


def import_log(db, job, row, status: str, message: str, snapshot: dict | None = None):
    snapshot = snapshot or {"sku": row.sku, "title": str(row.data.get("title", ""))[:200], "barcode": row.data.get("barcode", "")}
    db.add(SyncLog(workspace_id=job.workspace_id, card_id=row.card_id, destination="supplier_import", status=status,
                   message=f"{job.supplier_name} · {job.filename} · запис {row.row_number}: {message}"[:2000], snapshot=snapshot))


def cancel_import(db, job):
    db.execute(update(SupplierImportRow).where(SupplierImportRow.import_id == job.id, SupplierImportRow.status == "pending")
               .values(status="cancelled", message="Не оброблено: імпорт скасовано"))
    job.status, job.message, job.finished_at = "cancelled", "Обробку зупинено. Уже збережені товари залишаються в каталозі", datetime.now(UTC).replace(tzinfo=None)
    job.updated_at = datetime.now(UTC).replace(tzinfo=None)


def expired_cleanup(db):
    """Bound uploaded source retention, preserving permanent operation logs."""
    from datetime import timedelta
    from sqlalchemy import delete
    cutoff = datetime.now(UTC).replace(tzinfo=None) - timedelta(days=30)
    identifiers = list(db.scalars(select(SupplierImport.id).where(SupplierImport.status.not_in(ACTIVE), SupplierImport.updated_at < cutoff)))
    for offset in range(0, len(identifiers), 400):
        keys = identifiers[offset:offset + 400]
        db.execute(delete(SupplierImportRow).where(SupplierImportRow.import_id.in_(keys)))
        db.execute(delete(SupplierImport).where(SupplierImport.id.in_(keys)))


def count_pending(db, job):
    return db.scalar(select(func.count()).select_from(SupplierImportRow).where(SupplierImportRow.import_id == job.id, SupplierImportRow.status == "pending"))
