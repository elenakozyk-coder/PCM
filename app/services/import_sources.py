"""Snapshots from remote sources enter the same reviewed, tenant-scoped import queue."""
import json

from sqlalchemy import func, select

from app.models.supplier_import import SupplierImport, SupplierImportRow
from app.services import supplier_files
from app.services.supplier_imports import EDITABLE, detail, lock_workspace
from app.services.supplier_mapping import suggest_mapping
from app.services.security import fail


def stage(db, workspace, user, parsed, supplier_name, filename):
    lock_workspace(db, workspace)
    count = db.scalar(select(func.count()).select_from(SupplierImport).where(
        SupplierImport.workspace_id == workspace.id, SupplierImport.status.in_(EDITABLE)))
    if count >= 5:
        fail(409, "Залишилось 5 незавершених імпортів. Видаліть зайву чернетку")
    job = SupplierImport(workspace_id=workspace.id, user_id=user.id, supplier_name=supplier_name,
        filename=filename, source_note=parsed.note, columns=parsed.columns,
        mapping=suggest_mapping(parsed.columns), total=len(parsed.rows))
    db.add(job)
    db.flush()
    values = [{"import_id": job.id, "row_number": row.number, "raw": row.values, "source_errors": row.errors} for row in parsed.rows]
    for offset in range(0, len(values), 500):
        db.execute(SupplierImportRow.__table__.insert(), values[offset:offset + 500])
    db.commit()
    return detail(job, workspace, user)


def sheets_snapshot(config, header_row):
    from app.services.integrations.google_sheets import GoogleSheetsIntegration
    from app.services.sheets_client import execute, sheets_api
    from openpyxl.utils import get_column_letter
    api = sheets_api()
    metadata = execute(api.get(spreadsheetId=config["spreadsheet_id"], fields="sheets.properties"))
    sheet = next((s["properties"] for s in metadata.get("sheets", []) if s.get("properties", {}).get("title") == config["worksheet"]), None)
    if not sheet:
        raise supplier_files.FileError("Аркуш Google Sheets не знайдено")
    dimensions = sheet.get("gridProperties", {})
    row_count, column_count = dimensions.get("rowCount", 0), dimensions.get("columnCount", 0)
    if not isinstance(row_count, int) or not isinstance(column_count, int) or row_count <= 0 or column_count <= 0:
        raise supplier_files.FileError("Google Sheets не повернув розміри аркуша")
    if row_count > supplier_files.MAX_ROWS + header_row or column_count > supplier_files.MAX_COLUMNS:
        raise supplier_files.FileError("Аркуш перевищує 30 000 рядків даних або 512 колонок. Приберіть зайві, зокрема порожні, рядки/колонки")
    last_row = supplier_files.MAX_ROWS + header_row
    last_column = get_column_letter(column_count)
    # Formatted values preserve zero-padded identifiers. Decimal parsing handles UA locales.
    # Read one excess row/column to reject overflow, never silently truncate a sheet.
    records = []
    characters, cells = 0, 0
    for start in range(header_row, row_count + 1, 2000):
        end = min(start + 1999, row_count)
        data = execute(api.values().get(spreadsheetId=config["spreadsheet_id"],
            range=GoogleSheetsIntegration._quoted_range(config["worksheet"], f"A{start}:{last_column}{end}"),
            valueRenderOption="FORMATTED_VALUE", majorDimension="ROWS"))
        values = data.get("values", [])
        if not isinstance(values, list) or any(not isinstance(row, list) for row in values):
            raise supplier_files.FileError("Google Sheets повернув некоректну таблицю")
        if len(values) > end - start + 1:
            raise supplier_files.FileError("Google Sheets повернув забагато рядків")
        records.extend((start + i, row, {}) for i, row in enumerate(values))
        # Empty chunks cannot prove later rows are empty. Always inspect the bounded range.
        cells += sum(len(row) for row in values)
        characters += sum(len(str(value)) for row in values for value in row)
        if cells > supplier_files.MAX_CELLS or characters > supplier_files.MAX_TEXT:
            raise supplier_files.FileError("Забагато комірок Google Sheets; розділіть дані")
    if any(number > last_row and any(str(v).strip() for v in row) for number, row, _ in records):
        raise supplier_files.FileError("Google Sheets перевищує межу 30 000 товарів")
    return supplier_files.collect(records, header_row, "Google Sheets · збережений знімок; повторне читання — новий імпорт")


def json_snapshot(products):
    from app.schemas.saas import CardInput
    allowed = set(CardInput.model_fields)
    headers = list(CardInput.model_fields)
    records = [(1, headers, {})]
    for number, product in enumerate(products, 2):
        if set(product) - allowed - {"id", "workspace_id", "version", "status", "prom_product_id", "created_at", "updated_at", "image_url", "source", "origin"}:
            fail(422, f"Запис {number}: невідомі поля; використайте універсальний формат PCM")
        row = []
        for key in headers:
            value = product.get(key, "")
            row.append(json.dumps(value, ensure_ascii=False, allow_nan=False) if isinstance(value, (dict, list)) else "" if value is None else value)
        records.append((number, row, {}))
    return supplier_files.collect(records, 1, "Universal JSON API · потрібні зіставлення, перевірка та підтвердження")
