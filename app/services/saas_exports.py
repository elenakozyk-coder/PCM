from __future__ import annotations

from datetime import datetime
import csv
from io import BytesIO, StringIO
import json
from typing import Protocol
from xml.etree.ElementTree import Element, SubElement, tostring

import httpx
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from starlette.concurrency import run_in_threadpool

from app.models.saas import Card, Connection
from app.services.integrations.google_sheets import GoogleSheetsIntegration
from app.services.security import cipher, fail
from app.services.sheets_client import execute, sheets_api

HEADERS = ["Артикул", "Штрих код", "Наименование", "Высота шт., см", "Ширина шт., см", "Длина шт., см", "Вес шт. кг.", "Примітки / Помилки", "Статус", "Напрямок", "Час", "Опис", "Ціна", "Валюта", "Категорія", "Атрибути", "Фото"]
HEADERS += ["Переклади", "SEO-теги", "Маркетплейси", "PCM формат"]
LAST_COLUMN = get_column_letter(len(HEADERS))


def rows_for(cards: list[dict], codec="pcm-v2") -> list[list]:
    def scalar(card, key):
        return "" if card.get(key) is None else card[key]
    def document(card, key, default):
        return json.dumps(card.get(key, default), ensure_ascii=False, allow_nan=False)
    return [[c.get("sku", ""), c.get("barcode", ""), c.get("title", ""),
        *(scalar(c, key) for key in ("height_cm", "width_cm", "length_cm", "weight_kg")),
        c.get("notes", ""), c.get("status", "draft"), c.get("destination", "catalog"), c.get("time", ""),
        c.get("description", ""), scalar(c, "price"), c.get("currency", ""), c.get("category", ""),
        document(c, "attributes", {}), document(c, "image_urls", []), document(c, "translations", {}),
        document(c, "seo_tags", []), document(c, "marketplaces", {}), codec] for c in cards]


def tabular_file(cards: list[dict], format: str = "xlsx") -> bytes:
    rows = rows_for(cards, "pcm-v2-csv" if format == "csv" else "pcm-v2")
    if any(len(str(cell)) > 32767 for row in rows for cell in row):
        fail(422, "Поле перевищує розмір комірки Excel")
    if format == "csv":
        stream = StringIO(newline="")
        writer = csv.writer(stream)
        writer.writerow(HEADERS)
        for row in rows:
            writer.writerow(["'" + str(v) if str(v).lstrip().startswith(("=", "+", "-", "@")) or str(v).startswith(("'", "\t", "\r", "\n")) else v for v in row])
        return stream.getvalue().encode("utf-8-sig")
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Лог дані"
    sheet.append(HEADERS)
    for cell in sheet[1]:
        cell.font = Font(color="FFFFFF", bold=True)
        cell.fill = PatternFill("solid", fgColor="0F766E")
    for index, row in enumerate(rows, 2):
        sheet.append(row)
        status = cards[index - 2].get("status", "draft")
        color = "DCFCE7" if status in {"success", "synced", "confirmed"} else "FEF3C7" if status in {"error", "missing", "unknown", "interrupted"} else "F1F5F9"
        for cell in sheet[index]:
            if isinstance(cell.value, str):
                cell.data_type = "s"
            cell.fill = PatternFill("solid", fgColor=color)
            cell.alignment = Alignment(vertical="top", wrap_text=True)
        sheet.row_dimensions[index].height = 45
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = sheet.dimensions
    for col in (get_column_letter(i) for i in range(1, len(HEADERS) + 1)):
        sheet.column_dimensions[col].width = 24 if col not in "CHLPQ" else 48
    output = BytesIO()
    workbook.save(output)
    workbook.close()
    return output.getvalue()


class BatchExportAdapter(Protocol):
    async def push(self, cards: list[dict]) -> dict: ...


class SheetsAdapter:
    def __init__(self, connection: Connection):
        self.config = connection.config.copy()

    def append(self, cards: list[dict]) -> dict:
        api = sheets_api()
        spreadsheet_id = self.config["spreadsheet_id"]
        worksheet = self.config.get("worksheet", "Products")
        header_range = GoogleSheetsIntegration._quoted_range(worksheet, f"A1:{LAST_COLUMN}1")
        # Require an initialized sheet instead of racing concurrent header creation.
        existing = execute(api.values().get(spreadsheetId=spreadsheet_id, range=header_range)).get("values", [])
        if existing != [HEADERS]:
            fail(409, "Заголовки Google Sheets не збігаються. Ініціалізуйте аркуш у налаштуваннях")
        rows = rows_for(cards)
        if any(len(str(cell)) > 32767 for row in rows for cell in row):
            fail(422, "Поле перевищує розмір табличної комірки; розділіть характеристики")
        result = execute(api.values().append(spreadsheetId=spreadsheet_id, range=GoogleSheetsIntegration._quoted_range(worksheet, f"A:{LAST_COLUMN}"), valueInputOption="RAW", insertDataOption="INSERT_ROWS", body={"values": rows, "majorDimension": "ROWS"}))
        if result.get("updates", {}).get("updatedRows") != len(cards):
            return {"status": "unknown", "message": "Google Sheets не підтвердив кількість записаних рядків. Перевірте таблицю перед повтором"}
        return {"status": "success", "range": result.get("updates", {}).get("updatedRange"), "rows": result.get("updates", {}).get("updatedRows", 0)}

    async def push(self, cards):
        return await run_in_threadpool(self.append, cards)


class PromAdapter:
    def __init__(self, connection: Connection, prom_secret: str | None = None):
        self.secret = prom_secret or connection.secret

    async def push(self, cards):
        try:
            token = cipher().decrypt(self.secret.encode()).decode() if self.secret else ""
        except Exception:
            fail(409, "Повторно збережіть токен Prom у налаштуваннях підключення")
        if not token:
            fail(409, "Вкажіть API-токен Prom")
        from app.services.prom_files import push
        from app.services.prom_integration import PromError
        try:
            return await push(token, cards)
        except PromError as exc:
            if exc.status == "unknown":
                return {"status": "unknown", "message": exc.message}
            fail(429 if exc.http_status == 429 else 422 if exc.http_status is None else 502, exc.message)


class ExportService:
    def __init__(self, connections: list[Connection], prom_secret: str | None = None):
        self.adapters = {c.destination: SheetsAdapter(c) if c.destination == "google_sheets" else PromAdapter(c, prom_secret) for c in connections if c.destination in {"google_sheets", "prom"}}

    async def push(self, destination: str, cards: list[dict]) -> dict:
        adapter = self.adapters.get(destination)
        if not adapter:
            fail(409, f"Спочатку підключіть {destination} у налаштуваннях")
        return await adapter.push(cards)
