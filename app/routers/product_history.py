from datetime import timedelta

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from pydantic import Field

from app.database.session import get_db
from app.models.enterprise import AuditLog
from app.models.saas import Card, User, Workspace
from app.services.rbac import audit_workspace, trash_workspace
from app.services.saas_core import card_data
from app.services.security import current_user
from app.services.trash import TRASH_DAYS, restore
from app.schemas.saas import Input

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}", tags=["PCM trash and audit"])


class RestoreInput(Input):
    version: int = Field(ge=1)


@router.get("/trash")
def trash(offset: int = Query(0, ge=0), limit: int = Query(50, ge=1, le=100),
          workspace: Workspace = Depends(trash_workspace), db: Session = Depends(get_db)):
    query = select(Card).where(Card.workspace_id == workspace.id, Card.deleted_at.is_not(None)).execution_options(include_deleted=True)
    total = db.scalar(select(func.count()).select_from(query.subquery()).execution_options(include_deleted=True))
    cards = db.scalars(query.order_by(Card.deleted_at.desc(), Card.id).offset(offset).limit(limit))
    return {"items": [{**card_data(card), "deleted_at": card.deleted_at.isoformat() + "Z", "deleted_by": card.deleted_by,
                        "expires_at": (card.deleted_at + timedelta(days=TRASH_DAYS)).isoformat() + "Z"} for card in cards], "total": total}


@router.post("/trash/{card_id}/restore")
def restore_card(card_id: str, payload: RestoreInput, workspace: Workspace = Depends(trash_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    return restore(db, workspace, user, card_id, payload.version)


@router.get("/audit-logs")
def audit_logs(entity_id: str | None = Query(None, max_length=64), offset: int = Query(0, ge=0), limit: int = Query(50, ge=1, le=100),
               workspace: Workspace = Depends(audit_workspace), db: Session = Depends(get_db)):
    query = select(AuditLog).where(AuditLog.workspace_id == workspace.id)
    if entity_id:
        query = query.where(AuditLog.entity_id == entity_id)
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    entries = db.scalars(query.order_by(AuditLog.created_at.desc(), AuditLog.id).offset(offset).limit(limit))
    return {"items": [{"id": entry.id, "entity_type": entry.entity_type, "entity_id": entry.entity_id,
                        "actor_id": entry.actor_id, "actor_label": entry.actor_label, "action": entry.action,
                        "source": entry.source, "changes": entry.changes, "created_at": entry.created_at.isoformat() + "Z"} for entry in entries], "total": total}
