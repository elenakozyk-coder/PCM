"""Operational reports keep historical product snapshots and delivery outcomes intact."""
import csv
from datetime import timezone
from decimal import Decimal, InvalidOperation
from io import BytesIO, StringIO
import math
import re

from openpyxl import Workbook
from openpyxl.formatting.rule import FormulaRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from app.schemas.logs import LogEvent
from app.services.security import fail

LOG_HEADERS = ["Артикул", "Штрихкод", "Назва", "Висота (см)", "Ширина (см)", "Довжина (см)", "Вага (кг)", "Примітки / Помилки", "Статус", "Канал", "Час (UTC)", "ID події"]
STATUS_LABELS = {
    "security_locked": "Security lockdown",
    "success": "Успішно", "confirmed": "Підтверджено", "synced": "Синхронізовано", "completed": "Завершено",
    "error": "Помилка", "missing": "Неповні дані", "unknown": "Доставка невідома", "interrupted": "Перервано",
    "pending": "В обробці", "queued": "У черзі", "processing": "Обробка", "draft": "На перевірці", "cancelled": "Скасовано",
    "skipped": "Пропущено",
}
CHANNEL_LABELS = {"catalog": "Каталог", "review": "Перевірка", "ai": "AI-генерація", "xlsx": "Excel", "csv": "CSV", "google_sheets": "Google Sheets", "prom": "Prom.ua YML", "prom_api": "Prom.ua API", "prom_stock": "Prom.ua · залишки", "supplier_import": "Імпорт постачальника", "subscription": "Підписка"}
COLORS = {"success": "DCFCE7", "attention": "FEF3C7", "pending": "F1F5F9"}
SEVERITY_COLORS = {"critical": "FEE2E2", "security": "000000"}
_ILLEGAL_XML = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")


def text(value) -> str:
    value = _ILLEGAL_XML.sub("", "" if value is None else str(value))
    if len(value) > 32767:
        fail(422, "Поле журналу перевищує розмір комірки Excel")
    return value


def number(value):
    if value is None or value == "":
        return None
    try:
        result = Decimal(str(value))
        return result if result.is_finite() else text(value)
    except InvalidOperation:
        return text(value)


def report_row(event: LogEvent) -> list:
    card = event.snapshot
    return [
        text(card.get("sku")), text(card.get("barcode")), text(card.get("title")),
        *(number(card.get(field)) for field in ("height_cm", "width_cm", "length_cm", "weight_kg")),
        text(event.message), text(STATUS_LABELS.get(event.status, event.status)),
        text(CHANNEL_LABELS.get(event.destination, event.destination)),
        event.created_at.astimezone(timezone.utc).replace(tzinfo=None), text(event.id),
    ]


def build_log_report(events: list[LogEvent], format: str = "xlsx") -> bytes:
    if format not in {"xlsx", "csv"}:
        fail(422, "Підтримуються XLSX та CSV")
    rows = [report_row(event) for event in events]
    if format == "csv":
        output = StringIO(newline="")
        writer = csv.writer(output)
        writer.writerow(LOG_HEADERS)
        for row in rows:
            # Treat untrusted labels as text; real numeric measures remain numeric.
            writer.writerow(["'" + cell if isinstance(cell, str) and (cell.lstrip().startswith(("=", "+", "-", "@")) or cell.startswith(("\t", "\r", "\n"))) else cell for cell in row])
        return output.getvalue().encode("utf-8-sig")

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Лог дані"
    sheet.sheet_view.showGridLines = False
    sheet.sheet_properties.tabColor = "0F766E"
    sheet.append(LOG_HEADERS)
    sheet.row_dimensions[1].height = 32
    for cell in sheet[1]:
        cell.font = Font(name="Arial", size=10, bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="0F766E")
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border = Border(right=Side(style="thin", color="FFFFFF"))
    widths = [20, 23, 42, 14, 14, 15, 14, 64, 25, 20, 23, 36]
    for index, width in enumerate(widths, 1):
        sheet.column_dimensions[get_column_letter(index)].width = width
    for index, (event, row) in enumerate(zip(events, rows), 2):
        sheet.append(row)
        for cell in sheet[index]:
            cell.font = Font(name="Arial", size=10, color="FFFFFF" if event.severity == "security" else "213B33")
            cell.fill = PatternFill("solid", fgColor=SEVERITY_COLORS.get(event.severity, COLORS[event.tone]))
            cell.alignment = Alignment(vertical="top", wrap_text=True, horizontal="right" if cell.column in {4, 5, 6, 7} else "left")
            if isinstance(cell.value, str):
                cell.data_type = "s"  # Preserve leading-zero identifiers and literal formula-like notes.
        for column in (1, 2, 12):
            sheet.cell(index, column).number_format = "@"
        for column in (4, 5, 6, 7):
            measure = sheet.cell(index, column)
            places = max(0, -measure.value.normalize().as_tuple().exponent) if isinstance(measure.value, Decimal) else 0
            measure.number_format = "0" + ("." + "0" * min(places, 3) if places else "")
        sheet.cell(index, 11).number_format = "dd.mm.yyyy hh:mm:ss"
        lines = max(sum(max(1, math.ceil(len(part) / 60)) for part in event.message.splitlines()), math.ceil(len(str(row[2])) / 39), 1)
        sheet.row_dimensions[index].height = min(409, max(32, lines * 14 + 8))
    if rows:
        sheet.conditional_formatting.add(f"A2:L{len(rows) + 1}", FormulaRule(formula=['$I2="Security lockdown"'], fill=PatternFill("solid", fgColor="000000"), font=Font(color="FFFFFF"), stopIfTrue=True))
        sheet.conditional_formatting.add(f"A2:L{len(rows) + 1}", FormulaRule(formula=['AND($I2="Помилка",OR($J2="Prom.ua API",$J2="Prom.ua YML",$J2="Google Sheets"))'], fill=PatternFill("solid", fgColor="FEE2E2"), stopIfTrue=True))
        # Static fills work in readers without CF support; rules update colors after a status edit in Excel.
        statuses = {kind: [STATUS_LABELS[key] for key in keys] for kind, keys in {
            "success": ("success", "confirmed", "synced", "completed"),
            "attention": ("error", "missing", "unknown", "interrupted"),
        }.items()}
        for kind, labels in statuses.items():
            formula = 'OR(' + ','.join(f'$I2="{label}"' for label in labels) + ')'
            sheet.conditional_formatting.add(f"A2:L{len(rows) + 1}", FormulaRule(formula=[formula], fill=PatternFill("solid", fgColor=COLORS[kind]), stopIfTrue=True))
        sheet.conditional_formatting.add(f"A2:L{len(rows) + 1}", FormulaRule(formula=['TRUE'], fill=PatternFill("solid", fgColor=COLORS["pending"])))
    sheet.freeze_panes = "C2"
    sheet.auto_filter.ref = sheet.dimensions
    sheet.print_title_rows = "1:1"
    sheet.sheet_properties.pageSetUpPr.fitToPage = True
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.paperSize = sheet.PAPERSIZE_A3
    sheet.page_setup.fitToWidth = 1
    sheet.page_setup.fitToHeight = 0
    sheet.print_area = sheet.dimensions
    output = BytesIO()
    workbook.save(output)
    workbook.close()
    return output.getvalue()
