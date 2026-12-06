from __future__ import annotations

import csv
from io import BytesIO, StringIO
import json

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
from starlette.concurrency import run_in_threadpool

from app.schemas.universal_product import UniversalProduct
from app.services.exporter.export_service import ExportError, ExportResult

# Stable columns prevent dynamic attributes from shifting Google Sheets rows.
HEADERS = ("sku", "title", "description", "category", "price", "currency", "attributes", "image_urls")


def product_row(product: UniversalProduct) -> list[str]:
    row = [
        product.sku or "", product.title, product.description, product.category,
        format(product.price, ".2f") if product.price is not None else "",
        product.currency or "",
        json.dumps(product.attributes, ensure_ascii=False, sort_keys=True),
        json.dumps([str(url) for url in product.image_urls], ensure_ascii=False),
    ]
    # Excel cannot preserve strings larger than the cell limit.
    if any(len(value) > 32767 for value in row):
        raise ExportError("CELL_TOO_LONG", "A product field exceeds the spreadsheet cell limit")
    return row


def export_to_excel(product: UniversalProduct) -> bytes:
    """Return download bytes; the API supplies Content-Disposition."""
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Products"
    sheet.append(HEADERS)
    sheet.append(product_row(product))
    for cell in sheet[1]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="243B53")
    for cell in sheet[2]:
        # Explicit strings preserve SKUs and prevent AI/user text becoming formulas.
        cell.data_type = "s"
        cell.alignment = Alignment(vertical="top", wrap_text=True)
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = sheet.dimensions
    for column in "ABCDEFGH":
        sheet.column_dimensions[column].width = 28 if column not in "CGH" else 50
    sheet.row_dimensions[2].height = 90
    output = BytesIO()
    workbook.save(output)
    workbook.close()
    return output.getvalue()


def export_to_csv(product: UniversalProduct) -> bytes:
    output = StringIO(newline="")
    writer = csv.writer(output)
    writer.writerow(HEADERS)
    # Spreadsheet applications interpret formula-like CSV fields unless escaped.
    writer.writerow(["'" + value if value.lstrip().startswith(("=", "+", "-", "@")) or value.startswith(("\t", "\r", "\n")) else value for value in product_row(product)])
    return output.getvalue().encode("utf-8-sig")


class ExcelAdapter:
    async def export(self, product: UniversalProduct) -> ExportResult:
        content = await run_in_threadpool(export_to_excel, product)
        return ExportResult("excel", content, "product.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


class CsvAdapter:
    async def export(self, product: UniversalProduct) -> ExportResult:
        content = await run_in_threadpool(export_to_csv, product)
        return ExportResult("csv", content, "product.csv", "text/csv; charset=utf-8")


# Public aliases matching the requested cross-language interface.
exportToExcel = export_to_excel
