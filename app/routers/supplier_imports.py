from app.services.rbac import import_workspace
import csv
from datetime import UTC, datetime
from io import StringIO
import re
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, UploadFile, HTTPException
from fastapi.responses import Response
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.models.saas import User, Workspace
from app.models.supplier_import import SupplierImport, SupplierImportRow
from app.schemas.supplier_import import ImportPreviewInput, ImportStartInput, SheetsImportInput, JsonImportInput
from app.services import supplier_files
from app.services.security import current_user, fail, rate_limit, ready_workspace, require_account
from app.services.supplier_imports import ACTIVE, EDITABLE, cancel_import, detail, get_import, import_log, lock_import, lock_workspace, manage_import, overview, row_data
from app.services.supplier_mapping import prepare_preview, suggest_mapping
from app.services.supplier_reports import xlsx_report

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}/supplier-imports", tags=["Supplier imports"])


@router.post("/google-sheets", status_code=201)
def import_sheets(payload: SheetsImportInput, workspace: Workspace = Depends(import_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    from googleapiclient.errors import HttpError
    from app.models.saas import Connection
    from app.services.import_sources import sheets_snapshot, stage
    require_account(user)
    rate_limit(db, "supplier-upload:" + workspace.id, 10, 3600)
    connection = db.scalar(select(Connection).where(Connection.workspace_id == workspace.id, Connection.destination == "google_sheets"))
    if not connection or not connection.config.get("spreadsheet_id"):
        fail(409, "Збережіть підключення Google Sheets у налаштуваннях")
    config = dict(connection.config)
    db.commit()  # No database transaction is held while reading Google.
    try:
        parsed = sheets_snapshot(config, payload.header_row)
    except supplier_files.FileError as exc:
        fail(422, str(exc))
    except HttpError as exc:
        fail(429 if exc.resp.status == 429 else 502, "Google Sheets: перевірте доступ service account, ID таблиці й назву аркуша")
    except HTTPException:
        raise
    except Exception:
        fail(502, "Google Sheets недоступний. Перевірте облікові дані та мережеве з’єднання")
    # The source may have been read while access/lockdown changed.
    from app.services.rbac import require_permission
    db.refresh(workspace)
    db.refresh(user)
    if not user.is_active:
        fail(403, "Доступ користувача вимкнено")
    require_permission(db, workspace, user, "products:import")
    return stage(db, workspace, user, parsed, "Google Sheets", config["worksheet"] + ".google-sheets")


@router.post("/json", status_code=201)
def import_json(payload: JsonImportInput, workspace: Workspace = Depends(import_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    from app.services.import_sources import json_snapshot, stage
    require_account(user)
    rate_limit(db, "supplier-upload:" + workspace.id, 10, 3600)
    try:
        parsed = json_snapshot(payload.products)
    except (supplier_files.FileError, ValueError, RecursionError) as exc:
        fail(422, str(exc)[:300])
    return stage(db, workspace, user, parsed, payload.supplier_name, "products.json")


def csv_response(headers, rows, filename):
    output = StringIO(newline="")
    writer = csv.writer(output, delimiter=";")
    def safe(value):
        text = str(value) if value is not None else ""
        return "'" + text if text.lstrip().startswith(("=", "+", "-", "@")) or text.startswith(("\t", "\r", "\n")) else text
    writer.writerow([safe(value) for value in headers])
    for row in rows:
        writer.writerow([safe(value) for value in row])
    return Response(output.getvalue().encode("utf-8-sig"), media_type="text/csv", headers={"Content-Disposition": f'attachment; filename="{filename}"'})


@router.get("/template")
def template(workspace: Workspace = Depends(import_workspace), user: User = Depends(current_user)):
    require_account(user)
    return csv_response(["Артикул", "Назва", "Опис", "Ціна", "Валюта", "Штрихкод", "Категорія", "Фото"],
                        [["DEMO-001", "Приклад товару", "Замініть цей запис своїми даними", "99.50", "UAH", "0001234567890", "Приклади", ""]], "SKU-PRIM-Supplier-Template.csv")


@router.get("")
def list_imports(workspace: Workspace = Depends(import_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    jobs = db.scalars(select(SupplierImport).where(SupplierImport.workspace_id == workspace.id).order_by(SupplierImport.created_at.desc()).limit(20))
    active = db.scalar(select(SupplierImport).where(SupplierImport.workspace_id == workspace.id, SupplierImport.status.in_(ACTIVE)).limit(1))
    return {"items": [overview(job, workspace, user) for job in jobs], "active": overview(active, workspace, user) if active else None,
            "limits": {"max_bytes": supplier_files.MAX_BYTES, "max_rows": supplier_files.MAX_ROWS, "formats": ["xlsx", "csv", "xml", "yml"]}}


@router.post("", status_code=201)
def upload(file: UploadFile = File(...), supplier_name: str = Form(..., min_length=2, max_length=120),
           header_row: int = Form(1, ge=1, le=50), sheet_name: str = Form("", max_length=31),
           workspace: Workspace = Depends(import_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    supplier_name = supplier_name.strip()
    if len(supplier_name) < 2 or any(ord(char) < 32 for char in supplier_name):
        fail(422, "Вкажіть назву постачальника без керівних символів")
    rate_limit(db, "supplier-upload:" + workspace.id, 10, 3600)
    filename = re.sub(r"[\x00-\x1f\x7f]", "", (file.filename or "").replace("\\", "/").rsplit("/", 1)[-1])[:200]
    raw = file.file.read(supplier_files.MAX_BYTES + 1)
    try:
        parsed = supplier_files.parse_file(raw, filename, header_row, sheet_name.strip())
    except supplier_files.FileError as exc:
        fail(422, str(exc))
    except Exception:
        fail(422, "Не вдалося прочитати файл. Перевірте формат і цілісність даних")
    lock_workspace(db, workspace)
    count = db.scalar(select(func.count()).select_from(SupplierImport).where(SupplierImport.workspace_id == workspace.id, SupplierImport.status.in_(EDITABLE)))
    if count >= 5:
        fail(409, "Залишилось 5 незавершених файлів. Видаліть зайву чернетку з історії імпорту")
    job = SupplierImport(workspace_id=workspace.id, user_id=user.id, supplier_name=supplier_name, filename=filename,
                         source_note=parsed.note, columns=parsed.columns, mapping=suggest_mapping(parsed.columns), total=len(parsed.rows))
    db.add(job)
    db.flush()
    values = [{"import_id": job.id, "row_number": row.number, "raw": row.values, "source_errors": row.errors} for row in parsed.rows]
    for offset in range(0, len(values), 500):
        db.execute(SupplierImportRow.__table__.insert(), values[offset:offset + 500])
    db.commit()
    return detail(job, workspace, user)


@router.get("/{import_id}")
def get_detail(import_id: str, workspace: Workspace = Depends(import_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    return detail(get_import(db, workspace.id, import_id), workspace, user)


@router.get("/{import_id}/rows")
def rows(import_id: str, errors_only: bool = False, offset: int = 0, limit: int = 20,
         workspace: Workspace = Depends(import_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    get_import(db, workspace.id, import_id)
    if offset < 0 or not 1 <= limit <= 100:
        fail(422, "Некоректна сторінка рядків")
    query = select(SupplierImportRow).where(SupplierImportRow.import_id == import_id)
    if errors_only:
        query = query.where(SupplierImportRow.status == "error")
    count = db.scalar(select(func.count()).select_from(query.subquery()))
    return {"items": [row_data(row) for row in db.scalars(query.order_by(SupplierImportRow.row_number).offset(offset).limit(limit))], "total": count}


@router.post("/{import_id}/preview")
def preview(import_id: str, payload: ImportPreviewInput, workspace: Workspace = Depends(import_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    job = get_import(db, workspace.id, import_id)
    manage_import(job, workspace, user)
    rate_limit(db, "supplier-preview:" + workspace.id, 60, 3600)
    lock_import(db, job)
    if job.status not in EDITABLE:
        fail(409, "Цей імпорт уже запущено; зіставлення змінити не можна")
    prepare_preview(db, workspace.id, job, payload)
    job.updated_at = datetime.now(UTC).replace(tzinfo=None)
    db.commit()
    return detail(job, workspace, user)


@router.post("/{import_id}/start")
def start(import_id: str, payload: ImportStartInput, workspace: Workspace = Depends(import_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    lock_workspace(db, workspace)
    job = get_import(db, workspace.id, import_id)
    manage_import(job, workspace, user)
    lock_import(db, job)
    if job.request_key:
        if job.request_key != payload.request_key or job.revision != payload.revision or job.summary.get("skip_invalid", True) != payload.skip_invalid:
            fail(409, "Імпорт уже прийнято. Перевірте його збережений стан")
        return detail(job, workspace, user)
    if job.status != "ready" or job.revision != payload.revision:
        fail(409, "Спочатку перевірте файл; його версія могла змінитися")
    summary = job.summary
    if not summary.get("create", 0) + summary.get("update", 0):
        fail(409, "Немає коректних рядків для імпорту")
    if summary.get("error", 0) and not payload.skip_invalid:
        fail(409, "Виправте помилки або дозвольте імпорт лише коректних рядків")
    if summary.get("create", 0) > overview(job, workspace, user)["sku_remaining"]:
        fail(409, "Нові товари перевищують доступний ліміт SKU. Зменште файл або змініть тариф")
    if db.scalar(select(SupplierImport.id).where(SupplierImport.workspace_id == workspace.id, SupplierImport.status.in_(ACTIVE))):
        fail(409, "У просторі вже виконується інший імпорт")
    if db.scalar(select(SupplierImport.id).where(SupplierImport.workspace_id == workspace.id, SupplierImport.request_key == payload.request_key)):
        fail(409, "Ключ запиту вже використано для іншого імпорту")
    job.request_key, job.status, job.updated_at = payload.request_key, "queued", datetime.now(UTC).replace(tzinfo=None)
    job.summary = {**summary, "skip_invalid": payload.skip_invalid}
    job.errors, job.skipped = summary.get("error", 0), summary.get("skip", 0)
    job.done = job.errors + job.skipped
    for row in db.scalars(select(SupplierImportRow).where(SupplierImportRow.import_id == job.id, SupplierImportRow.status.in_(["error", "skipped"]))):
        import_log(db, job, row, row.status, row.message)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        fail(409, "Операцію вже прийнято; перевірте її стан")
    return detail(job, workspace, user)


@router.post("/{import_id}/cancel")
def cancel(import_id: str, workspace: Workspace = Depends(import_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    lock_workspace(db, workspace)
    job = get_import(db, workspace.id, import_id)
    manage_import(job, workspace, user)
    lock_import(db, job)
    if job.status in ACTIVE:
        cancel_import(db, job)
        db.commit()
    return detail(job, workspace, user)


@router.delete("/{import_id}")
def remove(import_id: str, workspace: Workspace = Depends(import_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    lock_workspace(db, workspace)
    job = get_import(db, workspace.id, import_id)
    manage_import(job, workspace, user)
    lock_import(db, job)
    if job.status in ACTIVE:
        fail(409, "Спочатку зупиніть імпорт")
    db.execute(delete(SupplierImportRow).where(SupplierImportRow.import_id == job.id))
    db.delete(job)
    db.commit()
    return {"status": "ok"}


@router.get("/{import_id}/report")
def report(import_id: str, errors_only: bool = False, format: Literal["csv", "xlsx"] = "csv", workspace: Workspace = Depends(import_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_account(user)
    job = get_import(db, workspace.id, import_id)
    query = select(SupplierImportRow).where(SupplierImportRow.import_id == job.id).order_by(SupplierImportRow.row_number)
    if errors_only:
        query = query.where(SupplierImportRow.status == "error")
    output = ([*row.raw, row.row_number, row.status, row.message] for row in db.scalars(query))
    headers = [*[column["label"] for column in job.columns], "Запис джерела", "Результат імпорту", "Примітки / Помилки"]
    if format == "xlsx":
        return Response(xlsx_report(headers, output), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        headers={"Content-Disposition": f'attachment; filename="SKU-PRIM-Import-{job.id}.xlsx"'})
    return csv_response(headers, output, f"SKU-PRIM-Import-{job.id}.csv")
