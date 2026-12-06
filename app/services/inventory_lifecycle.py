"""Application append-only boundary; DBA access still requires production IAM."""
from sqlalchemy import event, select
from sqlalchemy.orm import Session

from app.models.inventory import ProductVariant, StockLedger
from app.models.saas import Card
from app.services.security import fail


@event.listens_for(Session, "before_flush")
def protect_history(db, context, instances):
    for row in set(db.dirty) | set(db.deleted):
        if isinstance(row, StockLedger):
            raise RuntimeError("Stock ledger records are append-only")
        if isinstance(row, Card) and (row in db.deleted or row.deleted_at is not None):
            linked = db.connection().execute(select(ProductVariant.id).where(ProductVariant.card_id == row.id, ProductVariant.workspace_id == row.workspace_id).limit(1)).first()
            if linked:
                fail(409, "Картка використовується складським обліком; видалення заблоковано для збереження історії")


@event.listens_for(Session, "do_orm_execute")
def protect_bulk_history(state):
    if not (state.is_update or state.is_delete):
        return
    table = getattr(state.statement, "table", None)
    if table is not None and table.name == StockLedger.__tablename__:
        raise RuntimeError("Stock ledger records are append-only")
