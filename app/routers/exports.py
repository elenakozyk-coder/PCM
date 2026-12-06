from __future__ import annotations

from app.services.rbac import export_workspace

from datetime import datetime
import hashlib
import json
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.database.session import get_db
from app.models.saas import Connection, ExportRun, SyncLog, User, Workspace
from app.schemas.saas import Selection, SyncRequest
from app.schemas.logs import LogFilters, LogPage
from app.schemas.export_validation import ExportValidationInput
from app.services import log_history
from app.services import prom_credentials
from app.services.log_reports import build_log_report
from app.services.prom_integration import PromError, PromIntegration, safe_message
from app.services.saas_core import card_data, log_card, selected_cards
from app.services.achievements import export_credits
from app.services.error_levels import event_severity, http_severity
from app.services.saas_exports import ExportService, HEADERS, LAST_COLUMN, tabular_file
from app.services.security import cipher, current_user, fail, rate_limit, ready_workspace, require_account, require_owner

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}", tags=["Exports and logs"])


@router.post("/exports/validate")
def validate_export(payload: ExportValidationInput, workspace: Workspace = Depends(export_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    from app.services.export_validation import build_report
    from app.services.sheets_client import service_account_email
    cards = selected_cards(db, workspace.id, payload.card_ids)
    connections = list(db.scalars(select(Connection).where(Connection.workspace_id == workspace.id)))
    return build_report([{**card_data(card), "prom_product_id": card.prom_product_id} for card in cards], payload.destinations, guest=user.is_guest,
                        connections=connections, prom_configured=bool(prom_credentials.encrypted_token(db, workspace)),
                        sheets_ready=bool(service_account_email()) if "google_sheets" in payload.destinations else False)


def download(content: bytes, format: str, filename: str):
    return Response(content, media_type="text/csv; charset=utf-8" if format == "csv" else "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", headers={"Content-Disposition": f'attachment; filename="{filename}.{format}"'})


@router.post("/export/{format}")
async def export_file(format: str, payload: Selection, workspace: Workspace = Depends(export_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    if format not in {"xlsx", "csv", "prom_xlsx"}:
        fail(422, "Підтримуються XLSX та CSV")
    cards = selected_cards(db, workspace.id, payload.card_ids)
    if any(c.status not in {"confirmed", "synced"} for c in cards):
        fail(409, "Спочатку підтвердьте вибрані картки")
    snapshots = [{**card_data(c), "prom_product_id": c.prom_product_id} for c in cards]
    db.commit()
    if format == "prom_xlsx":
        from app.services.prom_files import workbook
        from app.services.prom_integration import PromError
        try:
            content = await run_in_threadpool(workbook, snapshots)
        except PromError as exc:
            fail(422, exc.message)
    else:
        content = await run_in_threadpool(tabular_file, snapshots, format)
    for card in cards:
        log_card(db, card, format, "success", "Файл експорту сформовано")
    export_credits(db, workspace, user, snapshots, format, uuid4().hex)
    db.commit()
    return download(content, "xlsx" if format == "prom_xlsx" else format, "PCM-Prom" if format == "prom_xlsx" else "sku-prim-products")


@router.get("/logs")
def logs(workspace: Workspace = Depends(export_workspace), db: Session = Depends(get_db)):
    rows = db.scalars(select(SyncLog).where(SyncLog.workspace_id == workspace.id).order_by(SyncLog.created_at.desc()).limit(200))
    return [{"id": row.id, "destination": row.destination, "status": row.status, "severity": row.severity or event_severity(row.status, row.destination), "message": row.message, "created_at": row.created_at.isoformat() + "Z", "snapshot": row.snapshot} for row in rows]


@router.get("/logs/export/{format}")
async def export_logs(format: str, filters: LogFilters = Query(), workspace: Workspace = Depends(export_workspace), db: Session = Depends(get_db)):
    if format not in {"xlsx", "csv"}:
        fail(422, "Підтримуються XLSX та CSV")
    events = log_history.export_events(db, workspace.id, filters)
    db.commit()
    return download(await run_in_threadpool(build_log_report, events, format), format, "sku-prim-log-data")


@router.get("/logs/page", response_model=LogPage)
def log_page(filters: LogFilters = Query(), workspace: Workspace = Depends(export_workspace), db: Session = Depends(get_db)):
    return log_history.page(db, workspace.id, filters)


@router.post("/connections/google_sheets/initialize")
async def initialize_sheet(workspace: Workspace = Depends(export_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    require_owner(db, workspace, user)
    connection = db.scalar(select(Connection).where(Connection.workspace_id == workspace.id, Connection.destination == "google_sheets"))
    if not connection:
        fail(409, "Спочатку збережіть підключення Google Sheets")
    config = connection.config.copy()
    db.commit()  # Release the database connection before the blocking Google API call.
    def initialize():
        from app.services.integrations.google_sheets import GoogleSheetsIntegration
        from app.services.sheets_client import execute, sheets_api
        api = sheets_api()
        title = config["worksheet"]
        metadata = execute(api.get(spreadsheetId=config["spreadsheet_id"], fields="sheets.properties.title"))
        if title not in {s["properties"]["title"] for s in metadata.get("sheets", [])}:
            execute(api.batchUpdate(spreadsheetId=config["spreadsheet_id"], body={"requests": [{"addSheet": {"properties": {"title": title}}}]}))
        cell_range = GoogleSheetsIntegration._quoted_range(title, f"A1:{LAST_COLUMN}1")
        values = execute(api.values().get(spreadsheetId=config["spreadsheet_id"], range=cell_range)).get("values", [])
        if values and values != [HEADERS]:
            fail(409, "Аркуш уже має інші заголовки. Виберіть новий аркуш")
        if not values:
            execute(api.values().update(spreadsheetId=config["spreadsheet_id"], range=cell_range, valueInputOption="RAW", body={"values": [HEADERS]}))
    try:
        await run_in_threadpool(initialize)
    except HTTPException:
        raise
    except Exception:
        fail(502, "Не вдалося ініціалізувати аркуш. Перевірте доступ service account")
    return {"status": "ok"}


@router.post("/sync")
async def sync(payload: SyncRequest, workspace: Workspace = Depends(export_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    cards = selected_cards(db, workspace.id, payload.card_ids)
    if any(c.status not in {"confirmed", "synced"} for c in cards):
        fail(409, "Спочатку підтвердьте вибрані картки")
    fingerprint = hashlib.sha256(json.dumps({"ids": sorted(set(payload.card_ids)), "destinations": sorted(set(payload.destinations)), "versions": sorted((c.id, c.version) for c in cards)}, sort_keys=True).encode()).hexdigest()
    previous = db.scalar(select(ExportRun).where(ExportRun.workspace_id == workspace.id, ExportRun.request_key == payload.request_key))
    if previous:
        if previous.fingerprint != fingerprint:
            fail(409, "Ключ операції вже використано для інших даних")
        if previous.status == "running":
            fail(409, "Операція виконується; не повторюйте надсилання")
        return previous.result
    run = ExportRun(workspace_id=workspace.id, request_key=payload.request_key, fingerprint=fingerprint)
    rate_limit(db, "sync:" + workspace.id, 30, 3600)
    db.add(run)
    db.commit()
    connections = list(db.scalars(select(Connection).where(Connection.workspace_id == workspace.id)))
    service = ExportService(connections, prom_secret=workspace.prom_api_token_encrypted)
    snapshots = [{**card_data(card), "prom_product_id": card.prom_product_id} for card in cards]
    db.commit()  # Do not hold a pooled SQL connection across external network awaits.
    results = {}
    for destination in dict.fromkeys(payload.destinations):
        try:
            from app.services.lockdown import assert_open
            db.refresh(workspace)
            assert_open(workspace)
            db.commit()
            results[destination] = await service.push(destination, snapshots)
            results[destination]["run_id"] = run.id
            results[destination]["card_ids"] = [card.id for card in cards]
            status = results[destination].get("status", "success")
            message = results[destination].get("message", "Синхронізовано")
            if status == "success":
                export_credits(db, workspace, user, snapshots, destination, run.id)
            elif status == "pending":
                results[destination]["credit_context"] = {"actor_id": user.id, "cards": [{"id": card["id"], "version": card["version"]} for card in snapshots]}
        except HTTPException as exc:
            status = "security_locked" if exc.status_code == 423 else "error"
            message = exc.detail.get("message", "Помилка API") if isinstance(exc.detail, dict) else str(exc.detail)
            results[destination] = {"status": "error", "message": message, "severity": http_severity(exc.status_code)}
        except Exception:
            status, message = "unknown", "Результат доставки невідомий. Перевірте призначення перед повторною спробою"
            results[destination] = {"status": status, "message": message}
        for card in cards:
            log_card(db, card, destination, status, message, severity=results[destination].get("severity"))
        db.commit()
    run.status, run.result = "finished", results
    db.commit()
    return results


@router.post("/sync/{run_id}/prom/status")
async def prom_status(run_id: str, workspace: Workspace = Depends(export_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    run = db.get(ExportRun, run_id)
    if not run or run.workspace_id != workspace.id or not run.result.get("prom", {}).get("import_id"):
        fail(404, "Імпорт не знайдено")
    result = run.result["prom"]
    import_id = str(result["import_id"])
    if not import_id.isdecimal() or len(import_id) > 30:
        fail(422, "Некоректний ID імпорту Prom")
    connection = db.scalar(select(Connection).where(Connection.workspace_id == workspace.id, Connection.destination == "prom"))
    if not connection or not (workspace.prom_api_token_encrypted or connection.secret):
        fail(409, "Підключіть Prom у налаштуваннях")
    rate_limit(db, "prom-status:" + workspace.id, 60, 3600)
    try:
        token = prom_credentials.read_token(db, workspace)
        db.commit()
        async with httpx.AsyncClient(follow_redirects=False, trust_env=False) as client:
            data = await PromIntegration(token).request(client, "GET", "/products/import/status/" + import_id)
    except PromError as exc:
        fail(429 if exc.http_status == 429 else 502, exc.message)
    except Exception:
        fail(502, "Prom import status could not be verified")
    state = "success" if data.get("status") == "SUCCESS" and not data.get("with_errors_count") else "error" if data.get("status") in {"PARTIAL", "FATAL"} or data.get("with_errors_count") else "pending"
    message = f"Prom: {data.get('status', 'обробка')}; створено {data.get('created', 0)}, оновлено {data.get('updated', 0)}, помилок {data.get('with_errors_count', 0)}"
    provider_errors = safe_message(data["errors"], token) if data.get("errors") else ""
    if provider_errors:
        message += "; " + safe_message(provider_errors, token)[:1500]
    updated_result = {**result, "status": state, "message": message, "provider_errors": provider_errors}
    run.result = {**run.result, "prom": updated_result}
    if state != "pending" and state != result.get("status"):
        from app.models.saas import Card
        for card in db.scalars(select(Card).where(Card.workspace_id == workspace.id, Card.id.in_(result.get("card_ids", [])))):
            log_card(db, card, "prom", state, message)
        context = result.get("credit_context")
        if state == "success" and context:
            actor = db.get(User, context["actor_id"])
            if actor:
                export_credits(db, workspace, actor, context["cards"], "prom", run.id)
    db.commit()
    return updated_result
