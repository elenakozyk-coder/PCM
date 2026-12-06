"""AI drafts are reviewed before saving; retries recover the same durable action."""
import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path
import secrets

from fastapi import HTTPException
from sqlalchemy import select, update

from app.database.session import SessionLocal
from app.models.ai_economy import AiAction
from app.models.saas import Membership, SyncLog, User, Workspace
from app.services import tickets
from app.services.ai import vision
from app.services.achievements import credit
from app.schemas.magic import EditorDraft
from app.schemas.saas import CardInput
from app.services.product_assets import PRIVATE_DIR
from app.services.product_lifecycle import audit_context, record_audit
from app.services.saas_core import lock_workspace

ACTIVE = {"queued", "processing", "awaiting_unlock"}


def serialize(action):
    return {"id": action.id, "request_key": action.request_key, "status": action.status, "message": action.message,
            "result": action.result if action.status == "succeeded" else None, "created_at": action.created_at.isoformat() + "Z"}


def failure(db, action, message, status="failed"):
    if action.status not in ACTIVE:
        return
    tickets.settle(db, action.reservation_id, success=False)
    action.status, action.message, action.finished_at, action.result = status, message[:2000], datetime.now(UTC).replace(tzinfo=None), None
    action.claim_id = None
    draft = action.input.get("draft", {})
    db.add(SyncLog(workspace_id=action.workspace_id, destination="ai", status="error" if status == "failed" else "cancelled", severity="warning",
        message=action.message, snapshot={"sku": draft.get("sku", ""), "title": draft.get("title", "AI-чернетка")}))


async def process_one():
    now = datetime.now(UTC).replace(tzinfo=None)
    with SessionLocal() as db:
        # An abandoned paid request has an unknown provider outcome. Refund it;
        # never dispatch it again automatically after a process crash.
        stale = db.scalar(select(AiAction).where(AiAction.status == "processing", AiAction.claimed_at < now - timedelta(minutes=5)).limit(1))
        if stale:
            workspace = db.get(Workspace, stale.workspace_id)
            lock_workspace(db, workspace, allow_locked=True)
            db.refresh(stale)
            if stale.status == "processing" and stale.claimed_at < now - timedelta(minutes=5):
                failure(db, stale, "Попередній обробник зупинився. Квиток повернуто; запустіть нову дію за потреби")
                db.commit()
            return True
        action = db.scalar(select(AiAction).join(Workspace).where(AiAction.status.in_(["queued", "awaiting_unlock"]), Workspace.security_locked_at.is_(None))
                           .order_by(AiAction.created_at, AiAction.id).limit(1))
        if not action:
            return False
        workspace = db.get(Workspace, action.workspace_id)
        lock_workspace(db, workspace)
        db.refresh(action)
        if action.status not in {"queued", "awaiting_unlock"}:
            return True
        claim = secrets.token_hex(16)
        action.status, action.claim_id, action.claimed_at = "processing", claim, now
        action_id, filename, draft_data, staged = action.id, action.image_path, action.input["draft"], action.result
        provider = action.input.get("_provider", "gemini")
        workspace_id, pinned = workspace.id, dict(action.input)
        db.commit()
    try:
        if staged:
            result = staged
        else:
            image = (PRIVATE_DIR / Path(filename).name).read_bytes()
            from app.services.ai import workspace_provider
            with SessionLocal() as credentials_db:
                config = workspace_provider.resolve(credentials_db, workspace_id, pinned)
            with workspace_provider.use(config):
                result = await asyncio.wait_for(vision.extract(image, EditorDraft.model_validate(draft_data), provider=provider), timeout=180)
        result["product"] = CardInput.model_validate(result["product"]).model_dump(mode="json")
        with SessionLocal() as db:
            action = db.get(AiAction, action_id)
            workspace = db.get(Workspace, action.workspace_id)
            lock_workspace(db, workspace, allow_locked=True)
            db.refresh(action)
            if action.status != "processing" or action.claim_id != claim:
                return True
            user = db.get(User, action.user_id)
            membership = db.scalar(select(Membership.id).where(Membership.workspace_id == workspace.id, Membership.user_id == action.user_id))
            if not user or not user.is_active or not membership or (user.expires_at and user.expires_at <= datetime.now(UTC).replace(tzinfo=None)):
                failure(db, action, "Автор більше не має доступу до простору. Квиток повернуто")
            elif workspace.security_locked_at:
                action.status, action.result, action.claim_id = "awaiting_unlock", result, None
            else:
                if not draft_data.get("sku"):
                    result["product"]["sku"] = "AI-" + action.id[:12].upper()
                audit_context(db, user, source=provider)
                tickets.settle(db, action.reservation_id, success=True)
                action.status, action.result, action.finished_at = "succeeded", result, datetime.now(UTC).replace(tzinfo=None)
                action.message = "Чернетка готова. Перевірте всі вкладки перед збереженням"
                credit(db.connection(), workspace.id, user.id, "generated_products", "magic:" + action.id) if not user.is_guest else None
                record_audit(db, workspace.id, "ai_action", action.id, "ai_generation_completed", {"ticket": {"after": "used"}})
            db.commit()
    except asyncio.CancelledError:
        raise
    except Exception as cause:
        detail = cause.detail if isinstance(cause, HTTPException) else None
        message = (detail.get("message", "AI не завершив обробку") if isinstance(detail, dict) else str(detail)) if detail else "AI не завершив обробку. Резерв квитка повернуто"
        with SessionLocal() as db:
            action = db.get(AiAction, action_id)
            if action:
                lock_workspace(db, db.get(Workspace, action.workspace_id), allow_locked=True)
                db.refresh(action)
                if action.status == "processing" and action.claim_id == claim:
                    failure(db, action, message)
                    db.commit()
    return True


async def worker():
    import logging
    while True:
        try:
            found = await process_one()
            await asyncio.sleep(0.1 if found else 1)
        except asyncio.CancelledError:
            raise
        except Exception:
            logging.getLogger(__name__).warning("Gemini worker unavailable; will retry queued actions")
            await asyncio.sleep(3)
