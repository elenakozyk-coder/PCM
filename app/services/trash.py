from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import select

from app.models.saas import Card, Workspace
from app.services.product_lifecycle import audit_context
from app.services.saas_core import card_data, lock_workspace, log_card, reserve_cards
from app.services.security import fail

TRASH_DAYS = 30


def move_to_trash(db, workspace, card, user):
    card.deleted_at, card.deleted_by = datetime.now(UTC).replace(tzinfo=None), user.id
    card.version += 1
    workspace.product_count = max(0, workspace.product_count - 1)
    log_card(db, card, "catalog", "success", "Товар переміщено до кошика на 30 днів")


def trashed_card(db, workspace_id, card_id):
    card = db.scalar(select(Card).where(Card.id == card_id, Card.workspace_id == workspace_id, Card.deleted_at.is_not(None)).execution_options(include_deleted=True))
    if not card:
        fail(404, "Товар у кошику не знайдено")
    return card


def restore(db, workspace, user, card_id, expected_version):
    lock_workspace(db, workspace)
    card = trashed_card(db, workspace.id, card_id)
    if card.version != expected_version:
        fail(409, "Товар у кошику змінено. Оновіть список")
    if card.deleted_at <= datetime.now(UTC).replace(tzinfo=None) - timedelta(days=TRASH_DAYS):
        fail(410, "Строк відновлення товару завершився")
    reserve_cards(db, workspace, user)
    card.deleted_at = card.deleted_by = None
    card.version += 1
    card.status = "draft"
    log_card(db, card, "catalog", "success", "Товар відновлено з кошика; потрібна перевірка")
    db.commit()
    return card_data(card)


def purge_expired_trash(db, private_dir: Path):
    """Recheck under the workspace lock; keep the audit after product removal."""
    cutoff = datetime.now(UTC).replace(tzinfo=None) - timedelta(days=TRASH_DAYS)
    candidates = list(db.execute(select(Card.id, Card.workspace_id).join(Workspace, Workspace.id == Card.workspace_id).where(Card.deleted_at <= cutoff, Workspace.security_locked_at.is_(None))
                                 .order_by(Card.deleted_at).limit(500).execution_options(include_deleted=True)))
    audit_context(db, source="trash_expiry")
    for identifier, workspace_id in candidates:
        workspace = db.get(Workspace, workspace_id)
        if not workspace:
            continue
        lock_workspace(db, workspace, allow_locked=True)
        if workspace.security_locked_at:
            db.rollback()
            continue
        card = db.scalar(select(Card).where(Card.id == identifier, Card.deleted_at <= cutoff).execution_options(include_deleted=True))
        if not card:
            db.commit()
            continue
        image = card.image_path
        db.delete(card)
        db.commit()  # Product + purge audit are committed before any file removal.
        if image and not db.scalar(select(Card.id).where(Card.image_path == image).execution_options(include_deleted=True).limit(1)):
            root = private_dir.resolve()
            target = (root / Path(image).name).resolve()
            if target.parent == root:
                target.unlink(missing_ok=True)

