from __future__ import annotations

import asyncio
import json
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, Request, UploadFile
from fastapi.responses import StreamingResponse
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.config import settings
from app.database.session import SessionLocal, get_db
from app.models.saas import Batch, BatchItem, User, Workspace
from app.routers.workspaces import PRIVATE_DIR
from app.schemas.saas import GenerationOptions
from app.schemas.copilot import CopilotCapabilities, CopilotInput, CopilotResponse
from app.schemas.generation import GenerationCapabilities
from app.services.ai.product_generation import GenerationError, MAX_IMAGE_BYTES, normalize_image
from app.services.generation_provider import capabilities, validate_generation_request, ensure_provider as ensure_generation_provider
from app.services import tickets
from app.services import copilot as assistant
from app.services.ai.anthropic_client import ensure_provider
from app.services.security import current_user, fail, rate_limit, ready_workspace
from app.services.rbac import write_workspace
from app.services.saas_core import lock_workspace
from app.services.ai import workspace_provider

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}", tags=["AI generation and copilot"])


@router.get("/generation/capabilities", response_model=GenerationCapabilities)
def generation_capabilities(workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    with workspace_provider.use(workspace_provider.resolve(db, workspace.id)):
        return capabilities(is_guest=user.is_guest)


@router.post("/batches")
async def create_batch(request: Request, files: list[UploadFile] = File(...), options: str = Form(default='{"fields":["title","description"]}'), workspace: Workspace = Depends(write_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    paths = []
    try:
        try:
            parsed = GenerationOptions.model_validate_json(options)
        except ValueError:
            fail(422, "Некоректні параметри генерації")
        provider_config = workspace_provider.resolve(db, workspace.id)
        with workspace_provider.use(provider_config):
            ensure_generation_provider()
        if not settings.run_workers:
            fail(503, "Обробник AI-завдань вимкнено. Зверніться до адміністратора")
        if not 1 <= len(files) <= settings.max_batch_images:
            fail(422, f"Виберіть від 1 до {settings.max_batch_images} фото")
        if user.is_guest and len(files) > 5:
            fail(403, "У пробному режимі доступно до 5 фото за один запуск")
        rate_limit(db, "batch:" + (request.client.host if user.is_guest else workspace.id), 5 if user.is_guest else 30, 3600)
        active = db.scalar(select(func.count()).select_from(Batch).where(Batch.workspace_id == workspace.id, Batch.status.in_(["queued", "processing"])))
        if active >= 3:
            fail(429, "Дочекайтесь завершення поточних пакетів")
        # Validate a manual task once for the whole batch, before storing images.
        db.commit()
        with workspace_provider.use(provider_config):
            await validate_generation_request(parsed)
        PRIVATE_DIR.mkdir(parents=True, exist_ok=True)
        workspace_id, user_id = workspace.id, user.id
        db.commit()  # Image decoding and disk writes must not hold a pooled SQL connection.
        entries = []
        for file in files:
            try:
                image = await run_in_threadpool(normalize_image, await file.read(MAX_IMAGE_BYTES + 1))
            except GenerationError as exc:
                fail(exc.status, exc.message)
            filename = uuid4().hex + ".jpg"
            path = PRIVATE_DIR / filename
            await run_in_threadpool(path.write_bytes, image)
            paths.append(path)
            entries.append({"filename": Path(file.filename or "Фото").name[:255], "image_path": filename})
        batch = Batch(workspace_id=workspace_id, user_id=user_id, total=len(files), options={**parsed.model_dump(), **provider_config["metadata"]})
        db.add(batch)
        db.flush()
        for entry in entries:
            item = BatchItem(batch_id=batch.id, **entry)
            db.add(item); db.flush()
            item.ticket_reservation_id = tickets.reserve(db, workspace, user, "batch:" + item.id).id
        db.commit()
        return {"batch_id": batch.id, "total": batch.total}
    except BaseException:
        db.rollback()
        for path in paths:
            path.unlink(missing_ok=True)
        raise
    finally:
        for file in files:
            await file.close()


def batch_state(db: Session, workspace_id: str, batch_id: str):
    batch = db.get(Batch, batch_id)
    if not batch or batch.workspace_id != workspace_id:
        fail(404, "Пакет не знайдено")
    items = db.scalars(select(BatchItem).where(BatchItem.batch_id == batch.id))
    return {"id": batch.id, "status": batch.status, "total": batch.total, "done": batch.done, "errors": batch.errors, "items": [{"id": i.id, "filename": i.filename, "status": i.status, "message": i.message, "card_id": i.card_id} for i in items]}


@router.get("/batches/{batch_id}")
def get_batch(batch_id: str, workspace: Workspace = Depends(ready_workspace), db: Session = Depends(get_db)):
    return batch_state(db, workspace.id, batch_id)


@router.get("/batches/{batch_id}/events")
async def events(batch_id: str, request: Request, workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    batch_state(db, workspace.id, batch_id)
    user_id, workspace_id, session_id = user.id, workspace.id, request.state.session_id
    db.commit()
    async def stream():
        from datetime import UTC, datetime
        from app.models.saas import LoginSession
        for _ in range(1800):
            if await request.is_disconnected():
                break
            with SessionLocal() as session:
                active = session.get(LoginSession, session_id)
                if not active or active.revoked or active.expires_at <= datetime.now(UTC).replace(tzinfo=None):
                    yield 'event: expired\ndata: {}\n\n'
                    break
                current_workspace = session.get(Workspace, workspace_id)
                if current_workspace and current_workspace.security_locked_at:
                    yield "event: security_locked\ndata: " + json.dumps({"workspace_id": workspace_id, "incident_id": current_workspace.security_incident_id}) + "\n\n"
                    break
                data = batch_state(session, workspace_id, batch_id)
            yield "data: " + json.dumps(data, ensure_ascii=False) + "\n\n"
            if data["status"] in {"completed", "cancelled"}:
                break
            await asyncio.sleep(1)
    return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.post("/batches/{batch_id}/cancel")
def cancel_batch(batch_id: str, workspace: Workspace = Depends(write_workspace), db: Session = Depends(get_db)):
    lock_workspace(db, workspace)
    batch_state(db, workspace.id, batch_id)
    batch = db.get(Batch, batch_id)
    if batch.status not in {"completed", "cancelled"}:
        pending_items = list(db.scalars(select(BatchItem).where(BatchItem.batch_id == batch_id, BatchItem.status.in_(["queued", "processing"]))))
        queued_paths = [item.image_path for item in pending_items if item.status == "queued"]
        for item in pending_items:
            if item.ticket_reservation_id:
                tickets.settle(db, item.ticket_reservation_id, success=False)
        batch.status = "cancelled"
        db.execute(update(BatchItem).where(BatchItem.batch_id == batch_id, BatchItem.status.in_(["queued", "processing"])).values(status="cancelled", message="Скасовано користувачем"))
        db.commit()
        for filename in queued_paths:
            (PRIVATE_DIR / Path(filename).name).unlink(missing_ok=True)
    return {"status": batch.status}


@router.get("/copilot/capabilities", response_model=CopilotCapabilities)
def copilot_capabilities(workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user)):
    return assistant.capabilities(is_guest=user.is_guest, mcp_enabled=workspace.mcp_enabled)


@router.post("/copilot", response_model=CopilotResponse | None)
async def chat(payload: CopilotInput, request: Request, workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    status = assistant.capabilities(is_guest=user.is_guest, mcp_enabled=workspace.mcp_enabled)
    local = assistant.resolve_local_command(payload.message)
    identity = request.client.host if user.is_guest else user.id
    rate_limit(db, "copilot_commands:" + identity, 120 if user.is_guest else 600, 3600)
    if local is None and not payload.local_only and status.mode == "claude":
        rate_limit(db, "copilot:" + identity, 10 if user.is_guest else 60, 3600)
    is_guest = user.is_guest
    db.commit()  # No pooled SQL connection is held during an external AI call.
    if payload.local_only and local is None:
        return None
    return await assistant.respond(payload, local=local, mode=status.mode, is_guest=is_guest)
