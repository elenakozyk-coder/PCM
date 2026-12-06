from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path
import logging

from fastapi import HTTPException
from sqlalchemy import delete, or_, select, update

from app.config import PROJECT_ROOT, settings
from app.database.session import SessionLocal
from app.models.saas import AuthChallenge, Batch, BatchItem, Card, Connection, ExportRun, LoginSession, Membership, RateBucket, SyncLog, User, Workspace
from app.schemas.saas import CardInput, GenerationOptions
from app.services.generation_provider import generate_card
from app.services import tickets
from app.models.ai_economy import AiAction, ProductAsset, TicketPackRequest, TicketPeriod, TicketReservation, TicketWallet
from app.models.omnichannel import PromImport, XmlFeed
from app.services.saas_core import lock_workspace, log_card, reserve_cards
from app.services.supplier_imports import expired_cleanup
from app.services.product_lifecycle import audit_context
from app.services.trash import purge_expired_trash

logger = logging.getLogger(__name__)
PRIVATE_DIR = PROJECT_ROOT / ".runtime" / "images"


async def process_one() -> bool:
    now = datetime.now(UTC).replace(tzinfo=None)
    with SessionLocal() as db:
        # Lease expired work rather than resetting all workers' active items on boot.
        item = db.scalar(select(BatchItem).join(Batch).join(Workspace, Workspace.id == Batch.workspace_id).where(Workspace.security_locked_at.is_(None), Batch.status.in_(["queued", "processing"]), or_(BatchItem.status == "queued", (BatchItem.status == "processing") & (BatchItem.claimed_at < now - timedelta(minutes=5)))).order_by(Batch.created_at, BatchItem.id).limit(1))
        if not item:
            return False
        batch = db.get(Batch, item.batch_id)
        lock_workspace(db, db.get(Workspace, batch.workspace_id))
        db.refresh(item); db.refresh(batch)
        if batch.status not in {"queued", "processing"} or item.status not in {"queued", "processing"}:
            return True
        if item.status == "processing" and item.claimed_at and item.claimed_at >= now - timedelta(minutes=5):
            return True
        previous_status, previous_claim = item.status, item.claimed_at
        changed = db.execute(update(BatchItem).where(BatchItem.id == item.id, BatchItem.status == previous_status, BatchItem.claimed_at == previous_claim).values(status="processing", claimed_at=now))
        if changed.rowcount != 1:
            db.rollback()
            return True
        batch = db.get(Batch, item.batch_id)
        if not item.ticket_reservation_id:
            try:
                item.ticket_reservation_id = tickets.reserve(db, db.get(Workspace, batch.workspace_id), db.get(User, batch.user_id), "batch:" + item.id).id
            except HTTPException as cause:
                item.status, item.message = "error", str(cause.detail.get("message", "Недостатньо AI-квитків")) if isinstance(cause.detail, dict) else str(cause.detail)
                batch.done, batch.errors = batch.done + 1, batch.errors + 1
                if batch.done >= batch.total:
                    batch.status = "completed"
                db.commit()
                return True
        batch.status = "processing"
        item_id, batch_id, filename, options = item.id, batch.id, item.image_path, batch.options
        staged = item.staged_result
        db.commit()
    card_id, message = None, ""
    try:
        if staged:
            result = CardInput.model_validate(staged)
        else:
            image = (PRIVATE_DIR / Path(filename).name).read_bytes()
            from app.services.ai import workspace_provider
            with SessionLocal() as credentials_db:
                config = workspace_provider.resolve(credentials_db, batch.workspace_id, options)
            with workspace_provider.use(config):
                result = await asyncio.wait_for(generate_card(image, GenerationOptions.model_validate({k: v for k, v in options.items() if not k.startswith("_")}), "AI-" + item_id[:12].upper()), timeout=180)
        with SessionLocal() as db:
            batch, item = db.get(Batch, batch_id), db.get(BatchItem, item_id)
            user, workspace = db.get(User, batch.user_id), db.get(Workspace, batch.workspace_id)
            member = db.scalar(select(Membership).where(Membership.workspace_id == workspace.id, Membership.user_id == batch.user_id))
            if not user or not user.is_active or not member or member.role not in {"owner", "admin", "manager"} or (user.expires_at and user.expires_at <= datetime.now(UTC).replace(tzinfo=None)) or batch.status == "cancelled":
                raise HTTPException(403, "Завдання скасовано або пробний простір завершено")
            audit_context(db, user, source="ai_generation")
            # Lease owner must still match before committing the result.
            if item.status != "processing" or item.claimed_at != now:
                return True
            lock_workspace(db, workspace, allow_locked=True)
            if workspace.security_locked_at:
                # A provider call already dispatched cannot be recalled. Keep
                # the validated result private and resume without a second paid call.
                item.staged_result, item.status, item.claimed_at = result.model_dump(mode="json"), "queued", None
                db.commit()
                return True
            reserve_cards(db, workspace, user)
            item.staged_result = None
            card = Card(workspace_id=workspace.id, image_path=filename, **result.model_dump())
            db.add(card)
            db.flush()
            card_id = card.id
            log_card(db, card, "ai", "success", "AI-картку згенеровано; потрібна перевірка людиною")
            saved = db.execute(update(BatchItem).where(BatchItem.id == item_id, BatchItem.status == "processing", BatchItem.claimed_at == now).values(card_id=card.id, status="success"))
            if saved.rowcount != 1:
                db.rollback()
                return True
            db.execute(update(Batch).where(Batch.id == batch.id).values(done=Batch.done + 1))
            tickets.settle(db, item.ticket_reservation_id, success=True)
            db.commit()
    except asyncio.CancelledError:
        # Leave the lease recoverable by another worker after expiry.
        raise
    except Exception as exc:
        message = str(exc.detail) if isinstance(exc, HTTPException) else "AI не відповів вчасно. Спробуйте ще раз" if isinstance(exc, TimeoutError) else "AI не завершив обробку. Спробуйте ще раз"
        with SessionLocal() as db:
            batch, item = db.get(Batch, batch_id), db.get(BatchItem, item_id)
            if item and batch:
                lock_workspace(db, db.get(Workspace, batch.workspace_id), allow_locked=True)
                db.refresh(item); db.refresh(batch)
                changed = db.execute(update(BatchItem).where(BatchItem.id == item_id, BatchItem.status == "processing", BatchItem.claimed_at == now).values(status="error", message=message[:2000]))
                if changed.rowcount != 1:
                    db.rollback()
                    return True
                db.execute(update(Batch).where(Batch.id == batch.id).values(done=Batch.done + 1, errors=Batch.errors + 1))
                if item.ticket_reservation_id:
                    tickets.settle(db, item.ticket_reservation_id, success=False)
                db.add(SyncLog(workspace_id=batch.workspace_id, destination="ai", status="error", message=message[:2000], snapshot={"sku": "AI-" + item_id[:12].upper(), "title": item.filename}))
                db.commit()
        (PRIVATE_DIR / Path(filename).name).unlink(missing_ok=True)
    with SessionLocal() as db:
        batch = db.get(Batch, batch_id)
        if batch and batch.done >= batch.total and batch.status != "cancelled":
            batch.status = "completed"
            db.commit()
    return True


def cleanup_expired():
    with SessionLocal() as db:
        expired = list(db.scalars(select(User.id).where(User.is_guest.is_(True), User.expires_at < datetime.now(UTC).replace(tzinfo=None) - timedelta(minutes=10))))
        for user_id in expired:
            workspaces = list(db.scalars(select(Workspace.id).where(Workspace.owner_id == user_id)))
            batch_ids = list(db.scalars(select(Batch.id).where(Batch.workspace_id.in_(workspaces))))
            files = list(db.scalars(select(Card.image_path).where(Card.workspace_id.in_(workspaces), Card.image_path.is_not(None)).execution_options(include_deleted=True)))
            files.extend(db.scalars(select(BatchItem.image_path).where(BatchItem.batch_id.in_(batch_ids))))
            files.extend(db.scalars(select(ProductAsset.filename).where(ProductAsset.workspace_id.in_(workspaces))))
            for model in (PromImport, XmlFeed, AiAction, TicketPackRequest, TicketReservation, TicketWallet, TicketPeriod, ProductAsset):
                db.execute(delete(model).where(model.workspace_id.in_(workspaces)))
            from app.services.inventory import purge_workspace_inventory
            purge_workspace_inventory(db, workspaces)
            db.execute(delete(BatchItem).where(BatchItem.batch_id.in_(batch_ids)))
            for model in (Batch, Connection, ExportRun, SyncLog, Card, Membership):
                db.execute(delete(model).where(model.workspace_id.in_(workspaces)).execution_options(workspace_expiry=True))
            db.execute(delete(Workspace).where(Workspace.id.in_(workspaces)))
            db.execute(delete(LoginSession).where(LoginSession.user_id == user_id))
            db.execute(delete(User).where(User.id == user_id))
            db.commit()
            for filename in set(files):
                if filename:
                    (PRIVATE_DIR / Path(filename).name).unlink(missing_ok=True)
        for model, column in ((AuthChallenge, AuthChallenge.expires_at), (RateBucket, RateBucket.reset_at), (LoginSession, LoginSession.expires_at)):
            db.execute(delete(model).where(column < datetime.now(UTC).replace(tzinfo=None) - timedelta(days=1)))
        expired_cleanup(db)
        db.commit()
        purge_expired_trash(db, PRIVATE_DIR)
        from app.services.product_assets import cleanup_assets
        cleanup_assets(db)


async def worker():
    while True:
        try:
            found = await process_one()
            if not found:
                await asyncio.sleep(1)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Queue worker failed")
            await asyncio.sleep(3)


async def janitor():
    while True:
        try:
            await asyncio.to_thread(cleanup_expired)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Guest cleanup failed")
        await asyncio.sleep(300)
