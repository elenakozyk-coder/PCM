"""One audit boundary for API, imports and workers; changes share their transaction."""
from copy import deepcopy
from datetime import UTC, datetime
from decimal import Decimal

from sqlalchemy import event, insert, inspect, select
from sqlalchemy.orm import Session, with_loader_criteria

from app.models.saas import Card, uid
from app.models.enterprise import AuditLog


def audit_context(db: Session, user=None, *, source="system"):
    db.info["audit_actor"] = {"actor_id": user.id if user else None,
                              "actor_label": (user.email or user.full_name) if user else "System", "source": source}
    db.info["achievement_actor"] = user.id if user and not user.is_guest else None


def serial(value):
    if isinstance(value, datetime):
        return value.isoformat() + "Z"
    if isinstance(value, Decimal):
        return str(value)
    return deepcopy(value)


def record_audit(db, workspace_id, entity_type, entity_id, action, changes):
    db.add(AuditLog(workspace_id=workspace_id, entity_type=entity_type, entity_id=entity_id,
                    action=action, changes=changes, **db.info.get("audit_actor", {})))


@event.listens_for(Session, "do_orm_execute")
def product_visibility(state):
    # Bulk product writes would bypass before_flush audit. All application writers
    # use normal ORM assignments; explicit maintenance is reserved for whole-workspace expiry.
    mapper = state.bind_arguments.get("mapper")
    entity = mapper.class_ if mapper else None
    if (state.is_update or state.is_delete or state.is_insert) and entity in {Card, AuditLog}:
        if not state.execution_options.get("workspace_expiry"):
            raise RuntimeError("Bulk product/audit writes bypass the audit boundary")
    if state.is_select and not state.is_column_load and not state.execution_options.get("include_deleted"):
        state.statement = state.statement.options(with_loader_criteria(Card, lambda cls: cls.deleted_at.is_(None), include_aliases=True))


@event.listens_for(Session, "before_flush")
def capture_changes(db, context, instances):
    pending = []
    for value in set(db.new) | set(db.dirty) | set(db.deleted):
        if isinstance(value, AuditLog) and value not in db.new:
            raise RuntimeError("Audit records are append-only")
        if not isinstance(value, Card):
            continue
        if value in db.dirty and not db.is_modified(value, include_collections=True):
            continue
        before = None
        if value not in db.new:
            before = db.connection().execute(select(Card.__table__).where(Card.__table__.c.id == value.id)).mappings().first()
            before = {key: serial(item) for key, item in before.items()} if before else None
        action = "purge" if value in db.deleted else "create" if value in db.new else "update"
        pending.append((value, before, action))
    db.info["product_audit_pending"] = pending


@event.listens_for(Session, "after_flush_postexec")
def persist_changes(db, context):
    entries = []
    for card, before, action in db.info.pop("product_audit_pending", []):
        after = None if action == "purge" else {column.key: serial(getattr(card, column.key)) for column in inspect(Card).columns}
        if before and after:
            if before.get("deleted_at") is None and after.get("deleted_at") is not None:
                action = "trash"
            elif before.get("deleted_at") is not None and after.get("deleted_at") is None:
                action = "restore"
        changes = {key: {"before": (before or {}).get(key), "after": (after or {}).get(key)}
                   for key in set(before or {}) | set(after or {}) if (before or {}).get(key) != (after or {}).get(key)}
        if changes:
            identifier = uid()
            entries.append({"id": identifier, "workspace_id": card.workspace_id, "entity_type": "product", "entity_id": card.id,
                            "action": action, "changes": changes, "created_at": datetime.now(UTC).replace(tzinfo=None),
                            "actor_id": None, "actor_label": "System", "source": "system", **db.info.get("audit_actor", {})})
            actor = db.info.get("achievement_actor")
            if actor:
                from app.services.achievements import product_action
                product_action(db.connection(), actor, card, before, after, action, changes, identifier, db.info.get("audit_actor", {}).get("source"))
    if entries:
        db.connection().execute(insert(AuditLog.__table__), entries)


@event.listens_for(Session, "after_rollback")
def reset_pending(db):
    db.info.pop("product_audit_pending", None)
