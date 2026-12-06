from datetime import datetime, time, timezone

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.models.saas import SyncLog
from app.schemas.logs import LogCounts, LogEvent, LogFilters, LogPage
from app.services.security import fail
from app.services.error_levels import event_severity

SUCCESS_STATUSES = frozenset({"success", "confirmed", "synced", "completed"})
ATTENTION_STATUSES = frozenset({"error", "missing", "unknown", "interrupted", "security_locked"})
EXPORT_LIMIT = 10_000


def tone(status: str) -> str:
    return "success" if status in SUCCESS_STATUSES else "attention" if status in ATTENTION_STATUSES else "pending"


def notes(message: str, snapshot: dict) -> str:
    original = str(snapshot.get("notes") or "").strip()
    return message + ("\nПримітка до товару: " + original if original and original != message.strip() else "")


def filtered_query(workspace_id: str, filters: LogFilters, *, include_status: bool = True):
    query = select(SyncLog).where(SyncLog.workspace_id == workspace_id)
    if filters.q:
        escaped = filters.q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        term = f"%{escaped}%"
        query = query.where(or_(
            SyncLog.message.ilike(term, escape="\\"),
            *(SyncLog.snapshot[key].as_string().ilike(term, escape="\\") for key in ("sku", "barcode", "title", "notes")),
        ))
    if filters.destination:
        query = query.where(SyncLog.destination == filters.destination)
    if filters.date_from:
        query = query.where(SyncLog.created_at >= datetime.combine(filters.date_from, time.min))
    if filters.date_to:
        query = query.where(SyncLog.created_at <= datetime.combine(filters.date_to, time.max))
    if include_status and filters.status != "all":
        if filters.status == "success":
            query = query.where(SyncLog.status.in_(SUCCESS_STATUSES))
        elif filters.status == "attention":
            query = query.where(SyncLog.status.in_(ATTENTION_STATUSES))
        elif filters.status == "pending":
            query = query.where(SyncLog.status.not_in(SUCCESS_STATUSES | ATTENTION_STATUSES))
        else:
            query = query.where(SyncLog.status == filters.status)
    return query


def serialize(row: SyncLog) -> LogEvent:
    return LogEvent(
        id=row.id, status=row.status, tone=tone(row.status), severity=row.severity or event_severity(row.status, row.destination), destination=row.destination,
        message=notes(row.message, row.snapshot), created_at=row.created_at.replace(tzinfo=timezone.utc),
        snapshot=row.snapshot,
    )


def page(db: Session, workspace_id: str, filters: LogFilters) -> LogPage:
    base = filtered_query(workspace_id, filters, include_status=False).subquery()
    counts = LogCounts()
    for status, count in db.execute(select(base.c.status, func.count()).group_by(base.c.status)):
        counts.total += count
        setattr(counts, tone(status), getattr(counts, tone(status)) + count)
    query = filtered_query(workspace_id, filters)
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    rows = db.scalars(query.order_by(SyncLog.created_at.desc(), SyncLog.id.desc()).offset(filters.offset).limit(filters.limit))
    return LogPage(items=[serialize(row) for row in rows], total=total, offset=filters.offset, limit=filters.limit, counts=counts, export_limit=EXPORT_LIMIT)


def export_events(db: Session, workspace_id: str, filters: LogFilters) -> list[LogEvent]:
    # Fetch one extra record to reject oversized reports instead of silently dropping history.
    query = filtered_query(workspace_id, filters).order_by(SyncLog.created_at.desc(), SyncLog.id.desc()).limit(EXPORT_LIMIT + 1)
    rows = list(db.scalars(query))
    if len(rows) > EXPORT_LIMIT:
        fail(422, f"Звіт містить понад {EXPORT_LIMIT:,} записів. Звузьте період або фільтри")
    return [serialize(row) for row in rows]
